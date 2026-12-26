// ── Skill library ────────────────────────────────────────────────────────────
// Skills are the knowledge the administrator hands to the agents it manages.
// A skill is a folder under ALLOWED_ROOTS.DATA/skills with a SKILL.md whose
// front-matter (json) declares name, description and required capabilities.
// The library indexes them in SQLite and the supervisor grants them to
// harnesses; the delegation tool injects the skill bodies into the task brief.

import { getDb } from "./database_helper.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { ALLOWED_ROOTS, isPathInside } from "./security_guard.js";

export interface SkillRecord {
  id: string;             // folder name, stable
  name: string;
  description: string;
  capabilities: string[]; // what a harness needs to use this skill
  body_path: string;      // absolute path of SKILL.md
  updated_at: string;
}

export const SKILLS_DIR = path.join(ALLOWED_ROOTS.DATA, "skills");

export function ensureSkillSchema(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      capabilities TEXT NOT NULL DEFAULT '[]',
      body_path TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

function parseFrontMatter(raw: string): Record<string, unknown> | null {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m || !m[1]) return null;
  try {
    const v = JSON.parse(m[1]);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** (Re)indexes every skill folder into the table. Safe to call repeatedly. */
export function refreshSkillLibrary(): { indexed: number; removed: number } {
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
  const db = getDb();
  const seen = new Set<string>();
  let indexed = 0;
  for (const entry of fs.readdirSync(SKILLS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(SKILLS_DIR, entry.name);
    if (!isPathInside(SKILLS_DIR, dir)) continue; // symlink escape: skipped
    const body = path.join(dir, "SKILL.md");
    if (!fs.existsSync(body)) continue;
    const raw = fs.readFileSync(body, "utf8");
    const fm = parseFrontMatter(raw);
    const id = entry.name.slice(0, 64);
    const name = typeof fm?.name === "string" ? fm.name.slice(0, 128) : id;
    const description = typeof fm?.description === "string" ? fm.description.slice(0, 512) : "";
    const capabilities = Array.isArray(fm?.capabilities)
      ? (fm as any).capabilities.filter((c: unknown) => typeof c === "string").map((c: string) => c.slice(0, 64)).slice(0, 16)
      : [];
    const updated = new Date().toISOString();
    db.prepare(`INSERT INTO skills (id, name, description, capabilities, body_path, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
                  capabilities = excluded.capabilities, body_path = excluded.body_path, updated_at = excluded.updated_at`)
      .run(id, name, description, JSON.stringify(capabilities), body, updated);
    seen.add(id);
    indexed++;
  }
  // Drop rows whose folder disappeared.
  let removed = 0;
  for (const row of db.prepare("SELECT id FROM skills").all() as any[]) {
    if (!seen.has(row.id)) {
      db.prepare("DELETE FROM skills WHERE id = ?").run(row.id);
      removed++;
    }
  }
  return { indexed, removed };
}

export function listSkills(): SkillRecord[] {
  const rows = getDb().prepare("SELECT * FROM skills ORDER BY name").all() as any[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    capabilities: JSON.parse(r.capabilities || "[]"),
    body_path: r.body_path,
    updated_at: r.updated_at,
  }));
}

export function getSkill(id: string): SkillRecord | undefined {
  const r = getDb().prepare("SELECT * FROM skills WHERE id = ?").get(id) as any;
  if (!r) return undefined;
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    capabilities: JSON.parse(r.capabilities || "[]"),
    body_path: r.body_path,
    updated_at: r.updated_at,
  };
}

/** Full body of a skill (without the front-matter), capped for prompt safety. */
export function readSkillBody(id: string, maxChars = 8000): string | null {
  const skill = getSkill(id);
  if (!skill) return null;
  try {
    let raw = fs.readFileSync(skill.body_path, "utf8");
    raw = raw.replace(/^---\r?\n[\s\S]*?\r?\n---/, "").trim();
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n… (tronqué)` : raw;
  } catch {
    return null;
  }
}

/**
 * Creates a skill from the administrator or an agent (skill learned on the
 * job). The id is sanitized; existing ids are refused rather than overwritten.
 */
export function createSkill(input: {
  id?: string;
  name: string;
  description?: string;
  capabilities?: string[];
  body: string;
}): SkillRecord {
  const id = (input.id || input.name).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!id) throw new Error("skill id is required");
  if (!input.name.trim()) throw new Error("skill name is required");
  const dir = path.join(SKILLS_DIR, id);
  if (!isPathInside(SKILLS_DIR, dir)) throw new Error("invalid skill id");
  if (fs.existsSync(dir)) throw new Error(`skill '${id}' already exists`);
  const fm = {
    name: input.name.trim().slice(0, 128),
    description: (input.description || "").slice(0, 512),
    capabilities: (input.capabilities || []).slice(0, 16),
  };
  const body = `---\n${JSON.stringify(fm, null, 2)}\n---\n\n${input.body.trim()}\n`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), body, "utf8");
  refreshSkillLibrary();
  return getSkill(id)!;
}
