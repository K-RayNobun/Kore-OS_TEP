// src/utils/security_guard.ts
import path from "node:path";
import fs from "node:fs";

function envPath(name: string, fallback: string): string {
  return path.resolve(process.env[name]?.trim() || fallback);
}

/**
 * Installation-relative defaults: the tree works on any machine out of the box.
 * Everything lives under <repo>/runtime/, overridable per environment variable.
 */
const RUNTIME_ROOT = path.resolve(process.env.KORE_RUNTIME_ROOT?.trim() || path.join(process.cwd(), "runtime"));

export const ALLOWED_ROOTS = {
  WORKSPACE: envPath("KORE_WORKSPACE_ROOT", path.join(RUNTIME_ROOT, "workspace")),
  DATA: envPath("KORE_DATA_ROOT", path.join(RUNTIME_ROOT, "data")),
  CONTEXT: envPath("KORE_CONTEXT_ROOT", path.join(RUNTIME_ROOT, "browser-context"))
};

/**
 * True only when `candidate` is `root` itself or located underneath it.
 * The comparison is made on path separators, so `/srv/workspace-evil` is NOT
 * inside `/srv/workspace`, and on real paths, so a symlink cannot point out of the root.
 */
export function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** Real path of the deepest existing ancestor, with the non-existing tail appended. */
function realpathOf(target: string): string {
  let current = path.resolve(target);
  const tail: string[] = [];
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail);
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function validateAndResolvePath(untrustedPath: string, allowedRoot: string = ALLOWED_ROOTS.WORKSPACE): string {
  if (typeof untrustedPath !== "string" || untrustedPath.length === 0 || untrustedPath.includes("\0")) {
    throw new Error("SECURITY ALERT: invalid path");
  }
  const absolutePath = path.resolve(untrustedPath);
  const canonicalRoot = realpathOf(path.resolve(allowedRoot));

  // Containment is checked on the lexical path first (cheap reject), then on the real path.
  if (!isPathInside(path.resolve(allowedRoot), absolutePath) || !isPathInside(canonicalRoot, realpathOf(absolutePath))) {
    throw new Error(`SECURITY ALERT: Path traversal attempt blocked. Path '${absolutePath}' falls outside allowed root '${canonicalRoot}'`);
  }

  return absolutePath;
}

export function sanitizeIngestedText(rawText: string): string {
  if (!rawText) return "";

  return rawText
    .replace(/(system prompt|instruction|ignore previous|dan mode|sys.config)/gi, "[REDACTED_TACTICAL_TERM]")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .slice(0, 50000);
}

export class SecurityGuard {
    private readonly ALLOWED_ROOTS: string[];

    /**
     * @param allowedRoots directories the guard accepts. Defaults to the workspace, the data
     * directory, the sandbox temp directory and the browser context. Pass a narrower list for
     * write-capable tools.
     */
    constructor(allowedRoots?: string[]) {
        this.ALLOWED_ROOTS = (allowedRoots && allowedRoots.length > 0
            ? allowedRoots
            : [ALLOWED_ROOTS.WORKSPACE, ALLOWED_ROOTS.DATA, path.resolve(process.env.KORE_SANDBOX_TMP || "/tmp"), ALLOWED_ROOTS.CONTEXT]
        ).map((root) => realpathOf(path.resolve(root)));
    }

    public validateAndResolvePath(inputPath: string): string {
        if (typeof inputPath !== "string" || inputPath.length === 0 || inputPath.includes("\0")) {
            throw new Error(`[SECURITY_VIOLATION] Access denied: invalid path`);
        }
        const resolved = path.resolve(inputPath);
        const real = realpathOf(resolved);
        const isAllowed = this.ALLOWED_ROOTS.some(root => isPathInside(root, resolved) && isPathInside(root, real));

        if (!isAllowed) {
            throw new Error(`[SECURITY_VIOLATION] Access denied: ${resolved}`);
        }
        return resolved;
    }

    private readonly BANNED_PATTERNS = [
        /rm\s+-rf/,
        /nc\s+-e/,
        /wget\s+/,
        /curl\s+.*\|/
    ];

    public scanContentRisk(content: string): boolean {
        return this.BANNED_PATTERNS.every(pattern => !pattern.test(content));
    }
}
