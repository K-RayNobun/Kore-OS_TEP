import { ApiGuardMiddleware, type RetryEvent } from "./api_guard_middleware.js";
import { buildAgentSystemPrompt } from "../prompts/agent_system_prompt.js";
import { getAvailableActions } from "./tool_dispatcher.js";
import { Interpreter } from "./interpreter.js";
import { Reporter, type DecisionRecordResult, type ObservationRecordResult, type TaskStateUpdateResult, type ReportWriteResult } from "./reporter.js";
import { loadTaskState, createTaskState, type TaskStateFile, getTaskStatePath } from "./task_state_manager.js";
import * as dbHelper from "./database_helper.js";
import { callGemini, callZhipu } from "./llm_client.js";
import { PromptReformulator, type ReformulatedPrompt } from "./prompt_reformulator.js";
import { sysInspect, type SysInspectParams } from "./sys_inspect.js";
import { buildExecutionLog, writeExecutionLog, type MicroStep } from "./execution_logger.js";
import type { Broadcaster } from "./ipc_pipe.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { ALLOWED_ROOTS } from "./security_guard.js";

/** After this many unreadable model replies in a row the task is stopped instead of retrying blindly. */
const MAX_CONSECUTIVE_PARSE_FAILURES = 3;
const WORKSPACE_SRC = path.join(ALLOWED_ROOTS.WORKSPACE, "src");

export interface Mission {
  id: string;
  prompt: string;
}

export interface AgentLoopResult {
  missionId: string;
  completed: boolean;
  summary: string;
  cancelled?: boolean;
}

const abortRequests = new Set<string>();

export function requestMissionAbort(missionId: string): void {
  abortRequests.add(missionId);
}

export function clearMissionAbort(missionId: string): void {
  abortRequests.delete(missionId);
}

function isMissionAborted(missionId: string): boolean {
  return abortRequests.has(missionId);
}

const SCHEMA_NAME_MAP: Record<string, string> = {
  "GET_SYSTEM_TELEMETRY": "telemetrySchema",
  "EXECUTE_SANDBOX_COMMAND": "sandboxSchema",
  "PATCH_FILE_DIFF": "patchSchema",
  "MANAGE_BACKGROUND_SERVICE": "serviceSchema",
  "AUDIT_NETWORK_SOCKETS": "networkSchema",
  "STAGE_SECURE_BACKUP": "backupSchema",
  "INSPECT_BINARY_METADATA": "binarySchema",
  "OPTIMIZE_MARKETING_ASSETS": "assetSchema",
  "WRITE_TECHNICAL_REPORT": "techReportSchema",
  "WRITE_EXECUTIVE_REPORT": "execReportSchema",
  "WRITE_REFLECTION": "reflectionSchema",
  "EXECUTE_BROWSER_FLOW": "browserSchema",
  "LOG_CAMPAIGN_METRICS": "metricsSchema",
  "RECORD_GIT_MILESTONE": "milestoneSchema",
  "REFORMULATE_PROMPT": "reformulateSchema",
  "SYS_INSPECT": "sysInspectSchema"
};

function detectCompletionSignal(thought: string): "TASK_COMPLETE" | "MISSION_COMPLETE" | undefined {
  if (thought.includes("MISSION_COMPLETE")) return "MISSION_COMPLETE";
  if (thought.includes("TASK_COMPLETE")) return "TASK_COMPLETE";
  return undefined;
}

export class AgentLoop {
  private apiGuard: ApiGuardMiddleware;
  private interpreter: Interpreter;
  private reporter: Reporter;
  private maxStepsPerTask: number;
  private readonly ipcBroadcaster: Broadcaster | null;
  private readonly stateBroadcaster: ((state: Record<string, unknown>) => void) | null;
  private inputTokens = 0;
  private outputTokens = 0;
  private readonly startedAt = Date.now();

  constructor(apiGuard: ApiGuardMiddleware, ipcBroadcaster: Broadcaster | null = null, stateBroadcaster: ((state: Record<string, unknown>) => void) | null = null, maxStepsPerTask = 50) {
    this.apiGuard = apiGuard;
    this.interpreter = new Interpreter();
    this.reporter = new Reporter();
    this.maxStepsPerTask = maxStepsPerTask;
    this.ipcBroadcaster = ipcBroadcaster;
    this.stateBroadcaster = stateBroadcaster;
  }

  async executeMission(prompt: string, missionIdOverride?: string): Promise<AgentLoopResult> {
    const overallStart = Date.now();
    // The prompt is operator input: it is stored in the mission row, not printed.
    console.error("[AGENT_LOOP] executeMission START", { missionId: missionIdOverride });
    const reformulator = new PromptReformulator();
    const reformulated: ReformulatedPrompt = reformulator.reformulate(prompt, missionIdOverride);
    console.error("[AGENT_LOOP] reformulate DONE", { status: reformulated.status, mission_id: reformulated.mission_id, tool_chain_length: reformulated.tool_chain?.length ?? 0 });

    if (reformulated.status === "VALIDATION_ERROR") {
      const missionId = reformulated.mission_id;
      dbHelper.createMission(missionId, prompt);
      dbHelper.updateMissionStatus(missionId, "ACTIVE");
      const entry = `**REFORMULATE_ERROR** Missing required parameters: ${reformulated.validation_errors.join(", ")}`;
      await this.reporter.writeTechnicalReport(missionId, entry);
      return {
        missionId,
        completed: false,
        summary: "Mission blocked: Invalid or incomplete prompt structure"
      };
    }

    const missionId = reformulated.mission_id;
    dbHelper.createMission(missionId, prompt);
    dbHelper.updateMissionStatus(missionId, "ACTIVE");

    this.stateBroadcaster?.({ state: "RUNNING", mission_id: missionId });

    const tasks = reformulated.tool_chain.map(tool => ({
      id: null,
      description: JSON.stringify({ tool: tool.tool, parameters: tool.parameters, output_marker: tool.output_marker })
    }));

    this.ipcBroadcaster?.({ type: "mission_start", payload: { mission_id: missionId, prompt, tasks_count: tasks.length } });

    const technicalReportEntry = `## Mission Start: ${missionId}\n**Prompt:** ${prompt}\n**Reformulated Tool Chain:** ${JSON.stringify(reformulated.tool_chain, null, 2)}\n`;
    const technicalPath = await this.reporter.writeTechnicalReport(missionId, technicalReportEntry);
    this.emitArtifact(missionId, path.basename(technicalPath.path), technicalPath.path, fs.statSync(technicalPath.path).size, "text/markdown");

    const microSteps: MicroStep[] = [];

    // The mission status reflects what its tasks did; a mission whose tasks failed is not a success.
    let completedTasks = 0;
    let cancelled = false;
    const taskOutcomes: string[] = [];

    for (let taskIndex = 0; taskIndex < tasks.length; taskIndex++) {
      if (isMissionAborted(missionId)) {
        clearMissionAbort(missionId);
        cancelled = true;
        break;
      }
      const task = tasks[taskIndex]!;
      const taskId = task.id || dbHelper.createTask(task.description);
      const taskState = await createTaskState(taskId, missionId);
      await this.reporter.updateTaskStatus(taskId, "RUNNING");

      console.error("[AGENT_LOOP] task START", { taskId });

      this.ipcBroadcaster?.({ type: "task_start", payload: { task_id: taskId, mission_id: missionId, description: task.description } });

      const retryEvents: RetryEvent[] = [];

      const result = await this.runTaskLoop(missionId, taskId, task.description, taskState, microSteps, retryEvents);
      console.error("[AGENT_LOOP] task END", { taskId, completed: result.completed, cancelled: Boolean(result.cancelled) });

      const outcome = result.completed ? "done" : result.cancelled ? "cancelled" : `failed after ${this.maxStepsPerTask} steps without completion`;
      taskOutcomes.push(`- Task ${taskIndex + 1}: ${outcome}`);
      if (result.completed) {
        completedTasks++;
        await this.reporter.updateTaskStatus(taskId, "DONE");
      } else {
        cancelled = cancelled || Boolean(result.cancelled);
        await this.reporter.updateTaskStatus(taskId, result.cancelled ? "CANCELLED" : "FAILED");
        if (result.cancelled) break;
      }
    }

    const missionStatus = cancelled ? "CANCELLED" : completedTasks === tasks.length ? "COMPLETED" : "FAILED";
    const progress = `${completedTasks}/${tasks.length} tasks done`;
    const executiveSummary = cancelled
      ? `Mission ${missionId} stopped by the operator: ${progress}.\n${taskOutcomes.join("\n")}`
      : missionStatus === "COMPLETED"
        ? `Mission ${missionId} completed: ${progress}.`
        : `Mission ${missionId} finished with failures: ${progress}.\n${taskOutcomes.join("\n")}`;
    await this.reporter.writeExecutiveSummary(missionId, executiveSummary);

    const completedAt = new Date().toISOString();
    const totalDurationMs = Date.now() - overallStart;
    console.error("[AGENT_LOOP] executeMission END", { missionId, status: missionStatus, completedTasks, totalTasks: tasks.length, totalDurationMs });

    // A paused mission keeps its status until the operator resumes it; the orchestrator owns that case.
    if (dbHelper.getMissionQueueEntry(missionId)?.status !== "PAUSED") {
      dbHelper.updateMissionStatus(missionId, missionStatus, completedAt);
    }

    this.ipcBroadcaster?.({ type: "mission_complete", payload: { mission_id: missionId, status: missionStatus, total_duration_ms: totalDurationMs } });
    this.stateBroadcaster?.({ state: missionStatus, mission_id: missionId });

    try {
      const log = await buildExecutionLog({
        missionId,
        prompt,
        status: missionStatus,
        startedAt: new Date(overallStart).toISOString(),
        completedAt,
        totalDurationMs,
        reformulatedToolChain: reformulated.tool_chain,
        tasks,
        microSteps
      });
      await writeExecutionLog(log);
    } catch (logError) {
      console.error("[EXECUTION_LOGGER_ERROR]", logError);
    }

    return {
      missionId,
      completed: missionStatus === "COMPLETED",
      summary: executiveSummary,
      cancelled
    };
  }

  private emitArtifact(missionId: string, fileName: string, filePath: string, fileSize: number, mimeType: string): void {
    this.ipcBroadcaster?.({
      type: "artifact_manifest",
      payload: {
        id: `artifact-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        mission_id: missionId,
        file_name: fileName,
        file_path: filePath,
        file_size: fileSize,
        mime_type: mimeType
      }
    });
  }

  private async decomposeMission(prompt: string): Promise<{ tasks: { id: number | null; description: string }[] }> {
    const systemPrompt = `You are a mission planner. Analyze the user's goal and decompose it into explicit, executable tasks if needed.
If the goal is simple, return a single task.
If complex, break it into 2-5 sequential or parallel tasks.

Emits ONLY valid JSON:
{
  "isComplex": boolean,
  "tasks": [
    { "description": "Clear, actionable task description" }
  ]
}`;

    const retryEvents: RetryEvent[] = [];
    const response = await this.apiGuard.executeWithRetry("zhipu", async (apiKey) => {
      const text = await callZhipu(apiKey, `${systemPrompt}\n\nGoal: ${prompt}`);
      return { text };
    }, null, retryEvents);

    let parsed: any;
    try {
      parsed = JSON.parse(response.text);
    } catch {
      return { tasks: [{ id: null, description: prompt }] };
    }

    if (!parsed.tasks || !Array.isArray(parsed.tasks) || parsed.tasks.length === 0) {
      return { tasks: [{ id: null, description: prompt }] };
    }

    return {
      tasks: parsed.tasks.map((t: any) => ({
        id: null as number | null,
        description: typeof t === "string" ? t : t.description || String(t)
      }))
    };
  }

  private async runTaskLoop(
    missionId: string,
    taskId: number,
    taskDescription: string,
    initialState: TaskStateFile,
    microSteps: MicroStep[],
    retryEvents: RetryEvent[]
  ): Promise<{ completed: boolean; cancelled?: boolean }> {
    let state = initialState;
    let steps = 0;
    let consecutiveParseFailures = 0;

    while (steps < this.maxStepsPerTask) {
      steps++;
      if (isMissionAborted(missionId)) {
        console.error("[AGENT_LOOP] Abort requested for mission", { missionId });
        const stopState = dbHelper.getMissionQueueEntry(missionId)?.status === "PAUSED" ? "PAUSED" : "CANCELLED";
        this.ipcBroadcaster?.({ type: "interruption", payload: { mission_id: missionId, reason: stopState === "PAUSED" ? "operator_pause" : "operator_cancel" } });
        this.stateBroadcaster?.({ state: stopState, mission_id: missionId });
        clearMissionAbort(missionId);
        return { completed: false, cancelled: true };
      }
      const loopStart = Date.now();

      let skeletonInjection: MicroStep["skeleton_injection"] = undefined;
      if (steps === 1) {
        try {
          const params: SysInspectParams = { mode: "skeleton", targetPath: WORKSPACE_SRC };
          const skeleton = await sysInspect(params);
          const cacheHit = (skeleton as any).cache_hit || false;
          skeletonInjection = {
            attempted: true,
            success: true,
            cache_hit: cacheHit,
            target_path: params.targetPath || WORKSPACE_SRC,
            truncated_length: JSON.stringify(skeleton).substring(0, 2000).length,
            files_indexed: (skeleton as any).imports?.length || 0
          };
        } catch {
          skeletonInjection = {
            attempted: true,
            success: false,
            cache_hit: false,
            target_path: WORKSPACE_SRC,
            truncated_length: 0,
            files_indexed: 0
          };
        }
      }

      const systemPrompt = buildAgentSystemPrompt(getAvailableActions());
      const stateSummaryBefore = this.buildStateSummary(state);
      const userPrompt = `Mission: ${missionId}\nTask: ${taskDescription}\n\nCurrent task state:\n${stateSummaryBefore}\n\nWhat is your next decision?`;

      const llmStart = Date.now();
      console.error("[AGENT_LOOP] LLM call START", { taskId, step: steps, provider: "zhipu" });
      const activeKeyId = this.apiGuard.getActiveKeyId("zhipu");
      const llmResponse = await this.apiGuard.executeWithRetry("zhipu", async (apiKey) => {
        const text = await callZhipu(apiKey, `${systemPrompt}\n\n${userPrompt}`);
        return { text };
      }, null, retryEvents);
      const llmDuration = Date.now() - llmStart;
      console.error("[AGENT_LOOP] LLM call END", { taskId, step: steps, durationMs: llmDuration, responseLength: llmResponse.text?.length ?? 0 });
      const rawResponseText = llmResponse.text;
      const estimatedTokens = Math.floor((systemPrompt.length + userPrompt.length) / 4);
      const estimatedResponseTokens = Math.floor(rawResponseText.length / 4);

      this.inputTokens += estimatedTokens;
      this.outputTokens += estimatedResponseTokens;

      const llmRequest: MicroStep["llm_request"] = {
        prompt: userPrompt,
        system_prompt_preview: systemPrompt.substring(0, 500) + (systemPrompt.length > 500 ? "..." : ""),
        provider: "zhipu",
        model: "glm-4.5-flash",
        attempt: retryEvents.length + 1,
        api_key_id: activeKeyId,
        request_chars: systemPrompt.length + userPrompt.length,
        estimated_tokens: estimatedTokens
      };

      const llmResponseData: MicroStep["llm_response"] = {
        raw_text: rawResponseText,
        char_count: rawResponseText.length,
        truncated: rawResponseText.length > 2000
      };

      let decisionParsing: MicroStep["decision_parsing"];
      let decision: { thought: string; action: string | null; parameters: Record<string, unknown> };
      try {
        const sanitized = rawResponseText.replace(/```json/g, "").replace(/```/g, "").trim();
        const parsed = JSON.parse(sanitized);
        decision = {
          thought: parsed.thought || "",
          action: parsed.action ?? null,
          parameters: parsed.parameters || {}
        };
        if (typeof parsed.thought !== "string" || (parsed.action !== undefined && parsed.action !== null && typeof parsed.action !== "string")) {
          throw new SyntaxError('expected {"thought": string, "action": string|null, "parameters": object}');
        }
        consecutiveParseFailures = 0;
        decisionParsing = {
          success: true,
          sanitized_text: sanitized.substring(0, 1000) + (sanitized.length > 1000 ? "..." : ""),
          parsed_decision: parsed
        };
      } catch (parseError: any) {
        consecutiveParseFailures++;
        const remaining = MAX_CONSECUTIVE_PARSE_FAILURES - consecutiveParseFailures;
        // The corrective message is written to the task state, which is shown to the model at the next step.
        decision = {
          thought: `[FORMAT ERROR] Your previous reply was not the expected JSON object (${parseError.message || String(parseError)}). `
            + (remaining > 0
              ? `Reply ONLY with JSON: {"thought": "...", "action": "<action name or null>", "parameters": {}}. Attempts left: ${remaining}.`
              : "The task is stopped after repeated unreadable replies."),
          action: null,
          parameters: {}
        };
        decisionParsing = {
          success: false,
          sanitized_text: rawResponseText.replace(/```json/g, "").replace(/```/g, "").trim().substring(0, 1000),
          parsed_decision: null,
          parse_error: parseError.message || String(parseError),
          parse_failures_in_a_row: consecutiveParseFailures
        } as any;
      }

      if (decisionParsing && !decisionParsing.success && consecutiveParseFailures >= MAX_CONSECUTIVE_PARSE_FAILURES) {
        await this.reporter.recordDecision(missionId, taskId, decision);
        await this.reporter.updateTaskStateFile(taskId, decision, null);
        console.error("[AGENT_LOOP] Task stopped: unreadable model replies", { taskId, failures: consecutiveParseFailures });
        return { completed: false };
      }

      const completionSignal = detectCompletionSignal(decision.thought);
      const reflectionType = completionSignal ? "completion" : decision.action ? "tool_action" : "null_action_continue";

      let validationPhase: MicroStep["validation_phase"] = undefined;
      if (decision.action) {
        const schemaName = SCHEMA_NAME_MAP[decision.action];
        // Parameters are validated by the tool's own schema at execution; here only the action name is known.
        validationPhase = {
          status: schemaName ? "known_action" : "unknown_action",
          validated_action: decision.action,
          schema_used: schemaName || "unknown"
        };
      }

      let toolExecutionPhase: MicroStep["tool_execution_phase"] = undefined;
      let observationPhase: MicroStep["observation_phase"] = undefined;
      let decisionRecordPhase: MicroStep["decision_record_phase"] = undefined;
      let observationRecordPhase: MicroStep["observation_record_phase"] = undefined;
      let taskStateUpdatePhase: MicroStep["task_state_update_phase"] = undefined;

      if (completionSignal) {
        const reflectionStart = Date.now();
        const reflectionResult = await this.reporter.writeReflection(taskId, decision.thought);
        const reflectionDuration = Date.now() - reflectionStart;
        this.emitArtifact(missionId, path.basename(reflectionResult.path), reflectionResult.path, fs.statSync(reflectionResult.path).size, "text/markdown");

        const decisionRecord = await this.reporter.recordDecision(missionId, taskId, decision) as DecisionRecordResult;

        microSteps.push({
          micro_step_id: `micro_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
          loop_iteration: steps,
          task_state_step_id: undefined,
          phase: "reflection",
          started_at: new Date(loopStart).toISOString(),
          duration_ms: Date.now() - loopStart,
          llm_request: llmRequest,
          llm_response: llmResponseData,
          decision_parsing: decisionParsing,
          validation_phase: validationPhase,
          tool_execution_phase: {
            status: "SUCCESS",
            output_path: reflectionResult.path,
            duration_ms: reflectionDuration
          },
          observation_phase: observationPhase,
          decision_record_phase: {
            decision_id: decisionRecord.decisionId,
            duration_ms: decisionRecord.duration_ms
          },
          observation_record_phase: observationRecordPhase,
          task_state_update_phase: taskStateUpdatePhase,
          retry_events: retryEvents.length > 0 ? [...retryEvents] : [],
          skeleton_injection: skeletonInjection,
          reflection_type: reflectionType,
          completion_signal: completionSignal,
          state_summary_before: stateSummaryBefore,
          state_summary_after: stateSummaryBefore
        } as any);

        return { completed: true };
      }

      const decisionRecord = await this.reporter.recordDecision(missionId, taskId, decision) as DecisionRecordResult;
      decisionRecordPhase = {
        decision_id: decisionRecord.decisionId,
        duration_ms: decisionRecord.duration_ms
      };

      const telemetryPayload: Record<string, unknown> = {
        task_id: taskId,
        mission_id: missionId,
        thought: decision.thought,
        action: decision.action,
        parameters: decision.parameters,
        input_tokens: this.inputTokens,
        output_tokens: this.outputTokens
      };
      if (this.startedAt) {
        telemetryPayload.burn_rate = (this.outputTokens / ((Date.now() - this.startedAt) / 1000)) * 60;
      }
      this.ipcBroadcaster?.({ type: "thinking", payload: telemetryPayload });

      if (!decision.action) {
        const taskStateUpdate = await this.reporter.updateTaskStateFile(taskId, decision, null) as TaskStateUpdateResult;
        const stateSummaryAfter = this.buildStateSummary(taskStateUpdate.state);

        const obsPhase = observationPhase as any;
        microSteps.push({
          micro_step_id: `micro_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
          loop_iteration: steps,
          task_state_step_id: state.steps.length + 1,
          phase: "reflection",
          started_at: new Date(loopStart).toISOString(),
          duration_ms: Date.now() - loopStart,
          llm_request: llmRequest,
          llm_response: llmResponseData,
          decision_parsing: decisionParsing,
          validation_phase: validationPhase,
          tool_execution_phase: toolExecutionPhase,
          observation_phase: obsPhase,
          decision_record_phase: decisionRecordPhase,
          observation_record_phase: observationRecordPhase,
          task_state_update_phase: {
            new_step_index: state.steps.length + 1,
            duration_ms: taskStateUpdate.duration_ms,
            file_path: getTaskStatePath(taskId)
          },
          retry_events: retryEvents.length > 0 ? [...retryEvents] : [],
          skeleton_injection: skeletonInjection,
          reflection_type: reflectionType,
          completion_signal: completionSignal,
          state_summary_before: stateSummaryBefore,
          state_summary_after: stateSummaryAfter
        } as any);

        state = taskStateUpdate.state;
        continue;
      }

      const interpretStart = Date.now();
      const observation = await this.interpreter.interpret(decision);
      const interpretDuration = Date.now() - interpretStart;

      if (observation) {
        observationPhase = {
          status: observation.status,
          output: observation.output,
          execution_time_ms: observation.executionTimeMs,
          error: observation.error ?? undefined
        } as any;
      }

      const observationRecord = await this.reporter.recordObservation(decisionRecord.decisionId, observation!) as ObservationRecordResult;
      if (observationRecord) {
        observationRecordPhase = {
          observation_id: observationRecord.observationId,
          duration_ms: observationRecord.duration_ms
        };
      }

      const taskStateUpdate = await this.reporter.updateTaskStateFile(taskId, decision, observation) as TaskStateUpdateResult;
      state = taskStateUpdate.state;
      const stateSummaryAfter = this.buildStateSummary(state);

      if (observation && observation.status === "SUCCESS") {
        const writeStart = Date.now();
        // The report records what the tool actually returned, never a canned success sentence.
        const toolOutput = typeof observation.output === "string" ? observation.output : JSON.stringify(observation.output ?? "");
        const writeResult = decision.action === "WRITE_EXECUTIVE_REPORT"
          ? await this.reporter.writeExecutiveSummary(missionId, toolOutput.slice(0, 4000) || `Tool ${decision.action} completed for task ${taskId}.`)
          : await this.reporter.writeTechnicalReport(missionId, `Tool ${decision.action} completed for task ${taskId}.\n\n${toolOutput.slice(0, 2000)}`);
        const writeDuration = Date.now() - writeStart;
        this.emitArtifact(missionId, path.basename(writeResult.path), writeResult.path, fs.statSync(writeResult.path).size, "text/markdown");

        toolExecutionPhase = {
          status: "SUCCESS",
          output_path: writeResult.path,
          duration_ms: writeDuration
        };
      } else if (observation && observation.status === "FAILED") {
        toolExecutionPhase = {
          status: "FAILED",
          error: observation.error ?? undefined
        } as any;
      } else {
        toolExecutionPhase = {
          status: observation?.status || "UNKNOWN"
        };
      }

      const executionTelemetry: Record<string, unknown> = {
        task_id: taskId,
        mission_id: missionId,
        action: decision.action,
        status: toolExecutionPhase?.status,
        output: toolExecutionPhase?.output_path,
        error: toolExecutionPhase?.error,
        duration_ms: toolExecutionPhase?.duration_ms,
        input_tokens: this.inputTokens,
        output_tokens: this.outputTokens
      };
      if (this.startedAt) {
        executionTelemetry.burn_rate = (this.outputTokens / ((Date.now() - this.startedAt) / 1000)) * 60;
      }
      this.ipcBroadcaster?.({ type: "tool_execution", payload: executionTelemetry });

      microSteps.push({
        micro_step_id: `micro_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
        loop_iteration: steps,
        task_state_step_id: state.steps.length,
        phase: "tool_execution",
        started_at: new Date(loopStart).toISOString(),
        duration_ms: Date.now() - loopStart,
        llm_request: llmRequest,
        llm_response: llmResponseData,
        decision_parsing: decisionParsing,
        validation_phase: validationPhase,
        tool_execution_phase: toolExecutionPhase,
        observation_phase: observationPhase,
        decision_record_phase: decisionRecordPhase,
        observation_record_phase: observationRecordPhase,
          task_state_update_phase: {
            new_step_index: taskStateUpdate.state.steps.length,
            duration_ms: taskStateUpdate.duration_ms,
            file_path: getTaskStatePath(taskId)
          },
        retry_events: retryEvents.length > 0 ? [...retryEvents] : [],
        skeleton_injection: skeletonInjection,
        reflection_type: reflectionType,
        completion_signal: completionSignal,
        state_summary_before: stateSummaryBefore,
        state_summary_after: stateSummaryAfter
      } as any);
    }

    return { completed: false };
  }

  private buildStateSummary(state: TaskStateFile): string {
    const recentSteps = state.steps.slice(-5);
    if (recentSteps.length === 0) {
      return "No steps taken yet.";
    }

    const truncate = (s: string, n = 200) => (s.length > n ? s.substring(0, n) + "..." : s);

    return recentSteps
      .map(step => {
        let summary = `Step ${step.step}: ${truncate(step.decision.thought)}`;
        if (step.decision.action) {
          summary += ` | Action: ${step.decision.action}`;
        }
        if (step.observation) {
          summary += ` | Result: ${step.observation.status}`;
          if (step.observation.error) {
            summary += ` (${truncate(step.observation.error)})`;
          }
        }
        return summary;
      })
      .join("\n");
  }
}
