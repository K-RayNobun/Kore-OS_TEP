import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function defaultRoots(): string[] {
  const reportsRoot = process.env.KORE_REPORTS_PATH
    ? path.resolve(process.env.KORE_REPORTS_PATH)
    : path.join(process.cwd(), 'reports', 'missions');
  const tmpRoot = process.env.KORE_SANDBOX_TMP || os.tmpdir();
  return [path.join(reportsRoot, 'scraped'), path.join(tmpRoot, 'kore-downloads')];
}

/**
 * Deletes expired scratch files produced by missions (scraped pages, downloads).
 * Browser profiles are never touched: they hold the operator's signed-in sessions.
 * Symbolic links are removed, never followed, so a link cannot make the purge delete
 * anything outside its roots.
 */
export class EphemeralContentPurgeEngine {
  private readonly purgeRoots: string[];

  constructor(purgeRoots?: string[]) {
    this.purgeRoots = (purgeRoots ?? defaultRoots()).map((root) => path.resolve(root));
  }

  /** Removes entries older than maxAgeMs and returns how many were deleted. */
  public executeMissionPurge(missionId?: string, maxAgeMs: number = DEFAULT_MAX_AGE_MS): number {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) return 0;
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const root of this.purgeRoots) {
      try {
        removed += this.purgeDirectory(root, cutoff);
      } catch (error: any) {
        console.error(`[PURGE_ENGINE_ERROR] Failed cleaning root ${root}: ${error.message}`);
      }
    }
    if (removed > 0) {
      console.log(`[PURGE_ENGINE] Removed ${removed} expired scratch entries${missionId ? ` after mission ${missionId}` : ''}`);
    }
    return removed;
  }

  /** Depth-first removal of expired entries; the root itself is kept. */
  private purgeDirectory(directoryPath: string, cutoff: number): number {
    let removed = 0;
    let entries: fs.Dirent[];
    try {
      if (!fs.existsSync(directoryPath)) return 0;
      entries = fs.readdirSync(directoryPath, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      const currentPath = path.join(directoryPath, entry.name);
      try {
        if (entry.isSymbolicLink()) {
          fs.unlinkSync(currentPath);
          removed++;
          continue;
        }
        if (entry.isDirectory()) {
          removed += this.purgeDirectory(currentPath, cutoff);
          try {
            // rmdirSync only succeeds on an empty directory: live scratch is kept.
            fs.rmdirSync(currentPath);
          } catch {
            // not empty yet
          }
          continue;
        }
        const stat = fs.lstatSync(currentPath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(currentPath);
          removed++;
        }
      } catch {
        // a single unreadable entry must not stop the purge
      }
    }
    return removed;
  }
}
