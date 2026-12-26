import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ALLOWED_ROOTS } from './security_guard.js';

export interface CommitStats {
    hash: string;
    linesAdded: number;
    linesDeleted: number;
}

const GIT_TIMEOUT_MS = 30_000;
const SHA_RE = /^[0-9a-f]{7,40}$/;

/**
 * Runs git in the workspace. Arguments are passed as an array (no shell), so commit
 * messages and branch names can never be interpreted as commands.
 */
export class GitAutomationHelper {
    private workDir: string;
    private baseBranch: string | null = null;

    constructor(workDir?: string) {
        this.workDir = path.resolve(workDir || process.env.KORE_WORKSPACE_ROOT || ALLOWED_ROOTS.WORKSPACE);
        this.ensureRepository();
    }

    private executeGit(args: string[]): string {
        try {
            return execFileSync('git', args, {
                cwd: this.workDir,
                encoding: 'utf8',
                timeout: GIT_TIMEOUT_MS,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
            }).trim();
        } catch (error: any) {
            console.error(`[GIT_ERROR] Failed executing: git ${args.join(' ')}. Reason: ${error.message}`);
            throw error;
        }
    }

    /** Creates the repository once, when the workspace has none yet. */
    private ensureRepository(): void {
        try {
            if (!fs.existsSync(path.join(this.workDir, '.git'))) {
                fs.mkdirSync(this.workDir, { recursive: true });
                this.executeGit(['init', '-b', 'main']);
            }
        } catch (error: any) {
            console.error(`[GIT_ERROR] Unable to initialise the workspace repository: ${error.message}`);
        }
    }

    private assertSha(sha: string): string {
        if (!SHA_RE.test(sha)) {
            throw new Error(`Invalid commit hash: ${JSON.stringify(sha)}`);
        }
        return sha;
    }

    private speculativeBranch(taskId: number): string {
        if (!Number.isInteger(taskId) || taskId < 0) {
            throw new Error('Invalid task id');
        }
        return `speculative-exploratory-${taskId}`;
    }

    public getCurrentBranch(): string {
        return this.executeGit(['branch', '--show-current']);
    }

    public commitWorkspace(message: string): string {
        this.executeGit(['add', '-A']);
        this.executeGit(['commit', '--allow-empty', '-m', message]);
        return this.executeGit(['rev-parse', 'HEAD']);
    }

    public commitState(taskId: number, message: string): string | null {
        try {
            this.executeGit(['add', '-A']);
            this.executeGit(['commit', '--allow-empty', '-m', `Sync State | Decision: ${Number(taskId)} | ${message}`]);
            return this.executeGit(['rev-parse', 'HEAD']);
        } catch (error) {
            console.error('[GIT_ERROR] Failed to commit state:', error);
            return null;
        }
    }

    public rollbackTo(sha: string): void {
        this.executeGit(['reset', '--hard', this.assertSha(sha)]);
    }

    public createAndSwitchToSpeculativeBranch(taskId: number): void {
        const branchName = this.speculativeBranch(taskId);
        this.baseBranch = this.getCurrentBranch();
        this.executeGit(['checkout', '-b', branchName]);
        console.log(`[GIT_LOOP] Successfully diverged onto branch: ${branchName}`);
    }

    private returnToBaseBranch(): void {
        const target = this.baseBranch || 'main';
        const branches = this.executeGit(['branch', '--format=%(refname:short)']).split('\n');
        if (branches.includes(target)) {
            this.executeGit(['checkout', target]);
        }
        this.baseBranch = null;
    }

    public reconcileRejection(taskId: number, fallbackCommitHash: string): void {
        const targetBranch = this.speculativeBranch(taskId);
        this.assertSha(fallbackCommitHash);
        if (this.getCurrentBranch() === targetBranch) {
            this.returnToBaseBranch();
        }
        this.executeGit(['reset', '--hard', fallbackCommitHash]);
        this.executeGit(['branch', '-D', targetBranch]);
        console.log(`[GIT_LOOP] Rejection complete. Purged speculative branch ${targetBranch}. Hard reset executed.`);
    }

    public reconcileApproval(taskId: number): void {
        const targetBranch = this.speculativeBranch(taskId);
        this.returnToBaseBranch();
        this.executeGit(['merge', targetBranch, '--no-ff', '-m', `chore(orchestrator): merge approved speculative branch for task ${taskId}`]);
        this.executeGit(['branch', '-D', targetBranch]);
        console.log(`[GIT_LOOP] Approval complete. Merged speculative progress into the base branch.`);
    }

    public getLatestCommitStats(): CommitStats {
        try {
            const hash = this.executeGit(['rev-parse', 'HEAD']);
            const numstat = this.executeGit(['show', '--numstat', '--oneline', 'HEAD']);

            let linesAdded = 0;
            let linesDeleted = 0;

            const lines = numstat.split('\n').slice(1);
            for (const line of lines) {
                const parts = line.split(/\s+/);
                if (parts.length >= 2) {
                    const added = parseInt(parts[0] || '0', 10);
                    const deleted = parseInt(parts[1] || '0', 10);
                    if (!isNaN(added)) linesAdded += added;
                    if (!isNaN(deleted)) linesDeleted += deleted;
                }
            }

            return { hash, linesAdded, linesDeleted };
        } catch (error) {
            return { hash: 'UNKNOWN', linesAdded: 0, linesDeleted: 0 };
        }
    }
}
