// Unit tests of the engine's pure logic. Run with: npm test
import { test, before, mock } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kore-unit-"));
process.env.KORE_DB_PATH = path.join(tmp, "tasks.db");
process.env.KORE_REPORTS_PATH = path.join(tmp, "reports");
// The workspace root is read when the modules load: it must be set before the imports.
process.env.KORE_WORKSPACE_ROOT = path.join(tmp, "workspace");

const { PromptReformulator } = await import("../src/utils/prompt_reformulator.js");
const { BudgetPool } = await import("../src/utils/budget_pool.js");
const { isPublicIp, validateRemoteUrl } = await import("../src/utils/network_guard.js");
const { sanitizeReportId } = await import("../src/tools/playbook_compiler.js");
const { SchedulerDaemon } = await import("../src/utils/scheduler.js");
const { PriorityQueue } = await import("../src/utils/priority_queue.js");
const db = await import("../src/utils/database_helper.js");
const { isWellFormedFrame } = await import("../src/utils/ipc_pipe.js");
const { EphemeralContentPurgeEngine } = await import("../src/utils/purge_cleaner_engine.js");
const { sysInspect } = await import("../src/utils/sys_inspect.js");

before(() => db.ensureSchema());

test("reformulator: a code request without patch content is a validation error, not an empty patch", () => {
  const result = new PromptReformulator().reformulate("implement a middleware in src/app.ts", "m1");
  assert.equal(result.status, "VALIDATION_ERROR");
  assert.equal(result.tool_chain.length, 0);
  assert.equal(result.mission_id, "m1");
});

test("reformulator: the asset profile matches the tool enum and the mission id is propagated", () => {
  const result = new PromptReformulator().reformulate("optimize this video /home/elo/workspace/clip.mp4 for linkedin", "m2");
  assert.equal(result.status, "REFORMAT_READY");
  assert.equal(result.tool_chain[0]!.tool, "OPTIMIZE_MARKETING_ASSETS");
  assert.equal((result.tool_chain[0]!.parameters as any).platform, "linkedin_document");
  const social = new PromptReformulator().reformulate("write a post campaign Summer Sale for facebook", "m3");
  const report = social.tool_chain.find((t) => t.tool === "WRITE_TECHNICAL_REPORT")!;
  assert.equal((report.parameters as any).missionId, "m3");
  assert.match((report.parameters as any).entry, /Summer Sale/);
});

test("reformulator: an unknown request is routed to the agent with a valid JSON entry", () => {
  const result = new PromptReformulator().reformulate('do "this" \\ and that\nline', "m4");
  const entry = (result.tool_chain[0]!.parameters as any).entry as string;
  assert.doesNotThrow(() => JSON.parse(entry));
});

test("budget pool: reservation, consumption and release", () => {
  const pool = new BudgetPool();
  pool.initialize(1000);
  assert.equal(pool.allocate("a", 500), true);
  // 10% reserve: at most 900 may be committed by all missions together.
  assert.equal(pool.allocate("b", 400), true);
  assert.equal(pool.allocate("c", 1), false, "the pool-wide reserve applies");
  assert.equal(pool.remaining(), 100);
  pool.consume("a", 120);
  assert.deepEqual(pool.getMissionBudgetStatus("a"), { allocated: 500, consumed: 120, remaining: 380 });
  pool.release("b");
  assert.equal(pool.remaining(), 500);
  pool.release("a");
  assert.equal(pool.remaining(), 1000, "releasing frees the whole reservation");
});

test("budget pool: invalid inputs are refused and the gateway mirror is exact", () => {
  const pool = new BudgetPool();
  pool.initialize(1000);
  assert.equal(pool.allocate("x", -5), false);
  assert.equal(pool.allocate("x", Number.NaN), false);
  assert.throws(() => pool.refill(-1));
  assert.throws(() => pool.refill(Number.POSITIVE_INFINITY));
  pool.allocate("x", 300);
  pool.consume("x", 100);
  const mirror = new BudgetPool();
  assert.equal(mirror.applyDto(pool.toDto(0, false)), true);
  assert.equal(mirror.remaining(), pool.remaining());
  assert.equal(mirror.applyDto({ totalTokens: -1 }), false);
  assert.equal(mirror.applyDto(undefined), false);
});

test("network guard: private, loopback, link-local and mapped addresses are not public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPublicIp(ip), true, ip);
});

test("network guard: URLs with credentials, other schemes or local hosts are rejected", async () => {
  await assert.rejects(validateRemoteUrl("http://user:pass@example.com/"));
  await assert.rejects(validateRemoteUrl("file:///etc/passwd"));
  await assert.rejects(validateRemoteUrl("http://localhost:3000/api"));
  await assert.rejects(validateRemoteUrl("http://127.0.0.1/"));
  await assert.rejects(validateRemoteUrl("http://[::1]/"));
  await assert.rejects(validateRemoteUrl("gopher://example.com"));
});

test("ipc: structurally invalid frames are detected before reaching the engine", () => {
  assert.equal(isWellFormedFrame({ type: "prompt_submit", payload: {} }), true);
  assert.equal(isWellFormedFrame({ type: "" }), false);
  assert.equal(isWellFormedFrame({ type: "x".repeat(200) }), false);
  assert.equal(isWellFormedFrame({ type: "t", payload: "not-an-object" }), false);
  assert.equal(isWellFormedFrame({ type: "t", session_id: 5 }), false);
  assert.equal(isWellFormedFrame([1, 2]), false);
  assert.equal(isWellFormedFrame(null), false);
});

test("queue: dequeue never overwrites a terminal status and only fails a stuck entry", () => {
  const queue = new PriorityQueue(new BudgetPool(), { sendTo: () => {} });
  db.createMissionQueueEntry({ missionId: "unit-done", priority: 0, budgetAllocatedTokens: 10 });
  db.updateMissionQueueStatus("unit-done", "COMPLETED", { completedAt: new Date().toISOString() });
  queue.dequeue("unit-done");
  assert.equal(db.getMissionQueueEntry("unit-done").status, "COMPLETED");

  db.createMissionQueueEntry({ missionId: "unit-stuck", priority: 0, budgetAllocatedTokens: 10 });
  db.updateMissionQueueStatus("unit-stuck", "RUNNING");
  queue.dequeue("unit-stuck");
  assert.equal(db.getMissionQueueEntry("unit-stuck").status, "FAILED");
});

test("queue: pausing a finished mission is refused", () => {
  const queue = new PriorityQueue(new BudgetPool(), { sendTo: () => {} });
  db.createMissionQueueEntry({ missionId: "unit-pause", priority: 0, budgetAllocatedTokens: 10 });
  db.updateMissionQueueStatus("unit-pause", "COMPLETED");
  assert.equal(queue.pauseMission("unit-pause", undefined), false);
  assert.equal(db.getMissionQueueEntry("unit-pause").status, "COMPLETED");
});

test("schedule: due filter compares dates and cron expressions are honoured", () => {
  db.createTaskSchedule({ name: "unit-due", cronExpr: "*/5 * * * *", nextTriggerAt: "2020-01-01T00:00:00.000Z" });
  db.createTaskSchedule({ name: "unit-future", cronExpr: "*/5 * * * *", nextTriggerAt: "2099-01-01T00:00:00.000Z" });
  const due = db.getEnabledTaskSchedules().map((s: any) => s.name);
  assert.ok(due.includes("unit-due"));
  assert.ok(!due.includes("unit-future"));

  const scheduler = new SchedulerDaemon({} as any, {} as any, new BudgetPool());
  const compute = (scheduler as any).computeNextTrigger.bind(scheduler);
  const next = compute({ cron_expr: "0 9 * * *" }, new Date("2026-12-26T10:00:00Z"));
  assert.equal(next, "2026-12-27T09:00:00.000Z");
  assert.equal(compute({ cron_expr: "not a cron" }, new Date()), null);
  assert.equal(compute({ interval_minutes: 30 }, new Date("2026-12-26T10:00:00Z")), "2026-12-26T10:30:00.000Z");
  assert.equal(compute({}, new Date()), null);
});

test("schedule: a schedule without prompt, budget or valid trigger does not run", () => {
  const pool = new BudgetPool();
  pool.initialize(100);
  const scheduler = new SchedulerDaemon({} as any, {} as any, pool);
  const past = "2020-01-01T00:00:00.000Z";
  const noPrompt = db.createTaskSchedule({ name: "unit-no-prompt", cronExpr: "* * * * *", missionId: "ghost-mission", nextTriggerAt: past });
  const noBudget = db.createTaskSchedule({ name: "unit-no-budget", prompt: "hello", cronExpr: "* * * * *", budgetAllocatedTokens: 1000, nextTriggerAt: past });
  const noTrigger = db.createTaskSchedule({ name: "unit-no-trigger", prompt: "hello", nextTriggerAt: past });

  (scheduler as any).processSchedule(db.getTaskScheduleById(noPrompt));
  (scheduler as any).processSchedule(db.getTaskScheduleById(noBudget));
  (scheduler as any).processSchedule(db.getTaskScheduleById(noTrigger));

  assert.equal(db.getTaskScheduleById(noPrompt)?.last_status, "SKIPPED_NO_PROMPT");
  assert.equal(db.getTaskScheduleById(noPrompt)?.enabled, 1);
  assert.equal(db.getTaskScheduleById(noBudget)?.last_status, "SKIPPED_BUDGET");
  assert.equal(db.getTaskScheduleById(noTrigger)?.last_status, "INVALID_SCHEDULE");
  assert.equal(db.getTaskScheduleById(noTrigger)?.enabled, 0);
  assert.equal(pool.remaining(), 100, "a skipped schedule reserves nothing");
});

test("schedule: a due schedule with a dispatcher runs its prompt as a mission", async () => {
  const pool = new BudgetPool();
  pool.initialize(10_000);
  const sent: any[] = [];
  const scheduler = new SchedulerDaemon({} as any, {} as any, pool);
  scheduler.setDispatcher(async (run) => { sent.push(run); });
  const id = db.createTaskSchedule({ name: "unit-run", prompt: "weekly report", cronExpr: "0 9 * * 1", priorityOverride: 3, budgetAllocatedTokens: 500, nextTriggerAt: "2020-01-01T00:00:00.000Z" });
  (scheduler as any).processSchedule(db.getTaskScheduleById(id));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].prompt, "weekly report");
  assert.equal(sent[0].priority, 3);
  assert.equal(sent[0].budgetTokens, 500);
  assert.match(sent[0].missionId, /^scheduled-\d+-\d+$/);
  assert.equal(db.getTaskScheduleById(id)?.last_status, "QUEUED");
  assert.notEqual(db.getTaskScheduleById(id)?.next_trigger_at, "2020-01-01T00:00:00.000Z");
});

test("reports: a mission id cannot escape the reports directory", () => {
  assert.equal(sanitizeReportId("../../etc/passwd"), "etc_passwd");
  assert.equal(sanitizeReportId("../../etc/passwd").includes(".."), false);
  assert.equal(sanitizeReportId("mission-2026_x:y"), "mission-2026_x_y");
  assert.equal(sanitizeReportId("..."), "unknown");
});

test("purge: only expired scratch files go, symlinks are not followed, profiles are untouched", () => {
  const root = path.join(tmp, "scraped");
  const outside = path.join(tmp, "outside.txt");
  const profile = path.join(tmp, "browser-context", "default", "Cookies");
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.writeFileSync(path.join(root, "old.txt"), "old");
  fs.writeFileSync(path.join(root, "sub", "old2.txt"), "old");
  fs.writeFileSync(path.join(root, "new.txt"), "new");
  fs.writeFileSync(outside, "keep");
  fs.writeFileSync(profile, "session");
  fs.symlinkSync(outside, path.join(root, "link.txt"));
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  fs.utimesSync(path.join(root, "old.txt"), old, old);
  fs.utimesSync(path.join(root, "sub", "old2.txt"), old, old);

  const removed = new EphemeralContentPurgeEngine([root]).executeMissionPurge();
  assert.equal(removed, 3);
  assert.equal(fs.existsSync(path.join(root, "old.txt")), false);
  assert.equal(fs.existsSync(path.join(root, "sub")), false);
  assert.equal(fs.existsSync(path.join(root, "new.txt")), true);
  assert.equal(fs.existsSync(outside), true, "a symlink must not delete its target");
  assert.equal(fs.readFileSync(profile, "utf8"), "session");
});

test("sys_inspect: only the workspace can be inspected, and the cache stays bounded", async () => {
  const workspace = path.join(tmp, "workspace");
  fs.mkdirSync(path.join(workspace, "src", "node_modules", "lib"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "src", "a.ts"), "import x from 'y';\nexport function alpha(a: string): number { return 1; }\n");
  fs.writeFileSync(path.join(workspace, "src", "node_modules", "lib", "dep.ts"), "export function dep() {}");
  {
    await assert.rejects(sysInspect({ mode: "skeleton", targetPath: tmp }), /workspace/);
    await assert.rejects(sysInspect({ mode: "skeleton", targetPath: "/etc" }), /workspace/);

    const skeleton = await sysInspect({ mode: "skeleton", targetPath: path.join(workspace, "src") }) as any;
    assert.equal(skeleton.cache_hit, false);
    assert.deepEqual(skeleton.functions.map((f: any) => f.name), ["alpha"], "node_modules is skipped");
    const again = await sysInspect({ mode: "skeleton", targetPath: path.join(workspace, "src") }) as any;
    assert.equal(again.cache_hit, true);

    const page = await sysInspect({ mode: "paged", targetPath: path.join(workspace, "src"), pageSize: 1 }) as any;
    assert.equal(page.page_token, undefined, "a single file fits in one page");
    assert.equal(page.truncated, false);
    const bogus = await sysInspect({ mode: "paged", targetPath: path.join(workspace, "src"), pageSize: 5, pageToken: "abc;drop" }) as any;
    assert.equal(bogus.functions.length, 1, "an invalid page token restarts from the top");

    const stats = new (await import("../src/utils/sys_inspect.js")).SysInspect().getCacheStats();
    assert.ok(stats.entries <= 64, `cache holds ${stats.entries} entries`);
  }
});
