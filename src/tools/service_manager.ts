// src/tools/service_manager.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import * as fsSync from "node:fs";
import * as dbHelper from "../utils/database_helper.js";
import { validateAndResolvePath, ALLOWED_ROOTS } from "../utils/security_guard.js";

const execAsync = promisify(execFile);

const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const DAEMON_ACTIONS = new Set(["start", "stop", "restart", "status"]);
const RC_SERVICE_TIMEOUT_MS = 5000;

/** A daemon may only be addressed by an OpenRC service name: never by a shell fragment. */
export function assertServiceName(service: string): string {
  if (!SERVICE_NAME_RE.test(service)) {
    throw new Error(`Invalid service name: ${JSON.stringify(service)}`);
  }
  return service;
}

export function isKillablePid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (pid === process.pid || pid === process.ppid) return false;
  try {
    // Only processes of the same user may be signalled.
    return fsSync.statSync(`/proc/${pid}`).uid === process.getuid?.();
  } catch {
    return false;
  }
}

export class ServiceManager extends EventEmitter {
  getAvailableTasks(): any[] {
    return dbHelper.getAvailableTasks();
  }

  completeTask(taskId: number): void {
    dbHelper.updateTaskStatus(taskId, "DONE");
    console.log(`Task ${taskId} completed.`);
    this.emit("taskCompleted", taskId);
  }

  suspendTask(taskId: number): void {
    dbHelper.updateTaskStatus(taskId, "SUSPENDED");
    console.log(`Task ${taskId} suspended.`);
  }

  failTask(taskId: number, errorMessage: string): void {
    dbHelper.updateTaskStatus(taskId, "FAILED");
    console.log(`Task ${taskId} failed: ${errorMessage}`);
    this.emit("taskFailed", taskId);
  }

  public manage(service: string, action: 'start' | 'stop' | 'restart' | 'status' | 'kill'): string {
    try {
      assertServiceName(service);
      if (!DAEMON_ACTIONS.has(action)) {
        return `[ERROR] Unsupported OpenRC action: ${action}`;
      }
      // execFile passes arguments without a shell: no command injection is possible.
      return execFileSync("rc-service", [service, action], { encoding: 'utf8', timeout: RC_SERVICE_TIMEOUT_MS });
    } catch (e: any) {
      return `[ERROR] ${e.message}`;
    }
  }
}

export const serviceManager = new ServiceManager();

export function registerServiceManagerTool(server: McpServer) {
  server.tool(
    "manage_background_service",
    "Manages the lifecycle of background daemons and processes on Alpine Linux using OpenRC or standard process signals.",
    {
      target: z.string().describe("The name of the service (e.g., 'nginx') or a specific Process ID (PID)"),
      action: z.enum(["status", "start", "stop", "restart", "kill"]).describe("The lifecycle action to execute"),
      isSystemDaemon: z.boolean().default(false).describe("Set to true if targeting an OpenRC system service, false for standard user processes")
    },
    async ({ target, action, isSystemDaemon }) => {
      try {
        if (isSystemDaemon) {
          if (action === "kill") {
            return { isError: true, content: [{ type: "text", text: "Action 'kill' is invalid for OpenRC. Use 'stop'." }] };
          }
          const safeTarget = assertServiceName(target);
          const { stdout } = await execAsync("sudo", ["-n", "rc-service", safeTarget, action], { timeout: RC_SERVICE_TIMEOUT_MS });
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                status: "LIFECYCLE_ACTION_EXECUTED",
                target_process: safeTarget,
                action_taken: action,
                system_output: stdout.trim() || "Execution completed with no standard output.",
                warnings: "None"
              }, null, 2)
            }]
          };
        }

        if (action === "status") {
          assertServiceName(target);
          const { stdout } = await execAsync("ps", ["-eo", "pid=,comm="], { timeout: RC_SERVICE_TIMEOUT_MS });
          // Match the executable name exactly instead of any line containing the text.
          const matches = stdout.split("\n").map((line) => line.trim().split(/\s+/)).filter((parts) => parts[1] === target);
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                status: matches.length > 0 ? "PROCESS_FOUND" : "PROCESS_NOT_FOUND",
                target_process: target,
                pids: matches.slice(0, 10).map((parts) => Number(parts[0]))
              }, null, 2)
            }]
          };
        }

        if (action === "kill" || action === "stop") {
          const pid = parseInt(target, 10);
          if (isKillablePid(pid)) {
            process.kill(pid, action === "kill" ? "SIGKILL" : "SIGTERM");
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  status: "SIGNAL_SENT",
                  target_process: target,
                  action_taken: action,
                  signal: action === "kill" ? "SIGKILL" : "SIGTERM"
                }, null, 2)
              }]
            };
          }
          return { isError: true, content: [{ type: "text", text: `Refused: ${target} is not a PID owned by the current user (PID 1, the engine itself and other users' processes are protected).` }] };
        }

        return { isError: true, content: [{ type: "text", text: `Action '${action}' requires custom shell execution for non-daemon processes.` }] };

      } catch (error: any) {
        if (action === "status" && !isSystemDaemon) {
          return {
            content: [{ type: "text", text: JSON.stringify({ status: "PROCESS_NOT_FOUND", target_process: target }, null, 2) }]
          };
        }

        return {
          isError: true,
          content: [{ type: "text", text: `Service management failure: ${error.message}\nStderr: ${error.stderr || 'N/A'}` }]
        };
      }
    }
  );
}