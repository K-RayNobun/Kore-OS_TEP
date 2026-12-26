// ── Fleet supervisor (24/7 administrator) ───────────────────────────────────
// The resident loop that keeps the agent fleet managed around the clock:
// sweeps heartbeats (offline/dead/pruned), refreshes the skill library,
// broadcasts the fleet state to the operator PWA through the gateway, and
// records feedback about managed agents (good/bad outcomes, learned skills).

import type { IpcPipe, Broadcaster } from "./ipc_pipe.js";
import {
  ensureHarnessSchema, listHarnesses, sweepHarnesses, getHarness, setHarnessSkill,
  type HarnessRecord,
} from "./harness_registry.js";
import { ensureSkillSchema, refreshSkillLibrary, listSkills, createSkill } from "./skill_library.js";

export interface FeedbackEntry {
  harness_id: string;
  at: string;
  rating: "good" | "bad";
  comment?: string | undefined;
}

const SWEEP_INTERVAL_MS = 30_000;
const SKILL_REFRESH_MS = 10 * 60_000; // skill folders rarely change
const MAX_FEEDBACK_HISTORY = 500;

export class FleetSupervisor {
  private timer: NodeJS.Timeout | null = null;
  private skillTimer: NodeJS.Timeout | null = null;
  private readonly feedback: FeedbackEntry[] = [];
  private readonly ipc: IpcPipe;
  private readonly sender: Broadcaster;

  constructor(ipc: IpcPipe, sender: Broadcaster) {
    this.ipc = ipc;
    this.sender = sender;
  }

  start(): void {
    ensureHarnessSchema();
    ensureSkillSchema();
    refreshSkillLibrary();
    this.broadcastFleet();
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.skillTimer = setInterval(() => {
      try {
        refreshSkillLibrary();
      } catch (error) {
        console.error("[SUPERVISOR] skill refresh failed:", (error as Error).message);
      }
    }, SKILL_REFRESH_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.skillTimer) clearInterval(this.skillTimer);
    this.timer = null;
    this.skillTimer = null;
  }

  /** One supervision pass: detect silent agents, notify, re-broadcast. */
  private async sweep(): Promise<void> {
    try {
      const { offline, dead, pruned } = sweepHarnesses();
      for (const id of offline) this.emitEvent("offline", id, "heartbeat missed");
      for (const id of dead) this.emitEvent("dead", id, "no heartbeat for a long time");
      for (const id of pruned) this.emitEvent("pruned", id, "removed after 1 h dead");
      if (offline.length || dead.length || pruned.length) this.broadcastFleet();
    } catch (error) {
      console.error("[SUPERVISOR] sweep failed:", (error as Error).message);
    }
  }

  private emitEvent(event: string, harnessId: string, detail?: string): void {
    const h = getHarness(harnessId);
    this.sender({
      type: "harness_event",
      payload: {
        event,
        harness_id: harnessId,
        harness_name: h?.name,
        detail,
      },
    } as any);
  }

  /** Full fleet + skills snapshot, broadcast to every connected operator. */
  broadcastFleet(): void {
    const harnesses = listHarnesses();
    const skills = listSkills().map(({ id, name, description, capabilities }) => ({ id, name, description, capabilities }));
    this.sender({
      type: "fleet_update",
      payload: {
        harnesses: harnesses.map((h: HarnessRecord) => ({
          id: h.id,
          name: h.name,
          kind: h.kind,
          status: h.status,
          capabilities: h.capabilities,
          skills: h.skills,
          current_mission_id: h.current_mission_id,
          last_heartbeat_at: h.last_heartbeat_at,
        })),
        skills,
      },
    } as any);
  }

  /** Operator or agent feedback about a managed harness. */
  recordFeedback(payload: { harness_id: string; mission_id?: string | undefined; rating: "good" | "bad"; comment?: string | undefined; learned_skill?: string | undefined }): { ok: boolean; error?: string } {
    const h = getHarness(payload.harness_id);
    if (!h) return { ok: false, error: "harness not found" };
    this.feedback.unshift({ harness_id: payload.harness_id, at: new Date().toISOString(), rating: payload.rating, comment: payload.comment });
    if (this.feedback.length > MAX_FEEDBACK_HISTORY) this.feedback.length = MAX_FEEDBACK_HISTORY;

    // A lesson learned during the mission becomes a skill for the whole fleet.
    if (payload.learned_skill && payload.learned_skill.trim()) {
      try {
        const skill = createSkill({
          name: `${h.name} — retour ${new Date().toISOString().slice(0, 10)}`,
          description: (payload.comment || "Compétence apprise pendant une mission.").slice(0, 512),
          capabilities: h.capabilities.slice(0, 8),
          body: payload.learned_skill,
        });
        setHarnessSkill(h.id, skill.id, true);
        this.broadcastFleet();
      } catch (error) {
        console.error("[SUPERVISOR] learned skill could not be saved:", (error as Error).message);
      }
    }
    return { ok: true };
  }

  listFeedback(): FeedbackEntry[] {
    return [...this.feedback];
  }
}
