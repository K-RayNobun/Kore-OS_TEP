import * as dbHelper from "./database_helper.js";
import { IpcPipe } from "./ipc_pipe.js";
import { isKillablePid } from "../tools/service_manager.js";

export interface ToolInterruptionContract {
  graceful_timeout_ms: number;
  cleanup_fn?: (pids: number[], tempPaths: string[]) => Promise<void>;
  validate_after_resume?: (state: Record<string, unknown>) => boolean;
}

export type HumanDirectiveHandler = (taskId: number, approved: boolean, sessionId: string | undefined) => void;

export class InterruptionHandler {
  private readonly ipc: IpcPipe;
  private readonly budgetPool: any;
  private readonly toolContracts = new Map<string, ToolInterruptionContract>();
  private activeProcesses = new Map<string, { pid: number; toolName: string; tempPaths: string[] }>();
  private humanDirectiveHandler: HumanDirectiveHandler | null = null;

  constructor(ipc: IpcPipe, budgetPool: any) {
    this.ipc = ipc;
    this.budgetPool = budgetPool;
  }

  public registerToolContract(toolName: string, contract: ToolInterruptionContract): void {
    this.toolContracts.set(toolName, contract);
  }

  /** The orchestrator owns what "approved" means for a task (git reconciliation, timers); it registers here. */
  public setHumanDirectiveHandler(handler: HumanDirectiveHandler): void {
    this.humanDirectiveHandler = handler;
  }

  public trackProcess(missionId: string, pid: number, toolName: string, tempPaths: string[] = []): void {
    this.activeProcesses.set(missionId, { pid, toolName, tempPaths });
  }

  public untrackProcess(missionId: string): void {
    this.activeProcesses.delete(missionId);
  }

  /**
   * Stops the tool process of a mission and checkpoints it. Only an active mission is paused:
   * a mission that already finished keeps its final status.
   */
  public async interruptMission(missionId: string, reason: string): Promise<void> {
    const entry = dbHelper.getMissionQueueEntry(missionId);
    if (!entry) return;
    this.insertInterruptionLog(missionId, reason);
    await this.terminateTrackedProcess(missionId);
    this.checkpoint(missionId, reason);
    dbHelper.updateMissionQueueStatusIfActive(missionId, "PAUSED", { preemptedBy: reason });
    this.ipc?.sendTo?.({ type: "state_change", payload: { state: "PAUSED", mission_id: missionId, detail: reason } }, missionId);
  }

  /** Stops the tracked tool process of a mission without changing the mission status. */
  public async terminateTrackedProcess(missionId: string): Promise<void> {
    const proc = this.activeProcesses.get(missionId);
    if (!proc) return;
    this.activeProcesses.delete(missionId);
    const contract = this.toolContracts.get(proc.toolName);
    try {
      await this.executeTermination(proc, contract);
    } catch (error) {
      console.error("[INTERRUPTION_HANDLER] Termination failed", { missionId, toolName: proc.toolName, error: (error as Error).message });
    }
  }

  private insertInterruptionLog(missionId: string, reason: string): void {
    const taskId = dbHelper.getMissionQueueEntry(missionId)?.task_id;
    dbHelper.insertInterruptionLog(taskId !== undefined ? { missionId, reason, taskId } : { missionId, reason });
  }

  private checkpoint(missionId: string, reason: string): void {
    const taskId = dbHelper.getMissionQueueEntry(missionId)?.task_id;
    dbHelper.createMissionCheckpoint({
      missionId,
      taskId,
      loopIteration: 0,
      agentStateJson: JSON.stringify({ interrupted: true, reason }),
      taskStateJson: JSON.stringify({ interrupted: true, reason }),
      interruptionReason: reason
    });
  }

  private async executeTermination(proc: { pid: number; toolName: string; tempPaths: string[] }, contract: ToolInterruptionContract | undefined): Promise<void> {
    if (isKillablePid(proc.pid)) {
      try {
        process.kill(proc.pid, "SIGTERM");
      } catch {
        // already gone
      }
      const exited = await this.waitForExit(proc.pid, contract?.graceful_timeout_ms ?? 5000);
      if (!exited && isKillablePid(proc.pid)) {
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          try {
            process.kill(proc.pid, "SIGKILL");
          } catch {
            // process already dead
          }
        }
        console.error("[INTERRUPTION_HANDLER] Process killed forcefully", { pid: proc.pid });
      } else {
        console.error("[INTERRUPTION_HANDLER] Process exited gracefully", { pid: proc.pid });
      }
    }

    if (contract?.cleanup_fn) {
      try {
        await contract.cleanup_fn([proc.pid], proc.tempPaths);
      } catch (cleanupError) {
        console.error("[INTERRUPTION_HANDLER] Cleanup failed", { error: (cleanupError as Error).message });
      }
    }
  }

  /** Resolves true when the process is gone, false when the timeout elapsed. */
  private async waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }

  /** Fallback used when no orchestrator handler is registered. */
  public handleHumanDirective(taskId: number, approved: boolean, sessionId: string | undefined): void {
    if (this.humanDirectiveHandler) {
      this.humanDirectiveHandler(taskId, approved, sessionId);
      return;
    }
    const missionId = sessionId || "unknown";
    if (approved) {
      dbHelper.updateMissionQueueStatusIfActive(missionId, "RUNNING");
      this.ipc?.sendTo?.({ type: "state_change", payload: { state: "RUNNING", mission_id: missionId, task_id: taskId } }, missionId);
    } else {
      this.interruptMission(missionId, "human_rejected").catch(() => {});
    }
  }
}
