import * as os from "node:os";

export interface HeartbeatPayload {
  ts: number;
  /** CPU load in percent over the last interval (0-100). */
  cpu: number;
  /** Bytes of RAM used. */
  ram: number;
  /** Cumulative tokens reported by the engine since startup. */
  tokens: number;
  /** Tokens per minute over the last interval. */
  burnRate?: number;
  ceilActive?: boolean;
  budgetRemaining?: number | undefined;
}

/** CPU time accumulated since boot, split into idle and total. */
function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const [kind, value] of Object.entries(cpu.times)) {
      total += value;
      if (kind === "idle") idle += value;
    }
  }
  return { idle, total };
}

export class Heartbeat {
  private timer: NodeJS.Timeout | null = null;
  private cumulativeTokens = 0;
  private tokensAtLastTick = 0;
  private lastTickAt = Date.now();
  private lastCpu = cpuTimes();
  private lastCpuLoad = 0;

  constructor(
    private readonly ipc: any,
    private readonly stateMachine: any,
    private readonly intervalMs = 5000,
    private readonly budgetRemaining?: () => number
  ) {}

  public start(): void {
    if (this.timer) return;
    this.lastTickAt = Date.now();
    this.lastCpu = cpuTimes();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Records tokens used by a model call (input + output). Ignored when the counts are not valid numbers. */
  public addTokens(inputTokens: number = 0, outputTokens: number = 0): void {
    const added = (Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0)
      + (Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0);
    this.cumulativeTokens += added;
  }

  public getCumulativeTokens(): number {
    return this.cumulativeTokens;
  }

  /** Load between the two latest samples; the boot-time average is only used for the first tick. */
  private sampleCpuLoad(): number {
    const current = cpuTimes();
    const totalDelta = current.total - this.lastCpu.total;
    const idleDelta = current.idle - this.lastCpu.idle;
    this.lastCpu = current;
    if (totalDelta <= 0) return this.lastCpuLoad;
    this.lastCpuLoad = ((totalDelta - idleDelta) / totalDelta) * 100;
    return this.lastCpuLoad;
  }

  private tick(): void {
    const now = Date.now();
    const elapsedMin = Math.max((now - this.lastTickAt) / 60_000, 1e-6);
    const cpu = this.sampleCpuLoad();
    const tokensUsed = this.cumulativeTokens - this.tokensAtLastTick;
    this.lastTickAt = now;
    this.tokensAtLastTick = this.cumulativeTokens;

    const payload: HeartbeatPayload = {
      ts: now,
      cpu: Math.round(cpu * 100) / 100,
      ram: os.totalmem() - os.freemem(),
      tokens: this.cumulativeTokens,
      burnRate: Math.round((tokensUsed / elapsedMin) * 100) / 100
    };
    const remaining = this.budgetRemaining?.();
    if (Number.isFinite(remaining)) payload.budgetRemaining = remaining;

    try {
      // No session: the gateway broadcasts the heartbeat to every operator connection.
      this.ipc.send({ type: "telemetry_heartbeat", payload });
    } catch {
      // best-effort
    }
  }
}
