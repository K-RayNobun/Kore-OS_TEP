import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import Database from "better-sqlite3";
import * as dbHelper from "./database_helper.js";
import { ALLOWED_ROOTS, isPathInside } from "./security_guard.js";

export interface SkeletonResult {
  imports: string[];
  classes: Array<{ name: string; methods: string[] }>;
  interfaces: Array<{ name: string; properties: string[] }>;
  functions: Array<{ name: string; params: string; return: string }>;
  cache_hit?: boolean;
}

export interface GrepLogsResult {
  matches: string[];
  total_files: number;
}

export interface ReadDbResult {
  results: any[];
}

export interface AppendResult {
  taskId: number;
  appended: boolean;
}

export interface SysInspectParams {
  mode: "skeleton" | "paged" | "grep_logs" | "read_db" | "append";
  targetPath?: string;
  pattern?: string;
  query?: string;
  params?: any[];
  taskId?: number;
  breadcrumb?: string;
  missionId?: string;
  pageSize?: number;
  pageToken?: string;
}

const skeletonCache = new Map<string, { timestamp: number; result: SkeletonResult }>();
const CACHE_TTL_MS = 120000; // 2 minutes
// One entry used to be kept per folder and per page for ever.
const CACHE_MAX_ENTRIES = 64;
const MAX_FILES_PER_SKELETON = 50;
const MAX_PAGE_SIZE = 50;
const MAX_FILE_BYTES = 512 * 1024;
const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".cache"]);

function cacheSkeleton(key: string, result: SkeletonResult): void {
  const now = Date.now();
  for (const [k, v] of skeletonCache) {
    if (now - v.timestamp >= CACHE_TTL_MS) skeletonCache.delete(k);
  }
  while (skeletonCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = skeletonCache.keys().next().value;
    if (oldest === undefined) break;
    skeletonCache.delete(oldest);
  }
  skeletonCache.set(key, { timestamp: now, result });
}

/**
 * The folder comes from the model: only the workspace, or a folder inside it, may be read.
 * The comparison is made on real paths, so a symlink cannot lead somewhere else.
 */
function resolveTarget(targetPath: string): string {
  const root = existsSync(ALLOWED_ROOTS.WORKSPACE) ? realpathSync(ALLOWED_ROOTS.WORKSPACE) : ALLOWED_ROOTS.WORKSPACE;
  let target: string;
  try {
    target = realpathSync(path.resolve(targetPath));
  } catch {
    throw new Error(`Skeleton extraction failed: ${targetPath} cannot be read`);
  }
  if (!isPathInside(root, target)) {
    throw new Error("Skeleton extraction failed: only the workspace or a folder inside it can be inspected");
  }
  return target;
}

function listSourceFiles(target: string): string[] {
  // Dependencies and build output would dominate both the walk and the result.
  return readdirSync(target, { recursive: true })
    .filter((e): e is string => typeof e === "string" && e.endsWith(".ts")
      && !e.split(/[\\/]/).some((segment) => SKIPPED_DIRS.has(segment)));
}

function parseSourceFile(fullPath: string, result: SkeletonResult): void {
  let content: string;
  try {
    if (statSync(fullPath).size > MAX_FILE_BYTES) return;
    content = readFileSync(fullPath, "utf8");
  } catch {
    return; // unreadable file: skipped
  }
  const sourceFile = ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true);
  sourceFile.forEachChild((node) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      result.imports.push(node.moduleSpecifier.text);
    }
    if (ts.isClassDeclaration(node) && node.name) {
      const methods = node.members
        .filter(m => ts.isMethodDeclaration(m) && m.name)
        .map(m => `${(m.name as ts.Identifier).text}()`);
      result.classes.push({ name: node.name.text, methods });
    }
    if (ts.isInterfaceDeclaration(node)) {
      const properties = node.members
        .filter(m => ts.isPropertySignature(m) && m.name)
        .map(m => `${(m.name as ts.Identifier).text}: any`);
      result.interfaces.push({ name: node.name?.text || "Anonymous", properties });
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const params = node.parameters.map(p => (p.name as ts.Identifier).getText()).join(",");
      result.functions.push({
        name: node.name.text,
        params,
        return: node.type?.getText() || "void"
      });
    }
  });
}

function emptySkeleton(): SkeletonResult {
  return { imports: [], classes: [], interfaces: [], functions: [], cache_hit: false };
}

export class SysInspect {
  private cacheHits = 0;
  private cacheMisses = 0;

  public getCacheStats(): { hits: number; misses: number; entries: number } {
    return {
      hits: this.cacheHits,
      misses: this.cacheMisses,
      entries: skeletonCache.size
    };
  }

  async inspect(params: SysInspectParams): Promise<SkeletonResult | GrepLogsResult | ReadDbResult | AppendResult> {
    switch (params.mode) {
      case "skeleton": {
        const maxFiles = Math.min(Math.max(Number(params.pageSize) || 10, 1), MAX_FILES_PER_SKELETON);
        return this.extractSkeleton(params.targetPath || path.join(ALLOWED_ROOTS.WORKSPACE, "src"), maxFiles);
      }
      case "paged": {
        const pageSize = Math.min(Math.max(Number(params.pageSize) || 5, 1), MAX_PAGE_SIZE);
        return this.extractPagedSkeleton(params.targetPath || path.join(ALLOWED_ROOTS.WORKSPACE, "src"), pageSize, params.pageToken);
      }
      case "grep_logs":
        return this.grepLogs(params.pattern || "", params.missionId);
      case "read_db":
        return this.readDb(params.query || "SELECT * FROM decisions LIMIT 10", params.params);
      case "append":
        if (!params.taskId || !params.breadcrumb) {
          throw new Error("taskId and breadcrumb required for append mode");
        }
        return this.appendBreadcrumb(params.taskId, params.breadcrumb);
      default:
        throw new Error(`Unknown mode: ${(params as any).mode}`);
    }
  }

  private cached(key: string): SkeletonResult | null {
    const hit = skeletonCache.get(key);
    if (hit && Date.now() - hit.timestamp < CACHE_TTL_MS) {
      this.cacheHits++;
      return { ...hit.result, cache_hit: true };
    }
    this.cacheMisses++;
    return null;
  }

  private async extractSkeleton(targetPath: string, maxFiles: number = 10): Promise<SkeletonResult> {
    const target = resolveTarget(targetPath);
    const cacheKey = `${target}:${maxFiles}`;
    const cached = this.cached(cacheKey);
    if (cached) return cached;

    const result = emptySkeleton();
    for (const file of listSourceFiles(target).slice(0, maxFiles)) {
      parseSourceFile(path.join(target, file), result);
    }
    cacheSkeleton(cacheKey, result);
    return this.enforceTokenCap(result);
  }

  private async extractPagedSkeleton(targetPath: string, pageSize: number, pageToken?: string): Promise<SkeletonResult> {
    const target = resolveTarget(targetPath);
    // A page token is an offset written by the previous call; anything else restarts from the top.
    const startIdx = pageToken && /^\d{1,9}$/.test(pageToken) ? Number(pageToken) : 0;
    const cacheKey = `${target}:paged:${pageSize}:${startIdx}`;
    const cached = this.cached(cacheKey);
    if (cached) return cached;

    const result = emptySkeleton();
    const files = listSourceFiles(target);
    for (const file of files.slice(startIdx, startIdx + pageSize)) {
      parseSourceFile(path.join(target, file), result);
    }
    const capped = this.enforceTokenCap(result);
    const nextIndex = startIdx + pageSize;
    const nextToken = nextIndex < files.length ? String(nextIndex) : undefined;
    (capped as any).page_token = nextToken;
    (capped as any).truncated = nextToken !== undefined;
    cacheSkeleton(cacheKey, capped);
    return capped;
  }

  private enforceTokenCap(result: SkeletonResult): SkeletonResult {
    const json = JSON.stringify(result);
    const tokens = Math.ceil(json.length / 4);
    if (tokens <= 1000) return result;

    const trimmed: SkeletonResult = {
      imports: result.imports.slice(0, 5),
      classes: result.classes.slice(0, 3),
      interfaces: result.interfaces.slice(0, 3),
      functions: result.functions.slice(0, 3)
    };
    if (result.cache_hit !== undefined) {
      (trimmed as any).cache_hit = result.cache_hit;
    }
    (trimmed as any).truncated = true;
    return trimmed;
  }

  private async grepLogs(pattern: string, missionId?: string): Promise<GrepLogsResult> {
    const matches: string[] = [];
    try {
      let decisions;
      if (missionId) {
        decisions = dbHelper.getDecisionsByMission(missionId);
      } else {
        decisions = dbHelper.getRecentDecisions(500).reverse();
      }
      for (const d of decisions) {
        if (pattern && d.thought.toLowerCase().includes(pattern.toLowerCase())) {
          matches.push(`${d.id}: ${d.thought.substring(0, 100)}`);
        }
      }
      return { matches, total_files: matches.length };
    } catch {
      return { matches, total_files: 0 };
    }
  }

  /**
   * Read-only SQL for the agent. The statement must be a single SELECT (or WITH … SELECT),
   * runs on a read-only connection that is always closed, and is capped in rows.
   */
  private async readDb(query: string, params?: any[]): Promise<ReadDbResult & { error?: string }> {
    let db: Database.Database | null = null;
    try {
      const statement = String(query ?? "").trim().replace(/;+\s*$/, "");
      if (!/^(select|with)\b/i.test(statement) || /;/.test(statement)) {
        return { results: [], error: "Only a single SELECT statement is allowed." };
      }
      if (/\b(attach|detach|pragma|insert|update|delete|drop|alter|create|vacuum|reindex|load_extension)\b/i.test(statement.slice(6))) {
        return { results: [], error: "Statement contains a forbidden keyword." };
      }
      const dbPath = process.env.KORE_DB_PATH || path.join(process.cwd(), "data", "tasks.db");
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
      const stmt = db.prepare(`${statement} LIMIT 500`);
      if (params && !Array.isArray(params)) {
        return { results: [], error: "params must be an array." };
      }
      const results = stmt.all(...(params || []));
      return { results };
    } catch (error: any) {
      return { results: [], error: `read_db failed: ${error.message}` };
    } finally {
      try { db?.close(); } catch {}
    }
  }

  private async appendBreadcrumb(taskId: number, breadcrumb: string): Promise<AppendResult> {
    const state = await (await import("./task_state_manager.js")).loadTaskState(taskId);
    if (!state) {
      throw new Error(`Task ${taskId} not found`);
    }
    const step = {
      step: state.steps.length + 1,
      decision: { thought: `[BREADCRUMB] ${breadcrumb}`, action: null, parameters: {} },
      observation: undefined,
      timestamp: new Date().toISOString()
    };
    await (await import("./task_state_manager.js")).appendStep(state, step);
    return { taskId, appended: true };
  }
}

export async function sysInspect(params: SysInspectParams): Promise<SkeletonResult | GrepLogsResult | ReadDbResult | AppendResult> {
  const inspect = new SysInspect();
  return inspect.inspect(params);
}
