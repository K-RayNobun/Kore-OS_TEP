import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface SandboxRunOptions {
  memoryMb?: number;
  cpuTimeMs?: number;
  tempDir?: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface SandboxRunResult {
  pid: number;
  tempDir: string;
  promise: Promise<string>;
}

/** Captured output is capped: a chatty binary cannot grow the engine's memory without limit. */
const MAX_CAPTURED_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_MEMORY_MB = 512;
const DEFAULT_CPU_TIME_MS = 60_000;
const MAX_CPU_TIME_MS = 10 * 60_000;
/** Variables the caller may not override: they control what the sandboxed binary loads and where it writes. */
const PROTECTED_ENV_KEYS = new Set(["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "SHELL", "PWD", "NODE_OPTIONS"]);
const PRLIMIT_CANDIDATES = ["/usr/bin/prlimit", "/bin/prlimit"];
let prlimitPath: string | null = null;

let prlimitAvailable: boolean | null = null;

function cap(value: number | undefined, fallback: number, max: number): number {
  if (!Number.isFinite(value) || !value || value <= 0) return fallback;
  return Math.min(Math.floor(value), max);
}

function truncate(text: string): string {
  return text.length > MAX_CAPTURED_OUTPUT_BYTES ? text.slice(0, MAX_CAPTURED_OUTPUT_BYTES) + "\n[truncated]" : text;
}

export class SandboxRunner {
  private activeRuns = new Map<number, { tempDir: string; cleanup: () => void }>();

  public run(binaryPath: string, args: string[] = [], options: SandboxRunOptions = {}): SandboxRunResult {
    const tmpDir = process.env.KORE_SANDBOX_TMP || os.tmpdir();
    const tempDir = options.tempDir || fs.mkdtempSync(path.join(tmpDir, "kore-sandbox-"));
    const memoryMb = cap(options.memoryMb, DEFAULT_MEMORY_MB, 65_536);
    const cpuTimeMs = cap(options.cpuTimeMs, DEFAULT_CPU_TIME_MS, MAX_CPU_TIME_MS);
    const cwd = options.cwd || tempDir;
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: tempDir, TMPDIR: tempDir };
    for (const [key, value] of Object.entries(options.env || {})) {
      if (PROTECTED_ENV_KEYS.has(key) || key.startsWith("LD_") || key.startsWith("NODE_") || typeof value !== "string") continue;
      env[key] = value;
    }

    // Limits are applied by prlimit (util-linux) when available: it execs the binary, so the pid is unchanged.
    let command = binaryPath;
    let commandArgs = args;
    if (this.prlimitIsAvailable()) {
      command = prlimitPath!;
      commandArgs = [`--as=${memoryMb * 1024 * 1024}`, `--cpu=${Math.max(1, Math.ceil(cpuTimeMs / 1000))}`, "--", binaryPath, ...args];
    }

    // detached: the child leads its own process group, so the whole tree can be signalled with kill(-pid).
    const child = spawn(command, commandArgs, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutAccumulator = "";
    let stderrAccumulator = "";
    child.stdout?.on("data", (data) => {
      if (stdoutAccumulator.length < MAX_CAPTURED_OUTPUT_BYTES) stdoutAccumulator += data.toString();
    });
    child.stderr?.on("data", (data) => {
      if (stderrAccumulator.length < MAX_CAPTURED_OUTPUT_BYTES) stderrAccumulator += data.toString();
    });

    const pid = child.pid || 0;
    const promise = new Promise<string>((resolve, reject) => {
      let settled = false;
      const killTimer = setTimeout(() => {
        this.killProcessGroup(pid);
        settled = true;
        reject(new Error(`[SANDBOX_TIMEOUT] Execution forced kill after ${cpuTimeMs}ms`));
        this.cleanupRun(pid);
      }, cpuTimeMs);

      child.on("close", (code, signal) => {
        clearTimeout(killTimer);
        if (settled) return;
        settled = true;
        if (code !== 0) {
          reject(new Error(`[SANDBOX_FAILURE] Process exited with ${code !== null ? `code ${code}` : `signal ${signal}`}. Stderr: ${truncate(stderrAccumulator)}`));
        } else {
          resolve(truncate(stdoutAccumulator).trim());
        }
        this.cleanupRun(pid);
      });

      child.on("error", (error) => {
        clearTimeout(killTimer);
        if (settled) return;
        settled = true;
        reject(new Error(`[SANDBOX_ERROR] ${error.message}`));
        this.cleanupRun(pid);
      });
    });
    // A caller that does not await the promise must not crash the engine on a failed run.
    promise.catch(() => {});

    if (pid) {
      this.activeRuns.set(pid, {
        tempDir,
        cleanup: () => {
          this.cleanupTempDir(tempDir);
        }
      });
    }

    return { pid, tempDir, promise };
  }

  /** Locates prlimit once (its path differs between glibc and BusyBox images). */
  private prlimitIsAvailable(): boolean {
    if (prlimitAvailable === null) {
      prlimitAvailable = false;
      for (const candidate of PRLIMIT_CANDIDATES) {
        try {
          if (fs.statSync(candidate).isFile()) {
            prlimitPath = candidate;
            prlimitAvailable = true;
            break;
          }
        } catch {
          // try the next location
        }
      }
    }
    return prlimitAvailable;
  }

  public getActiveRun(pid: number): { tempDir: string; cleanup: () => void } | undefined {
    return this.activeRuns.get(pid);
  }

  /** Kills the run if it is still alive, then removes its temp directory. */
  public terminate(pid: number): void {
    this.killProcessGroup(pid);
    this.cleanupRun(pid);
  }

  public cleanupRun(pid: number): void {
    const run = this.activeRuns.get(pid);
    if (run) {
      run.cleanup();
      this.activeRuns.delete(pid);
    }
  }

  private killProcessGroup(pid: number): void {
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // process already dead
      }
    }
  }

  private cleanupTempDir(tempDir: string): void {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

export const sandboxRunner = new SandboxRunner();
