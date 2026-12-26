// ── Harness registry ─────────────────────────────────────────────────────────
// Kore OS is the resident administrator of the VPS: it manages other AI
// harnesses (Claude Code-style agents, workers, bots) around the clock.
// The registry is the source of truth for who is out there, what they can do,
// and whether they are alive. Every agent registers once, then beats.

import { getDb } from "./database_helper.js";
import { randomUUID } from "node:crypto";

export type HarnessStatus = "ACTIVE" | "IDLE" | "BUSY" | "OFFLINE" | "DEAD";

export interface HarnessRecord {
  id: string;
  name: string;
  kind: string;              // e.g. "claude-code", "kore-worker", "bot"
  endpoint: string | null;   // how to reach it (URL, socket path, command)
  capabilities: string[];    // free-form tags matched against skill needs
  skills: string[];          // skill ids granted to this harness
  status: HarnessStatus;
  current_mission_id: string | null;
  last_heartbeat_at: string | null;
  registered_at: string;
  metadata: Record<string, unknown>;
}

const HEARTBEAT_TIMEOUT_MS = 90_000;   // 3 missed beats at the default 30 s
const GRACE_AFTER_DEATH_MS = 3600_000; // a DEAD harness is pruned after 1 h

export function ensureHarnessSchema(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS harnesses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'generic',
      endpoint TEXT,
      capabilities TEXT NOT NULL DEFAULT '[]',
      skills TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      current_mission_id TEXT,
      last_heartbeat_at TEXT,
      registered_at TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}'
    )
  `);
}

function parseList(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function parseObj(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function rowToHarness(row: any): HarnessRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    endpoint: row.endpoint ?? null,
    capabilities: parseList(row.capabilities),
    skills: parseList(row.skills),
    status: row.status as HarnessStatus,
    current_mission_id: row.current_mission_id ?? null,
    last_heartbeat_at: row.last_heartbeat_at ?? null,
    registered_at: row.registered_at,
    metadata: parseObj(row.metadata),
  };
}

/** Registers a harness. Same name replaces the previous record (re-registration). */
export function registerHarness(input: {
  name: string;
  kind?: string;
  endpoint?: string;
  capabilities?: string[];
  metadata?: Record<string, unknown>;
}): HarnessRecord {
  const name = input.name.trim().slice(0, 128);
  if (!name) throw new Error("harness name is required");
  const kind = (input.kind || "generic").trim().slice(0, 64);
  const endpoint = input.endpoint ? input.endpoint.trim().slice(0, 512) : null;
  const capabilities = (input.capabilities || []).map((c) => String(c).slice(0, 64)).slice(0, 32);
  const metadata = input.metadata || {};
  const now = new Date().toISOString();

  const db = getDb();
  const existing = db.prepare("SELECT * FROM harnesses WHERE name = ?").get(name) as any;
  if (existing) {
    db.prepare(`UPDATE harnesses SET kind = ?, endpoint = ?, capabilities = ?, metadata = ?,
                status = 'ACTIVE', last_heartbeat_at = ?, registered_at = ? WHERE id = ?`)
      .run(kind, endpoint, JSON.stringify(capabilities), JSON.stringify(metadata), now, now, existing.id);
    return getHarness(existing.id)!;
  }
  const id = `harness-${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO harnesses (id, name, kind, endpoint, capabilities, skills, status,
                current_mission_id, last_heartbeat_at, registered_at, metadata)
               VALUES (?, ?, ?, ?, ?, '[]', 'ACTIVE', NULL, ?, ?, ?)`)
    .run(id, name, kind, endpoint, JSON.stringify(capabilities), now, now, JSON.stringify(metadata));
  return getHarness(id)!;
}

export function getHarness(id: string): HarnessRecord | undefined {
  const row = getDb().prepare("SELECT * FROM harnesses WHERE id = ?").get(id) as any;
  return row ? rowToHarness(row) : undefined;
}

export function getHarnessByName(name: string): HarnessRecord | undefined {
  const row = getDb().prepare("SELECT * FROM harnesses WHERE name = ?").get(name) as any;
  return row ? rowToHarness(row) : undefined;
}

export function listHarnesses(): HarnessRecord[] {
  const rows = getDb().prepare("SELECT * FROM harnesses ORDER BY registered_at").all() as any[];
  return rows.map(rowToHarness);
}

/** A beat. Also resets OFFLINE/DEAD back to ACTIVE: the agent is back. */
export function heartbeatHarness(id: string, missionId?: string | null): HarnessRecord | undefined {
  const db = getDb();
  const now = new Date().toISOString();
  const info = db.prepare(`UPDATE harnesses SET last_heartbeat_at = ?, status = 'ACTIVE',
                           current_mission_id = COALESCE(?, current_mission_id) WHERE id = ?`)
    .run(now, missionId ?? null, id);
  if (info.changes === 0) return undefined;
  return getHarness(id);
}

export function setHarnessStatus(id: string, status: HarnessStatus, missionId?: string | null): HarnessRecord | undefined {
  const db = getDb();
  const info = db.prepare("UPDATE harnesses SET status = ?, current_mission_id = ? WHERE id = ?")
    .run(status, missionId ?? null, id);
  if (info.changes === 0) return undefined;
  return getHarness(id);
}

export function unregisterHarness(id: string): boolean {
  return getDb().prepare("DELETE FROM harnesses WHERE id = ?").run(id).changes > 0;
}

/** Grants or revokes a skill on a harness. Returns the updated record. */
export function setHarnessSkill(id: string, skillId: string, granted: boolean): HarnessRecord | undefined {
  const h = getHarness(id);
  if (!h) return undefined;
  const set = new Set(h.skills);
  if (granted) set.add(skillId); else set.delete(skillId);
  getDb().prepare("UPDATE harnesses SET skills = ? WHERE id = ?").run(JSON.stringify([...set]), id);
  return getHarness(id);
}

/**
 * Marks silent harnesses OFFLINE then DEAD, and prunes long-dead ones.
 * Returns the ids that changed state, so the supervisor can react (reassign
 * work, notify the operator).
 */
export function sweepHarnesses(): { offline: string[]; dead: string[]; pruned: string[] } {
  const db = getDb();
  const now = Date.now();
  const offline: string[] = [];
  const dead: string[] = [];
  const pruned: string[] = [];
  for (const row of db.prepare("SELECT * FROM harnesses").all() as any[]) {
    const last = row.last_heartbeat_at ? Date.parse(row.last_heartbeat_at) : Date.parse(row.registered_at);
    if (!Number.isFinite(last)) continue;
    const silentMs = now - last;
    if (silentMs > GRACE_AFTER_DEATH_MS && row.status === "DEAD") {
      db.prepare("DELETE FROM harnesses WHERE id = ?").run(row.id);
      pruned.push(row.id);
    } else if (silentMs > HEARTBEAT_TIMEOUT_MS * 2 && row.status !== "DEAD" && row.status !== "OFFLINE") {
      db.prepare("UPDATE harnesses SET status = 'DEAD' WHERE id = ?").run(row.id);
      dead.push(row.id);
    } else if (silentMs > HEARTBEAT_TIMEOUT_MS && row.status !== "DEAD" && row.status !== "OFFLINE") {
      db.prepare("UPDATE harnesses SET status = 'OFFLINE' WHERE id = ?").run(row.id);
      offline.push(row.id);
    }
  }
  return { offline, dead, pruned };
}

/** Best harness for a mission, by required capabilities then by load. */
export function pickHarness(requiredCapabilities: string[]): HarnessRecord | undefined {
  const candidates = listHarnesses().filter((h) => h.status === "ACTIVE" && !h.current_mission_id);
  const need = new Set(requiredCapabilities.map((c) => c.toLowerCase()));
  const scored = candidates
    .map((h) => {
      const have = new Set(h.capabilities.map((c) => c.toLowerCase()));
      let score = 0;
      for (const c of need) if (have.has(c)) score += 10;
      // Skill breadth is a mild tie-breaker: more skills, more versatile.
      score += Math.min(h.skills.length, 5);
      return { h, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.h;
}
