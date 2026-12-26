import * as dbHelper from "./database_helper.js";

const DEFAULT_POOL_TOKENS = 100000;
const MINIMUM_RESERVE_RATIO = 0.1;
const MAX_POOL_TOKENS = 1_000_000_000_000;
const DEFAULT_MISSION_BUDGET = 50000;

export interface BudgetPoolDto {
  totalTokens: number;
  consumedTokens: number;
  actualTokensUsed: number;
  reservedTokens: number;
  reserveTokens: number;
  allocations: { missionId: string; allocated: number; consumed: number }[];
  burnRatePerMin: number;
  ceilActive: boolean;
}

/** Finite, non-negative token count. */
export function isValidTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function initialTotal(): number {
  const fromEnv = Number(process.env.KORE_BUDGET_POOL_TOKENS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return Math.min(Math.floor(fromEnv), MAX_POOL_TOKENS);
  return DEFAULT_POOL_TOKENS;
}

/**
 * Token budget of the engine. A mission *reserves* its allocation when it starts and
 * *consumes* tokens as the model uses them; the pool commits the larger of the two.
 * The engine owns the pool; the gateway mirrors it through budget_update frames.
 */
export class BudgetPool {
  private totalAllocated = initialTotal();
  private reservedByMission = new Map<string, number>();
  private consumedByMission = new Map<string, number>();

  public initialize(totalTokens = DEFAULT_POOL_TOKENS): void {
    if (!isValidTokenCount(totalTokens) || totalTokens <= 0 || totalTokens > MAX_POOL_TOKENS) {
      throw new RangeError("Pool size must be a positive token count");
    }
    this.totalAllocated = Math.floor(totalTokens);
    this.reservedByMission.clear();
    this.consumedByMission.clear();
  }

  public allocate(missionId: string, tokens: number): boolean {
    if (!isValidTokenCount(tokens)) {
      console.error("[BUDGET_POOL] Refused allocation: invalid token count", { missionId, requested: tokens });
      return false;
    }
    const currentReserved = this.reservedByMission.get(missionId) || 0;
    const newReserved = currentReserved + tokens;
    // What the other missions already commit counts too: the reserve is a pool-wide margin.
    const committedByOthers = this.committedTotal() - this.committed(missionId);
    const cap = this.totalAllocated * (1 - MINIMUM_RESERVE_RATIO);
    if (committedByOthers + newReserved > cap) {
      console.error("[BUDGET_POOL] Refused allocation: insufficient reserve", { missionId, requested: tokens, total: this.totalAllocated, currentReserved, committedByOthers });
      return false;
    }
    this.reservedByMission.set(missionId, newReserved);
    console.error("[BUDGET_POOL] Allocated", { missionId, tokens, totalReserved: newReserved, remaining: this.remaining() });
    return true;
  }

  public consume(missionId: string, tokens: number): void {
    if (!isValidTokenCount(tokens)) return;
    const current = this.consumedByMission.get(missionId) || 0;
    this.consumedByMission.set(missionId, current + tokens);
    // The status is re-written unchanged only while the mission is still active.
    dbHelper.updateMissionQueueStatusIfActive(missionId, String(dbHelper.getMissionQueueEntry(missionId)?.status ?? "RUNNING"), { budgetConsumed: current + tokens });
  }

  /** Frees the reservation; the tokens actually spent stay recorded on the mission. */
  public release(missionId: string): void {
    this.reservedByMission.delete(missionId);
    this.consumedByMission.delete(missionId);
  }

  private committed(missionId: string): number {
    return Math.max(this.reservedByMission.get(missionId) || 0, this.consumedByMission.get(missionId) || 0);
  }

  private committedTotal(): number {
    let totalCommitted = 0;
    for (const missionId of this.missionIds()) totalCommitted += this.committed(missionId);
    return totalCommitted;
  }

  public remaining(): number {
    return Math.max(0, this.totalAllocated - this.committedTotal());
  }

  public exhausted(requiredTokens: number = 0): boolean {
    return this.remaining() < requiredTokens;
  }

  public getConsumed(missionId: string): number {
    return this.consumedByMission.get(missionId) || 0;
  }

  public getTotalAllocated(): number {
    return this.totalAllocated;
  }

  public refill(additionalTokens: number): void {
    if (!isValidTokenCount(additionalTokens) || additionalTokens <= 0 || additionalTokens > MAX_POOL_TOKENS) {
      throw new RangeError("Refill must be a positive token count");
    }
    this.totalAllocated += Math.floor(additionalTokens);
    console.error("[BUDGET_POOL] Refilled", { newTotal: this.totalAllocated, remaining: this.remaining() });
  }

  public getMissionBudgetStatus(missionId: string): { allocated: number; consumed: number; remaining: number } {
    const consumed = this.consumedByMission.get(missionId) || 0;
    const allocated = this.reservedByMission.get(missionId)
      ?? dbHelper.getMissionQueueEntry(missionId)?.budget_allocated_tokens
      ?? DEFAULT_MISSION_BUDGET;
    return { allocated, consumed, remaining: Math.max(0, allocated - consumed) };
  }

  public getReserveTokens(): number {
    return Math.round(this.totalAllocated * MINIMUM_RESERVE_RATIO);
  }

  private missionIds(): string[] {
    return Array.from(new Set([...this.reservedByMission.keys(), ...this.consumedByMission.keys()]));
  }

  public getAllocations(): { missionId: string; allocated: number; consumed: number }[] {
    return this.missionIds().map((missionId) => ({
      missionId,
      allocated: this.reservedByMission.get(missionId) || 0,
      consumed: this.consumedByMission.get(missionId) || 0
    }));
  }

  public toDto(burnRatePerMin: number, ceilActive: boolean): BudgetPoolDto {
    const allocations = this.getAllocations();
    let reservedTokens = 0;
    let actualTokensUsed = 0;
    let committedTokens = 0;
    for (const allocation of allocations) {
      reservedTokens += allocation.allocated;
      actualTokensUsed += allocation.consumed;
      committedTokens += Math.max(allocation.allocated, allocation.consumed);
    }
    return {
      totalTokens: this.totalAllocated,
      consumedTokens: committedTokens,
      actualTokensUsed,
      reservedTokens,
      reserveTokens: this.getReserveTokens(),
      allocations,
      burnRatePerMin: Math.round(burnRatePerMin * 100) / 100,
      ceilActive
    };
  }

  /** Replaces the local state with the state published by the engine. */
  public applyDto(dto: Partial<BudgetPoolDto> | undefined): boolean {
    if (!dto || !isValidTokenCount(dto.totalTokens) || dto.totalTokens! <= 0 || dto.totalTokens! > MAX_POOL_TOKENS) return false;
    this.totalAllocated = Math.floor(dto.totalTokens!);
    this.reservedByMission.clear();
    this.consumedByMission.clear();
    for (const allocation of Array.isArray(dto.allocations) ? dto.allocations : []) {
      if (!allocation || typeof allocation.missionId !== "string") continue;
      if (isValidTokenCount(allocation.allocated) && allocation.allocated > 0) this.reservedByMission.set(allocation.missionId, allocation.allocated);
      if (isValidTokenCount(allocation.consumed) && allocation.consumed > 0) this.consumedByMission.set(allocation.missionId, allocation.consumed);
    }
    return true;
  }

  public isCeilingActive(ceilActiveFlag: boolean): boolean {
    return ceilActiveFlag && this.exhausted();
  }

  public gateMissionSpawn(ceilActiveFlag: boolean): boolean {
    return !this.isCeilingActive(ceilActiveFlag);
  }
}
