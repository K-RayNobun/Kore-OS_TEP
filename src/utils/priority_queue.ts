import * as dbHelper from "./database_helper.js";
import { BudgetPool } from "./budget_pool.js";

const TERMINAL_QUEUE_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const DEFAULT_MISSION_BUDGET = 50000;

export interface MissionRunResult {
  completed: boolean;
  cancelled?: boolean;
}

export class PriorityQueue {
  constructor(private readonly budgetPool: BudgetPool, private readonly ipc: any) {}

  public enqueue(missionId: string, priority: number, budgetAllocatedTokens: number = DEFAULT_MISSION_BUDGET): void {
    // INSERT OR IGNORE: an entry created by the engine with its own budget is left untouched.
    dbHelper.createMissionQueueEntry({ missionId, priority, budgetAllocatedTokens });
    console.error("[PRIORITY_QUEUE] Enqueued", { missionId, priority });
  }

  /** Frees the queue slot. A terminal status written by the mission itself is never overwritten. */
  public dequeue(missionId: string): void {
    const entry = dbHelper.getMissionQueueEntry(missionId);
    if (entry && !TERMINAL_QUEUE_STATUSES.has(String(entry.status))) {
      dbHelper.updateMissionQueueStatus(missionId, "FAILED", { completedAt: new Date().toISOString() });
    }
    console.error("[PRIORITY_QUEUE] Dequeued", { missionId });
  }

  public pauseMission(missionId: string, sessionId: string | undefined): boolean {
    const entry = dbHelper.getMissionQueueEntry(missionId);
    if (!entry || TERMINAL_QUEUE_STATUSES.has(String(entry.status))) return false;
    dbHelper.updateMissionQueueStatusIfActive(missionId, "PAUSED", { preemptedBy: "operator_pause" });
    this.ipc?.sendTo?.({ type: "state_change", payload: { state: "PAUSED", mission_id: missionId } }, sessionId || missionId);
    console.error("[PRIORITY_QUEUE] Paused", { missionId });
    return true;
  }

  public resumeMission(missionId: string, sessionId: string | undefined): boolean {
    const entry = dbHelper.getMissionQueueEntry(missionId);
    if (!entry || entry.status !== "PAUSED") return false;
    dbHelper.updateMissionQueueStatus(missionId, "QUEUED");
    this.ipc?.sendTo?.({ type: "state_change", payload: { state: "QUEUED", mission_id: missionId } }, sessionId || missionId);
    console.error("[PRIORITY_QUEUE] Resumed", { missionId });
    return true;
  }

  /**
   * Runs the mission. The agent loop reloads the latest checkpoint of the mission by itself,
   * so a resumed mission and a fresh one follow the same path; the flag only drives the log.
   */
  public async runMission(missionId: string, agentLoop: any, prompt: string, resumeFromCheckpoint = false): Promise<MissionRunResult> {
    if (resumeFromCheckpoint) {
      const checkpoint = dbHelper.getLatestCheckpoint(missionId);
      if (checkpoint) {
        console.error("[PRIORITY_QUEUE] Resuming from checkpoint", { missionId, iteration: checkpoint.loop_iteration });
      }
    }
    dbHelper.updateMissionQueueStatusIfActive(missionId, "RUNNING", { startedAt: new Date().toISOString() });
    const result = await agentLoop.executeMission(prompt, missionId);
    return { completed: Boolean(result?.completed), cancelled: Boolean(result?.cancelled) };
  }

  public selectNextMission(): any | undefined {
    const queued = dbHelper.getNextQueuedMission();
    if (!queued) return undefined;

    const remaining = this.budgetPool.remaining();
    if (remaining <= 0) {
      console.error("[PRIORITY_QUEUE] Budget exhausted, cannot start new mission");
      return undefined;
    }

    if (queued.budget_allocated_tokens > remaining) {
      console.error("[PRIORITY_QUEUE] Insufficient budget for highest-priority mission", { missionId: queued.mission_id, needed: queued.budget_allocated_tokens, remaining });
      return undefined;
    }

    return queued;
  }

  public checkPreemption(): { preempted: boolean; missionId?: string } {
    const running = dbHelper.getRunningMissions();
    if (running.length === 0) return { preempted: false };

    const queued = dbHelper.getNextQueuedMission();
    if (!queued) return { preempted: false };

    // getRunningMissions is ordered by priority DESC: the last row is the least important one.
    const lowestPriority = running[running.length - 1];
    if (queued.priority > lowestPriority.priority) {
      console.error("[PRIORITY_QUEUE] Preempting lower-priority mission", { preempted: lowestPriority.mission_id, incoming: queued.mission_id });
      return { preempted: true, missionId: lowestPriority.mission_id };
    }

    return { preempted: false };
  }
}
