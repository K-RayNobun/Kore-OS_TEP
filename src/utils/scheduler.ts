import * as dbHelper from "./database_helper.js";
import { CronExpressionParser } from "cron-parser";
import type { IpcPipe } from "./ipc_pipe.js";
import type { BudgetPool } from "./budget_pool.js";

export interface ScheduledRun {
  scheduleId: number;
  scheduleName: string;
  missionId: string;
  prompt: string;
  priority: number;
  budgetTokens: number;
  attributes?: string;
}

/**
 * Starts the mission. The engine registers it: the scheduler itself does not know
 * how to run an agent loop, and must not push a prompt_submit frame back to the gateway.
 */
export type ScheduleDispatcher = (run: ScheduledRun) => Promise<void>;

const MAX_MISSION_ID_LENGTH = 127;
const DEFAULT_SCHEDULE_BUDGET = 10000;

export class SchedulerDaemon {
  private readonly ipc: IpcPipe;
  private readonly priorityQueue: any;
  private readonly budgetPool: BudgetPool;
  private dispatcher: ScheduleDispatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** Runs of a schedule currently in flight, keyed by schedule id. */
  private readonly inFlight = new Map<number, number>();

  constructor(ipc: IpcPipe, priorityQueue: any, budgetPool: BudgetPool) {
    this.ipc = ipc;
    this.priorityQueue = priorityQueue;
    this.budgetPool = budgetPool;
  }

  public setDispatcher(dispatcher: ScheduleDispatcher): void {
    this.dispatcher = dispatcher;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), 30000);
    console.error("[SCHEDULER] Daemon started, polling every 30s");
  }

  public stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public notifyNewMission(): void {
    if (!this.running) this.tick();
  }

  public getInFlightCount(scheduleId: number): number {
    return this.inFlight.get(scheduleId) ?? 0;
  }

  private tick(): void {
    try {
      const schedules = dbHelper.getEnabledTaskSchedules();
      for (const sched of schedules) {
        this.processSchedule(sched);
      }
    } catch (error) {
      console.error("[SCHEDULER] Tick failed:", (error as Error).message);
    }
  }

  private processSchedule(sched: any): void {
    const now = new Date();
    const dueAt = Date.parse(String(sched.next_trigger_at ?? ""));
    // Stored triggers are ISO strings; comparing them as dates avoids format mismatches.
    if (!Number.isFinite(dueAt) || dueAt > now.getTime()) return;

    const maxConcurrent = Number.isFinite(Number(sched.max_concurrent_runs)) && Number(sched.max_concurrent_runs) > 0
      ? Math.floor(Number(sched.max_concurrent_runs))
      : 1;
    if (this.getInFlightCount(sched.id) >= maxConcurrent) return;

    const prompt = this.resolvePrompt(sched);
    const nextTrigger = this.computeNextTrigger(sched, now);
    const budgetTokens = this.positiveInt(sched.budget_allocated_tokens, DEFAULT_SCHEDULE_BUDGET);

    if (!nextTrigger) {
      console.error("[SCHEDULER] Schedule has neither a valid cron nor an interval; disabling it", { id: sched.id, name: sched.name });
      dbHelper.updateTaskSchedule(sched.id, { enabled: 0, lastStatus: "INVALID_SCHEDULE", lastRunAt: now.toISOString() });
      return;
    }

    if (!prompt) {
      dbHelper.updateTaskSchedule(sched.id, { nextTriggerAt: nextTrigger, lastStatus: "SKIPPED_NO_PROMPT", lastRunAt: now.toISOString() });
      return;
    }

    if (this.budgetPool.exhausted(budgetTokens)) {
      console.error("[SCHEDULER] Skipping schedule (budget exhausted)", { id: sched.id, name: sched.name, needed: budgetTokens });
      dbHelper.updateTaskSchedule(sched.id, { nextTriggerAt: nextTrigger, lastStatus: "SKIPPED_BUDGET", lastRunAt: now.toISOString() });
      return;
    }

    const dispatcher = this.dispatcher;
    if (!dispatcher) {
      console.error("[SCHEDULER] No mission dispatcher registered; schedule not run", { id: sched.id });
      return;
    }

    const stamp = Date.now();
    const missionId = sched.mission_id
      ? `${String(sched.mission_id).slice(0, 80)}-sched-${sched.id}-${stamp}`
      : `scheduled-${sched.id}-${stamp}`;
    const priority = Number.isFinite(Number(sched.priority_override)) ? Number(sched.priority_override) : 0;

    dbHelper.updateTaskSchedule(sched.id, { nextTriggerAt: nextTrigger, lastStatus: "QUEUED", lastRunAt: now.toISOString() });

    const run: ScheduledRun = {
      scheduleId: sched.id,
      scheduleName: sched.name,
      missionId: missionId.slice(0, MAX_MISSION_ID_LENGTH),
      prompt,
      priority,
      budgetTokens,
      attributes: typeof sched.attributes === "string" && sched.attributes ? sched.attributes : undefined
    };
    this.inFlight.set(sched.id, this.getInFlightCount(sched.id) + 1);
    console.error("[SCHEDULER] Dispatching schedule", { id: sched.id, name: sched.name, missionId: run.missionId, nextTrigger });

    Promise.resolve()
      .then(() => dispatcher(run))
      .catch((error) => {
        console.error("[SCHEDULER] Scheduled mission failed", { id: sched.id, missionId: run.missionId, error: (error as Error).message });
        dbHelper.updateTaskSchedule(sched.id, { lastStatus: "FAILED" });
      })
      .finally(() => {
        const left = this.getInFlightCount(sched.id) - 1;
        if (left > 0) this.inFlight.set(sched.id, left);
        else this.inFlight.delete(sched.id);
      });
  }

  /** A schedule carries its own prompt, or reuses the prompt of the mission it was created from. */
  private resolvePrompt(sched: any): string {
    if (typeof sched.prompt === "string" && sched.prompt.trim()) return sched.prompt;
    if (sched.mission_id) {
      const mission = dbHelper.getMission(String(sched.mission_id));
      if (mission && typeof mission.prompt === "string" && mission.prompt.trim()) return mission.prompt;
    }
    return "";
  }

  /** Next ISO trigger from now, or null when the schedule defines neither a usable cron nor an interval. */
  private computeNextTrigger(sched: any, now: Date): string | null {
    const intervalMinutes = Number(sched.interval_minutes);
    if (Number.isFinite(intervalMinutes) && intervalMinutes > 0) {
      return new Date(now.getTime() + intervalMinutes * 60 * 1000).toISOString();
    }
    if (typeof sched.cron_expr === "string" && sched.cron_expr.trim()) {
      try {
        return CronExpressionParser.parse(sched.cron_expr, { currentDate: now }).next().toISOString();
      } catch {
        return null;
      }
    }
    return null;
  }

  private positiveInt(value: unknown, fallback: number): number {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(Math.floor(n), 1_000_000_000);
  }
}
