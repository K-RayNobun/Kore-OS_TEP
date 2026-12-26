// src/index.ts — Kore OS engine orchestrator.
//
// The engine owns the mission lifecycle, the token budget and the schedule execution.
// The gateway talks to it over the IPC socket (newline-delimited JSON frames) and never
// writes mission state on its own.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fsSync from "node:fs";

import { registerTelemetryTool } from "./tools/telemetry.js";
import { registerSearchTool } from "./tools/search.js";
import { registerMarketingPolicyTool } from "./tools/marketing_policy.js";
import { registerSandboxTool } from "./tools/sandbox.js";
import { registerPatchTool } from "./tools/patch.js";
import { registerServiceManagerTool, serviceManager, isKillablePid } from "./tools/service_manager.js";
import { registerNetworkAuditTool } from "./tools/network_audit.js";
import { registerBackupTool } from "./tools/backup.js";
import { registerBinaryInspectorTool } from "./tools/binary_inspector.js";
import { registerAssetOptimizerTool } from "./tools/asset_optimizer.js";
import { registerPlaybookCompilerTool, PlaybookCompiler } from "./tools/playbook_compiler.js";
import { registerBrowserAutomatorTool } from "./tools/browser_automator.js";
import { registerMetricsLedgerTool, MetricsLedger } from "./tools/metrics_ledger.js";
import { registerAgentLoopTool, setAgentLoopStateBroadcaster } from "./tools/agent_loop_tool.js";

import { AgentLoop, requestMissionAbort } from "./utils/agent_loop.js";
import { ApiGuardMiddleware } from "./utils/api_guard_middleware.js";
import { GitAutomationHelper } from "./utils/git_automation_helper.js";
import { RecursiveRealizationEngine } from "./utils/realization_engine.js";
import { EphemeralContentPurgeEngine } from "./utils/purge_cleaner_engine.js";
import { IpcPipe, type IpcFrame } from "./utils/ipc_pipe.js";
import { validateFrame, type TypedIpcFrame } from "./utils/ipc_frame_schema.js";
import { EngineStateMachine } from "./utils/state_machine.js";
import * as dbHelper from "./utils/database_helper.js";
import { BudgetPool, isValidTokenCount } from "./utils/budget_pool.js";
import { SchedulerDaemon, type ScheduledRun } from "./utils/scheduler.js";
import { InterruptionHandler } from "./utils/interruption_handler.js";
import { PriorityQueue, type MissionRunResult } from "./utils/priority_queue.js";
import { ResourceGuard } from "./utils/resource_guard.js";
import { MigrationRunner } from "./utils/migrations.js";
import { Heartbeat } from "./utils/heartbeat.js";
import { FleetSupervisor } from "./utils/fleet_supervisor.js";
import { fleetSupervisorRef } from "./utils/fleet_supervisor_ref.js";
import { callGemini } from "./utils/llm_client.js";
import { ALLOWED_ROOTS } from "./utils/security_guard.js";
import { setProcessTracker } from "./utils/process_registry.js";

const MISSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TERMINAL_QUEUE_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const MAX_PROMPT_CHARS = Number(process.env.KORE_MAX_PROMPT_CHARS) > 0 ? Number(process.env.KORE_MAX_PROMPT_CHARS) : 32_000;
const MAX_PRIORITY = 1_000_000;
const MAX_MISSION_BUDGET = 1_000_000_000;
const MAX_REFILL_TOKENS = 1_000_000_000;
const DEFAULT_MISSION_BUDGET = 50_000;
const MAX_ATTRIBUTES_CHARS = 65_536;

const ipcPipe = new IpcPipe();
const fleetSupervisor = new FleetSupervisor(ipcPipe, (frame) => ipcPipe.send(frame));
fleetSupervisorRef.set(fleetSupervisor);
const stateMachine = new EngineStateMachine(ipcPipe.send.bind(ipcPipe));
setAgentLoopStateBroadcaster((state) => stateMachine.setMissionState((state as any).mission_id || "unknown", state.state as any, state as any));

const budgetPool = new BudgetPool();
const priorityQueue = new PriorityQueue(budgetPool, ipcPipe);
const scheduler = new SchedulerDaemon(ipcPipe, priorityQueue, budgetPool);
const interruptionHandler = new InterruptionHandler(ipcPipe, budgetPool);
const resourceGuard = new ResourceGuard();
const heartbeat = new Heartbeat(ipcPipe, stateMachine, 5000, () => budgetPool.remaining());

const server = new McpServer({
  name: "kore-os-TEP",
  version: "1.0.0",
});

const compiler = new PlaybookCompiler();
const apiGuard = new ApiGuardMiddleware();
const gitHelper = new GitAutomationHelper();
const metricsLedger = new MetricsLedger();
const realizationEngine = new RecursiveRealizationEngine();
const purgeEngine = new EphemeralContentPurgeEngine();

const activeTimers = new Map<number, NodeJS.Timeout>();
const prePivotHashes = new Map<number, string>();
const activeMissionSessions = new Map<string, { sessionId: string; priority: number }>();
const missionTaskProgress = new Map<string, { total: number; done: number }>();

/** The engine owns the pool: every change is published so the gateway can mirror it. */
function publishBudgetUpdate(): void {
  ipcPipe.send({ type: "budget_update", payload: { pool: budgetPool.toDto(0, false) } });
}

function makeBroadcaster(sessionId: string, missionId: string) {
  return (frame: any) => {
    ipcPipe.sendTo(frame, sessionId);
    if (!frame || !frame.type) return;
    if (frame.type === "thinking") {
      const p = frame.payload || {};
      const cognition = `INTENT: ${p.action || p.thought || ""}`.slice(0, 280);
      dbHelper.setMissionLastCognition(missionId, cognition);
    } else if (frame.type === "checkpoint") {
      const iter = frame.payload?.loop_iteration;
      if (typeof iter === "number") dbHelper.setMissionLatestCheckpointIteration(missionId, iter);
    } else if (frame.type === "mission_start") {
      const total = Number(frame.payload?.tasks_count ?? 0);
      missionTaskProgress.set(missionId, { total, done: 0 });
      dbHelper.setMissionTasksProgress(missionId, total, 0);
    } else if (frame.type === "task_start") {
      const prog = missionTaskProgress.get(missionId) || { total: 0, done: 0 };
      prog.done = prog.done + 1;
      missionTaskProgress.set(missionId, prog);
      dbHelper.setMissionTasksProgress(missionId, prog.total, prog.done);
    } else if (frame.type === "tool_execution") {
      // Token counters come from the loop's own estimates: they feed the heartbeat burn rate.
      const p = frame.payload || {};
      heartbeat.addTokens(Number(p.input_tokens), Number(p.output_tokens));
    }
  };
}

// ---------------------------------------------------------------------------------------
// Legacy task pipeline (MCP tool `executeTask`, git reconciliation on speculative branches)
// ---------------------------------------------------------------------------------------

async function commitAndLogIterationProgress(taskId: number, stateMsg: string): Promise<string | null> {
  const currentBranch = gitHelper.getCurrentBranch();
  const commitMsg = `chore(task-${taskId}): ${stateMsg}\n\nMETADATA_SNAPSHOT:\n- Target Subtask ID: ${taskId}\n- Active Branch: ${currentBranch}`;

  const generatedHash = gitHelper.commitWorkspace(commitMsg);
  if (!generatedHash) return null;

  const stats = gitHelper.getLatestCommitStats();
  metricsLedger.logGitMilestone({
    taskId: taskId,
    branchName: currentBranch,
    commitHash: generatedHash,
    commitMessage: commitMsg,
    linesAdded: stats.linesAdded,
    linesDeleted: stats.linesDeleted
  });
  return generatedHash;
}

/** Real model call. It throws when no provider key is configured; callers decide what to show then. */
async function callModelGenerativeLoop(taskPrompt: string, rawSystemLogs: string) {
  const tokenCeilingLimit = 80000;
  const optimizedContextLogs = apiGuard.optimizePayloadContext(rawSystemLogs, tokenCeilingLimit);
  const compiledPayload = `${taskPrompt}\nContext Traces:\n${optimizedContextLogs}`;

  return await apiGuard.executeWithRetry("gemini", async (apiKey) => {
    return { text: await callGemini(apiKey, compiledPayload) };
  });
}

async function executeTask(task: any): Promise<void> {
  if (!task || typeof task.id !== "number") return;
  if (task.status === 'SUSPENDED') {
    handleSuspendedTaskEscalation(task);
    return;
  }

  dbHelper.updateTaskStatus(task.id, "RUNNING");
  const startedAt = Date.now();
  console.error(`Executing task ${task.id}: ${task.name}`);

  const missionId = task.mission_id || `task-${task.id}`;

  await handleRealizationLifecycleStep(task);

  // Only facts measured during this run are written to the report.
  const executionDurationMs = Date.now() - startedAt;
  const taskRow = dbHelper.getTaskById(task.id);
  const finalStatus = taskRow?.status || "UNKNOWN";
  const rawLogs = `Task ${task.id} (${task.name}) realization pass finished with status ${finalStatus}.`;

  const gitCommitHash = await commitAndLogIterationProgress(task.id, "automated task realization pass");

  const technicalEntry = `## [Task Entry #${task.id}] - ${task.name}
*   **Timestamp:** ${new Date().toISOString()}
*   **Git Reference:** ${gitCommitHash || 'N/A (nothing to commit)'}
*   **Model Telemetry:** usage not reported by the provider
*   **Runtime Performance:** ${executionDurationMs}ms
*   **Outcome:** ${finalStatus}

### System Traces & Compiler Logs
\`\`\`txt
${rawLogs.trim()}
\`\`\`
---`;

  const technicalPath = compiler.compileTechnicalReport(missionId, technicalEntry);

  let elegantSummary: string;
  try {
    elegantSummary = (await callModelGenerativeLoop("Summarize these logs into an executive-ready insight", rawLogs)).text;
  } catch (error: any) {
    elegantSummary = `Model summary unavailable: ${error?.message || "provider unreachable"}.`;
  }

  const executiveSummary = `### Active Focus: ${task.name}

### Strategic Overview
> ${elegantSummary}

### Intended Next Trajectory
* Moving to next task scheduled within the SQLite Journal engine.`;

  const executivePath = compiler.updateExecutiveReport(missionId, executiveSummary);
  dbHelper.setTaskReportPaths(task.id, technicalPath, executivePath);

  if (finalStatus === "RUNNING") {
    serviceManager.completeTask(task.id);
  }
}

function handleSuspendedTaskEscalation(task: any): void {
  const TIMEOUT_DURATION_MS = 30 * 60 * 1000;

  console.log(`[PIVOT_ENGINE] Task ${task.id} is blocked awaiting human verification. Initializing timeout trigger.`);

  const missionId = task.mission_id || "unknown";
  stateMachine.setMissionState(missionId, "AWAITING_HUMAN", { task_id: task.id });

  ipcPipe.send({ type: "intercept_start", payload: { task_id: task.id } });

  const existing = activeTimers.get(task.id);
  if (existing) clearTimeout(existing);
  const timeout = setTimeout(() => {
    activeTimers.delete(task.id);
    executeSpeculativePivot(task);
  }, TIMEOUT_DURATION_MS);

  activeTimers.set(task.id, timeout);
}

function executeSpeculativePivot(task: any): void {
  console.log(`[PIVOT_ENGINE] 30 minutes elapsed without input for task ${task.id}. Diverging branch...`);

  try {
    const prePivotHash = gitHelper.commitWorkspace(`chore(task-${task.id}): pre-pivot snapshot due to human timeout`);
    if (prePivotHash) prePivotHashes.set(task.id, prePivotHash);

    gitHelper.createAndSwitchToSpeculativeBranch(task.id);

    dbHelper.updateTaskStatus(task.id, 'RUNNING');
    dbHelper.setTaskLogicBranch(task.id, `speculative-exploratory-${task.id}`);

    console.log(`[PIVOT_ENGINE] AI admin resuming task ${task.id} autonomously on exploratory branch.`);
  } catch (error) {
    console.error(`[PIVOT_ENGINE_CRITICAL] Failed branch swap routine for task ${task.id}`, error);
  }
}

export async function receiveHumanReconciliationDirective(taskId: number, approved: boolean): Promise<void> {
  const timeoutHandle = activeTimers.get(taskId);
  if (timeoutHandle) {
    clearTimeout(timeoutHandle);
    activeTimers.delete(taskId);
  }

  const task = dbHelper.getTaskById(taskId);
  if (!task) {
    console.error(`[RECONCILIATION] Directive for unknown task ${taskId} ignored`);
    ipcPipe.send({ type: "state_change", payload: { state: "AWAITING_HUMAN", detail: `unknown task ${taskId}` } });
    return;
  }

  ipcPipe.send({ type: "intercept_end", payload: { task_id: taskId } });

  if (task.logic_branch && task.logic_branch.startsWith('speculative-')) {
    console.log(`[RECONCILIATION] Processing human response for speculative task ${taskId}. Approved: ${approved}`);

    if (approved) {
      gitHelper.reconcileApproval(taskId);
      dbHelper.updateTaskStatus(taskId, 'DONE');
    } else {
      const recoveryHash = prePivotHashes.get(taskId) || "HEAD~1";
      gitHelper.reconcileRejection(taskId, recoveryHash);
      dbHelper.updateTaskStatus(taskId, 'SUSPENDED');
    }

    dbHelper.setTaskLogicBranch(taskId, 'main');
    prePivotHashes.delete(taskId);
  } else {
    console.log(`[RECONCILIATION] Task ${taskId} responded to within window limit. Applying standard absolute directive.`);
    dbHelper.updateTaskStatus(taskId, approved ? 'DONE' : 'FAILED');
  }

  const missionId = task.mission_id || "unknown";
  if (approved) {
    stateMachine.resolveMission(missionId);
  } else {
    stateMachine.setMissionState(missionId, "AWAITING_HUMAN", { task_id: taskId });
  }
}

export async function handleRealizationLifecycleStep(task: any): Promise<void> {
  if (!String(task?.name || "").match(/code|implement/i)) return;

  const contextConfig = {
    taskId: task.id,
    buildCommand: 'npm run build',
    targetFilePath: `${ALLOWED_ROOTS.WORKSPACE}/src/active_module.ts`
  };

  const result = await realizationEngine.executeRealizationLoop(contextConfig, task.name);

  if (result.success) {
    console.log(`[ORCHESTRATOR] Realization pass completed cleanly for task ${task.id}.`);
    dbHelper.updateTaskStatus(task.id, "RUNNING");
  } else {
    console.error(`[ORCHESTRATOR] Realization failed under safe-brake boundary limits. Suspending task ${task.id}.`);
    dbHelper.updateTaskStatus(task.id, 'SUSPENDED');
  }
}

export async function finalizeMacroMissionState(missionId: string): Promise<void> {
  console.log(`[ORCHESTRATOR] Finalizing mission ${missionId}. Synchronizing state hooks...`);

  try {
    purgeEngine.executeMissionPurge(missionId);
  } catch (cleanupError: any) {
    console.error(`[ORCHESTRATOR_WARNING] Ephemeral purge module failed safely: ${cleanupError.message}`);
  }
}

// ---------------------------------------------------------------------------------------
// MCP tools
// ---------------------------------------------------------------------------------------

registerTelemetryTool(server);
registerSearchTool(server);
registerMarketingPolicyTool(server);
registerSandboxTool(server);
registerPatchTool(server);
registerServiceManagerTool(server);
registerNetworkAuditTool(server);
registerBackupTool(server);
registerBinaryInspectorTool(server);
registerAssetOptimizerTool(server);
registerPlaybookCompilerTool(server);
registerBrowserAutomatorTool(server);
registerMetricsLedgerTool(server);
registerAgentLoopTool(server);

server.tool("executeTask", { id: z.number().int().positive() }, async ({ id }) => {
  const task = dbHelper.getTaskById(id);
  if (!task) {
    return { content: [{ type: "text", text: `Task ${id} not found.` }] };
  }
  await executeTask(task);
  return { content: [{ type: "text", text: `Task ${id} processed (status: ${dbHelper.getTaskById(id)?.status || "UNKNOWN"}).` }] };
});

serviceManager.on("taskCompleted", (completedId: number) => {
  console.error(`Checking for tasks unblocked by ${completedId}...`);
  const nextTasks = serviceManager.getAvailableTasks();
  for (const task of nextTasks) {
    if (task.id === completedId) continue;
    executeTask(task).catch((error) => console.error(`[LEGACY_TASK] ${task.id} failed:`, error));
  }
});

// ---------------------------------------------------------------------------------------
// Mission lifecycle
// ---------------------------------------------------------------------------------------

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function serializeAttributes(attributes: unknown): string | undefined {
  if (attributes === undefined || attributes === null) return undefined;
  let json: string;
  if (typeof attributes === "string") {
    json = attributes;
  } else {
    try {
      json = JSON.stringify(attributes);
    } catch {
      return undefined;
    }
  }
  return json.length <= MAX_ATTRIBUTES_CHARS ? json : undefined;
}

interface MissionStartInput {
  missionId?: string | undefined;
  prompt: string;
  priority?: number | undefined;
  budgetTokens?: number | undefined;
  attributes?: unknown;
  resume?: boolean | undefined;
}

function createAgentLoop(missionId: string): AgentLoop {
  const sessionId = missionId;
  return new AgentLoop(apiGuard, makeBroadcaster(sessionId, missionId), (state) => {
    stateMachine.setMissionState(missionId, state.state as any, { mission_id: missionId });
  });
}

/**
 * Registers the mission and runs it to completion. Resolves with the run result,
 * or null when the mission was refused (invalid input, already active, no budget).
 */
async function startMission(input: MissionStartInput): Promise<MissionRunResult | null> {
  const missionId = input.missionId || `mission-${Date.now()}`;
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!MISSION_ID_RE.test(missionId)) {
    ipcPipe.send({ type: "alert", payload: { severity: "warning", message: "Mission id rejected: use 1-128 characters (letters, digits, _ . : -)", mission_id: missionId.slice(0, 128) } });
    return null;
  }
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
    ipcPipe.send({ type: "alert", payload: { severity: "warning", message: `Prompt rejected: it must contain 1 to ${MAX_PROMPT_CHARS} characters`, mission_id: missionId } });
    return null;
  }
  const priority = boundedInt(input.priority, 0, -MAX_PRIORITY, MAX_PRIORITY);
  const budgetTokens = boundedInt(input.budgetTokens, DEFAULT_MISSION_BUDGET, 1, MAX_MISSION_BUDGET);

  const existing = dbHelper.getMissionQueueEntry(missionId);
  if (activeMissionSessions.has(missionId) || (existing && !TERMINAL_QUEUE_STATUSES.has(String(existing.status)))) {
    ipcPipe.sendTo({ type: "state_change", payload: { state: "QUEUED", mission_id: missionId, detail: "mission_already_active" } }, missionId);
    return null;
  }

  const attributes = serializeAttributes(input.attributes);
  dbHelper.createMission(missionId, prompt, attributes);
  if (existing) {
    // Re-running a finished mission reopens its queue entry with the new priority and budget.
    dbHelper.getDb().prepare(
      `UPDATE mission_queue SET status = 'QUEUED', priority = ?, budget_allocated_tokens = ?, attributes = COALESCE(?, attributes),
       completed_at = NULL, started_at = NULL, preempted_by = NULL, budget_consumed_tokens = 0 WHERE mission_id = ?`
    ).run(priority, budgetTokens, attributes ?? null, missionId);
  } else {
    dbHelper.createMissionQueueEntry({ missionId, priority, budgetAllocatedTokens: budgetTokens, attributes });
  }

  if (!budgetPool.allocate(missionId, budgetTokens)) {
    console.error("[ENGINE] Budget allocation refused", { missionId, budgetTokens });
    dbHelper.updateMissionStatus(missionId, "FAILED", new Date().toISOString());
    dbHelper.updateMissionQueueStatus(missionId, "FAILED", { completedAt: new Date().toISOString() });
    publishBudgetUpdate();
    ipcPipe.sendTo({ type: "state_change", payload: { state: "FAILED", mission_id: missionId, detail: "budget_allocation_refused" } }, missionId);
    return null;
  }
  dbHelper.updateMissionStatus(missionId, "ACTIVE");
  publishBudgetUpdate();

  return runMissionExecution(missionId, prompt, input.resume === true);
}

/** Runs the agent loop for a registered mission and writes its final status exactly once. */
async function runMissionExecution(missionId: string, prompt: string, resume: boolean): Promise<MissionRunResult> {
  const sessionId = missionId;
  const entry = dbHelper.getMissionQueueEntry(missionId);
  activeMissionSessions.set(missionId, { sessionId, priority: Number(entry?.priority ?? 0) });
  const agentLoop = createAgentLoop(missionId);

  let result: MissionRunResult = { completed: false };
  try {
    result = await priorityQueue.runMission(missionId, agentLoop, prompt, resume);
    const queueStatus = String(dbHelper.getMissionQueueEntry(missionId)?.status ?? "");

    if (result.cancelled) {
      // A paused mission stays paused: the operator resumes it from its checkpoint.
      if (queueStatus !== "PAUSED" && queueStatus !== "QUEUED") {
        stateMachine.resolveMission(missionId);
        dbHelper.updateMissionStatus(missionId, "CANCELLED", new Date().toISOString());
        dbHelper.updateMissionQueueStatus(missionId, "CANCELLED", { completedAt: new Date().toISOString() });
      }
    } else {
      stateMachine.resolveMission(missionId);
      const finalStatus = result.completed ? "COMPLETED" : "FAILED";
      dbHelper.updateMissionStatus(missionId, finalStatus, new Date().toISOString());
      dbHelper.updateMissionQueueStatus(missionId, finalStatus, { completedAt: new Date().toISOString() });
      await finalizeMacroMissionState(missionId);
    }
  } catch (error) {
    console.error(`[MISSION] ${missionId} failed:`, (error as Error)?.message || error);
    stateMachine.resolveMission(missionId);
    dbHelper.updateMissionStatus(missionId, "FAILED", new Date().toISOString());
    dbHelper.updateMissionQueueStatus(missionId, "FAILED", { completedAt: new Date().toISOString() });
    result = { completed: false };
  } finally {
    budgetPool.release(missionId);
    publishBudgetUpdate();
    activeMissionSessions.delete(missionId);
    missionTaskProgress.delete(missionId);
    priorityQueue.dequeue(missionId);
  }
  return result;
}

/**
 * Restarts a paused mission from its checkpoint with its original prompt.
 * A mission that is still winding down in the background is left to finish first.
 */
function resumeMissionExecution(missionId: string): void {
  if (activeMissionSessions.has(missionId)) return;
  const mission = dbHelper.getMission(missionId);
  const entry = dbHelper.getMissionQueueEntry(missionId);
  if (!mission || !entry || entry.status !== "QUEUED") return;
  const prompt = typeof mission.prompt === "string" ? mission.prompt : "";
  if (!prompt) {
    dbHelper.updateMissionQueueStatus(missionId, "FAILED", { completedAt: new Date().toISOString() });
    return;
  }
  const budgetTokens = boundedInt(entry.budget_allocated_tokens, DEFAULT_MISSION_BUDGET, 1, MAX_MISSION_BUDGET);
  if (!budgetPool.allocate(missionId, budgetTokens)) {
    dbHelper.updateMissionQueueStatus(missionId, "PAUSED", { preemptedBy: "budget_allocation_refused" });
    ipcPipe.sendTo({ type: "state_change", payload: { state: "PAUSED", mission_id: missionId, detail: "budget_allocation_refused" } }, missionId);
    return;
  }
  publishBudgetUpdate();
  void runMissionExecution(missionId, prompt, true);
}

async function runScheduledMission(run: ScheduledRun): Promise<void> {
  await startMission({
    missionId: run.missionId,
    prompt: run.prompt,
    priority: run.priority,
    budgetTokens: run.budgetTokens,
    attributes: run.attributes
  });
}

/**
 * After a restart no mission is running. Missions the crash left RUNNING or QUEUED are
 * parked as PAUSED so the operator decides to resume them; paused missions are not resumed.
 */
function reconcileInterruptedMissions(): void {
  const orphans = dbHelper.getAllQueueEntries().filter((entry: any) => !TERMINAL_QUEUE_STATUSES.has(String(entry.status)) && entry.status !== "PAUSED");
  for (const entry of orphans) {
    dbHelper.updateMissionQueueStatus(entry.mission_id, "PAUSED", { preemptedBy: "engine_restart" });
    console.error("[ENGINE] Mission interrupted by restart, parked as PAUSED", { missionId: entry.mission_id, previousStatus: entry.status });
  }
}

// ---------------------------------------------------------------------------------------
// Inbound IPC frames
// ---------------------------------------------------------------------------------------

function sendMissionState(missionId: string, state: string, detail?: string): void {
  const payload: Record<string, unknown> = { state, mission_id: missionId };
  if (detail) payload.detail = detail;
  ipcPipe.sendTo({ type: "state_change", payload }, missionId);
}

function handleInboundFrame(frame: IpcFrame): void {
  const typed: TypedIpcFrame | null = validateFrame(frame);
  if (!typed) {
    console.error("[ENGINE] Rejected malformed frame", { type: typeof frame.type === "string" ? frame.type.slice(0, 64) : "invalid" });
    ipcPipe.nak(typeof frame.correlation_id === "string" ? frame.correlation_id : "unknown", "schema_invalid", typeof frame.session_id === "string" ? frame.session_id : null);
    return;
  }
  const sessionId = typed.session_id;
  // The payload holds operator prompts and answers: only the frame type is logged.
  console.error("[ENGINE] IPC RECV:", typed.type);

  switch (typed.type) {
    case "prompt_submit": {
      void startMission({
        missionId: typed.payload.mission_id,
        prompt: typed.payload.prompt,
        priority: typed.payload.priority,
        budgetTokens: typed.payload.budget_tokens,
        attributes: typed.payload.attributes
      }).catch((error) => console.error("[ENGINE] prompt_submit failed:", (error as Error).message));
      return;
    }
    case "human_directive": {
      if (!Number.isInteger(typed.payload.taskId) || typed.payload.taskId <= 0) return;
      interruptionHandler.handleHumanDirective(typed.payload.taskId, typed.payload.approved, sessionId);
      return;
    }
    case "mission_cancel": {
      const missionId = typed.payload.mission_id;
      const entry = dbHelper.getMissionQueueEntry(missionId);
      if (!entry) {
        sendMissionState(missionId, "UNKNOWN", "mission_not_found");
        return;
      }
      if (TERMINAL_QUEUE_STATUSES.has(String(entry.status))) return;
      requestMissionAbort(missionId);
      interruptionHandler.terminateTrackedProcess(missionId).catch(() => {});
      if (dbHelper.updateMissionQueueStatusIfActive(missionId, "CANCELLED", { completedAt: new Date().toISOString() })) {
        dbHelper.updateMissionStatus(missionId, "CANCELLED", new Date().toISOString());
      }
      budgetPool.release(missionId);
      publishBudgetUpdate();
      sendMissionState(missionId, "CANCELLED");
      return;
    }
    case "mission_pause": {
      const missionId = typed.payload.mission_id;
      if (!priorityQueue.pauseMission(missionId, sessionId)) {
        sendMissionState(missionId, dbHelper.getMissionQueueEntry(missionId)?.status || "UNKNOWN", "mission_not_pausable");
        return;
      }
      // Stopping the loop is the only way to actually pause: the tool process alone is not the mission.
      requestMissionAbort(missionId);
      interruptionHandler.interruptMission(missionId, "operator_pause").catch(() => {});
      return;
    }
    case "mission_resume": {
      const missionId = typed.payload.mission_id;
      if (!priorityQueue.resumeMission(missionId, sessionId)) {
        sendMissionState(missionId, dbHelper.getMissionQueueEntry(missionId)?.status || "UNKNOWN", "mission_not_resumable");
        return;
      }
      dbHelper.updateMissionStatus(missionId, "ACTIVE");
      resumeMissionExecution(missionId);
      return;
    }
    case "mission_interrupt": {
      const missionId = typed.payload.mission_id;
      if (!dbHelper.getMissionQueueEntry(missionId)) {
        sendMissionState(missionId, "UNKNOWN", "mission_not_found");
        return;
      }
      requestMissionAbort(missionId);
      ipcPipe.sendTo({ type: "interruption", payload: { mission_id: missionId, reason: typed.payload.force ? "operator_force_interrupt" : "operator_interrupt" } }, sessionId ?? missionId);
      interruptionHandler.interruptMission(missionId, "operator_interrupt").catch(() => {});
      return;
    }
    case "mission_priority": {
      const missionId = typed.payload.mission_id;
      const entry = dbHelper.getMissionQueueEntry(missionId);
      if (!entry) {
        sendMissionState(missionId, "UNKNOWN", "mission_not_found");
        return;
      }
      const priority = boundedInt(typed.payload.priority, Number(entry.priority), -MAX_PRIORITY, MAX_PRIORITY);
      dbHelper.getDb().prepare("UPDATE mission_queue SET priority = ? WHERE mission_id = ?").run(priority, missionId);
      sendMissionState(missionId, String(entry.status));
      return;
    }
    case "mission_budget": {
      const missionId = typed.payload.mission_id;
      const entry = dbHelper.getMissionQueueEntry(missionId);
      if (!entry) {
        sendMissionState(missionId, "UNKNOWN", "mission_not_found");
        return;
      }
      const tokens = boundedInt(typed.payload.tokens, Number(entry.budget_allocated_tokens), 1, MAX_MISSION_BUDGET);
      dbHelper.getDb().prepare("UPDATE mission_queue SET budget_allocated_tokens = ? WHERE mission_id = ?").run(tokens, missionId);
      sendMissionState(missionId, String(entry.status));
      return;
    }
    case "budget_refill": {
      const tokens = Number(typed.payload.tokens);
      if (!isValidTokenCount(tokens) || tokens <= 0 || tokens > MAX_REFILL_TOKENS) {
        ipcPipe.send({ type: "alert", payload: { severity: "warning", message: "Budget refill rejected: invalid token count" } });
        return;
      }
      try {
        budgetPool.refill(tokens);
        publishBudgetUpdate();
      } catch (error) {
        ipcPipe.send({ type: "alert", payload: { severity: "warning", message: `Budget refill refused: ${(error as Error).message}` } });
      }
      return;
    }
    case "agent_feedback": {
      const result = fleetSupervisor.recordFeedback(typed.payload);
      if (!result.ok) {
        ipcPipe.send({ type: "alert", payload: { severity: "warning", message: `Feedback refused: ${result.error}` } });
      }
      return;
    }
    default:
      // ack, nak and engine-only frame types need no processing here.
      return;
  }
}

// ---------------------------------------------------------------------------------------
// Startup / shutdown
// ---------------------------------------------------------------------------------------

function registerInterruptionContracts(): void {
  const removeTempFiles = async (_pids: number[], tempPaths: string[] = []) => {
    for (const tempPath of tempPaths) {
      try {
        if (fsSync.existsSync(tempPath)) fsSync.unlinkSync(tempPath);
      } catch {
        // ignore
      }
    }
  };

  interruptionHandler.registerToolContract("browser_automator", {
    graceful_timeout_ms: 15000,
    cleanup_fn: async () => {
      console.error("[CONTRACT] browser_automator cleanup: close any remaining browser contexts");
    }
  });

  interruptionHandler.registerToolContract("asset_optimizer", { graceful_timeout_ms: 30000, cleanup_fn: removeTempFiles });

  interruptionHandler.registerToolContract("sandbox", {
    graceful_timeout_ms: 10000,
    cleanup_fn: async (pids) => {
      for (const pid of pids) {
        if (!isKillablePid(pid)) continue;
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  });

  interruptionHandler.registerToolContract("backup", { graceful_timeout_ms: 60000, cleanup_fn: removeTempFiles });
  interruptionHandler.registerToolContract("service_manager", { graceful_timeout_ms: 5000 });
  interruptionHandler.registerToolContract("patch", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("binary_inspector", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("network_audit", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("search", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("telemetry", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("marketing_policy", { graceful_timeout_ms: 5000 });
  interruptionHandler.registerToolContract("metrics_ledger", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("playbook_compiler", { graceful_timeout_ms: 10000 });
  interruptionHandler.registerToolContract("agent_loop", { graceful_timeout_ms: 5000 });
}

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[ENGINE] ${signal} received, shutting down`);
  scheduler.stop();
  heartbeat.stop();
  fleetSupervisor.stop();
  resourceGuard.stop();
  for (const timeout of activeTimers.values()) clearTimeout(timeout);
  activeTimers.clear();
  ipcPipe.stop();
  process.exit(0);
}

async function main(): Promise<void> {
  dbHelper.ensureSchema();
  const runner = new MigrationRunner(dbHelper.getDb());
  await runner.run();

  registerInterruptionContracts();
  setProcessTracker({
    track: (missionId, pid, toolName, tempPaths) => interruptionHandler.trackProcess(missionId, pid, toolName, tempPaths),
    untrack: (missionId) => interruptionHandler.untrackProcess(missionId)
  });
  interruptionHandler.setHumanDirectiveHandler((taskId, approved) => {
    receiveHumanReconciliationDirective(taskId, approved).catch((error) => console.error("[RECONCILIATION] failed:", error));
  });

  scheduler.setDispatcher(runScheduledMission);
  await ipcPipe.start();
  ipcPipe.onIncoming(handleInboundFrame);

  heartbeat.start();
  fleetSupervisor.start();

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("kore-os-TEP System core fully loaded and listening on standard IO channels.");

  reconcileInterruptedMissions();
  // Pending legacy tasks are not executed at startup: the operator (or a mission) starts them.
  purgeEngine.executeMissionPurge();
  scheduler.start();

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Fatal initialization collapse:", err);
  process.exit(1);
});
