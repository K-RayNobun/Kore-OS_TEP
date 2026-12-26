import Fastify from "fastify";
import websocket from "@fastify/websocket";
import cors from "@fastify/cors";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import { randomBytes as cryptoRandomBytes, timingSafeEqual } from "node:crypto";

import { IPC_SOCKET_PATH } from "./utils/ipc_pipe.js";
import * as db from "./utils/database_helper.js";
import { captchaInterceptor } from "./utils/captcha_interceptor.js";
import { getSecureSessionContext } from "./utils/session_manager.js";
import { BudgetPool } from "./utils/budget_pool.js";
import { getPolicy } from "./utils/policy.js";
import { computePriority } from "./utils/priority_policy.js";
import { serializeMission, serializeSchedule, serializeCheckpoint, serializeInterruption } from "./utils/serializers.js";

// ── Configuration ────────────────────────────────────────────────────────────
const KORE_TOKEN = (process.env.KORE_CORE_TOKEN || "").trim();
const GATEWAY_PORT = Number(process.env.KORE_GATEWAY_PORT || 3000);
const GATEWAY_HOST = process.env.KORE_GATEWAY_HOST || "0.0.0.0";
const VAULT_DIR = process.env.KORE_VAULT_DIR
  || path.join(path.dirname(process.env.KORE_DB_PATH || path.join(process.cwd(), "data", "tasks.db")), "kore-vault");
const PUBLIC_URL = (process.env.KORE_PUBLIC_URL || "").replace(/\/+$/, "");
const PWA_ORIGIN = (process.env.KORE_PWA_ORIGIN || "").replace(/\/+$/, "");
const MAX_PROMPT_CHARS = Number(process.env.KORE_MAX_PROMPT_CHARS || 20000);
const MISSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const VAULT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const GLOBAL_SESSION_KEY = "";

// The token is mandatory: without it every endpoint would be open to the network.
if (!KORE_TOKEN) {
  console.error("[GATEWAY] FATAL: KORE_CORE_TOKEN is not set. Refusing to start an unauthenticated gateway.");
  process.exit(1);
}

const TOKEN_BUFFER = Buffer.from(KORE_TOKEN);
function tokenMatches(candidate: unknown): boolean {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 512) return false;
  const given = Buffer.from(candidate);
  if (given.length !== TOKEN_BUFFER.length) return false;
  return timingSafeEqual(given, TOKEN_BUFFER);
}

/** Query strings may carry the token for WebSocket routes only: strip it from logs. */
function redactUrl(url: string): string {
  return url.replace(/([?&]token=)[^&]*/gi, "$1[REDACTED]")
    .replace(/([?&]ws_ticket=)[^&]*/gi, "$1[REDACTED]");
}

// ── One-time WebSocket tickets ────────────────────────────────────────────────
// A browser cannot set headers on a WebSocket handshake, so the token used to
// travel in the query string, where proxies and history keep it. Instead, the
// PWA exchanges its header-authenticated token for a short-lived single-use
// ticket and connects with that. Tickets live 60 s and die on first use.
const WS_TICKET_TTL_MS = 60_000;
const wsTickets = new Map<string, number>(); // ticket -> expiry (ms)

function issueWsTicket(): string {
  const ticket = cryptoRandomBytes(24).toString("base64url");
  const now = Date.now();
  // Opportunistic sweep: drop expired tickets so the map cannot grow unbounded.
  for (const [t, exp] of wsTickets) if (exp <= now) wsTickets.delete(t);
  wsTickets.set(ticket, now + WS_TICKET_TTL_MS);
  return ticket;
}

function consumeWsTicket(candidate: unknown): boolean {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 128) return false;
  const expiry = wsTickets.get(candidate);
  if (expiry === undefined) return false;
  wsTickets.delete(candidate); // single use, even when expired
  return expiry > Date.now();
}

function isWebSocketRoute(url: string): boolean {
  const pathname = url.split("?")[0] || "";
  return pathname === "/api/v1/stream/cognition" || pathname === "/api/v1/stream/intervention";
}

const fastify = Fastify({
  logger: {
    level: process.env.KORE_LOG_LEVEL || "info",
    serializers: {
      req(req: any) {
        return { method: req.method, url: redactUrl(String(req.url || "")), remoteAddress: req.socket?.remoteAddress };
      },
    },
  },
  bodyLimit: Number(process.env.KORE_BODY_LIMIT || 1024 * 1024),
});

// A DELETE (or any request) with a JSON content-type but an empty body is
// legal and must not be answered 400 by the JSON parser.
fastify.addContentTypeParser(
  "application/json",
  { parseAs: "string" },
  (req, body, done) => {
    if (body === "" || body === undefined) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch (err: any) {
      err.statusCode = 400;
      done(err, undefined);
    }
  }
);

await fastify.register(websocket);

const corsOrigins = (process.env.KORE_CORS_ORIGIN || "http://localhost:5173,http://localhost:3000")
  .split(",").map((s) => s.trim()).filter(Boolean);
await fastify.register(cors, {
  origin: corsOrigins,
  allowedHeaders: ["X-Kore-Core-Token", "X-Idempotency-Key", "Content-Type"],
  methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
  credentials: false,
});

const cognitionClients = new Map<string, Set<any>>(new Map());
const interventionClients = new Map<string, Set<any>>(new Map());
const budgetPool = new BudgetPool();

function getClients(map: Map<string, Set<any>>, sessionId: string | undefined): Set<any> | undefined {
  // Read-only lookup: unknown session ids must not allocate empty sets (memory leak).
  return map.get(sessionId || GLOBAL_SESSION_KEY);
}

function addClient(map: Map<string, Set<any>>, socket: any, sessionId?: string): void {
  const key = sessionId || GLOBAL_SESSION_KEY;
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(socket);
  const drop = () => {
    const current = map.get(key);
    if (!current) return;
    current.delete(socket);
    if (current.size === 0) map.delete(key);
  };
  socket.on("close", drop);
  socket.on("error", drop);
}

function sendToSet(set: Set<any> | undefined, payload: string): void {
  if (!set || set.size === 0) return;
  for (const c of Array.from(set)) {
    try {
      if (c.readyState === 1) c.send(payload);
      else set.delete(c);
    } catch {
      set.delete(c);
    }
  }
}

/** Session-scoped frame: the session's subscribers plus subscribers listening to everything. */
function sendToSession(map: Map<string, Set<any>>, sessionId: string | undefined, frame: Record<string, unknown>): void {
  const payload = JSON.stringify(frame);
  sendToSet(getClients(map, sessionId), payload);
  if (sessionId) sendToSet(getClients(map, undefined), payload);
}

function sendToAll(map: Map<string, Set<any>>, frame: Record<string, unknown>): void {
  const payload = JSON.stringify(frame);
  for (const set of Array.from(map.values())) sendToSet(set, payload);
}

// ── Simple in-memory rate limiter for mutating requests (per client IP) ─────
const RATE_WINDOW_MS = Number(process.env.KORE_RATE_WINDOW_MS || 60000);
const RATE_MAX_MUTATIONS = Number(process.env.KORE_RATE_MAX_MUTATIONS || 120);
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function allowMutation(key: string): boolean {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 5000) {
      for (const [k, b] of rateBuckets) if (b.resetAt <= now) rateBuckets.delete(k);
    }
  }
  bucket.count++;
  return bucket.count <= RATE_MAX_MUTATIONS;
}

// ── Idempotency store for mission creation ──────────────────────────────────
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const idempotencyCache = new Map<string, { missionId: string; createdAt: number }>();

function rememberIdempotent(key: string, missionId: string): void {
  idempotencyCache.set(key, { missionId, createdAt: Date.now() });
  if (idempotencyCache.size > 2000) {
    const now = Date.now();
    for (const [k, v] of idempotencyCache) if (now - v.createdAt > IDEMPOTENCY_TTL_MS) idempotencyCache.delete(k);
  }
}

const PUBLIC_PATHS = new Set(["/interactive", "/api/v1/health"]);

fastify.addHook("onRequest", async (request, reply) => {
  const reqUrl = request.url || "";
  const pathname = reqUrl.split("?")[0] || "";
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  if (pathname === "/interactive") {
    // Framed by the operator PWA only.
    const ancestors = PWA_ORIGIN || "'self'";
    reply.header("Content-Security-Policy", `frame-ancestors ${ancestors}; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`);
  } else {
    reply.header("X-Frame-Options", "DENY");
  }
  if (PUBLIC_PATHS.has(pathname)) return;

  const headerToken = (request.headers as any)["x-kore-core-token"];
  // WebSocket routes accept a one-time short-lived ticket, never the token
  // itself in the query string (proxies and browser history keep query strings).
  const queryTicket = isWebSocketRoute(reqUrl) ? (request.query as any)?.ws_ticket : undefined;
  if (!tokenMatches(headerToken) && !consumeWsTicket(queryTicket)) {
    reply.status(401).send({ error: "Unauthorized" });
    return reply;
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !allowMutation(request.ip)) {
    reply.status(429).send({ error: "Too many requests" });
    return reply;
  }
});

fastify.get("/api/v1/health", async () => ({ status: "ok", uptime: Math.round(process.uptime()) }));

// Mission ids end up in file paths and IPC frames: reject anything but a safe identifier.
fastify.addHook("preHandler", async (request, reply) => {
  const params = request.params as any;
  if (params && typeof params.id === "string" && (request.url || "").startsWith("/api/v1/missions/") && !MISSION_ID_RE.test(params.id)) {
    return reply.status(400).send({ status: "error", message: "invalid mission id" });
  }
});

/** Tokens per minute since the burn-rate window started (counters restart with the engine). */
function burnRatePerMin(): number {
  const state = loadBudgetState();
  const totalTokens = Number(lastTelemetryResponse.input_tokens ?? 0) + Number(lastTelemetryResponse.output_tokens ?? 0);
  const elapsedMs = Math.max(1, Date.now() - state.startedAt);
  return elapsedMs > 0 ? (totalTokens / elapsedMs) * 60000 : 0;
}

function noteTokenCounters(previousTotal: number, nextTotal: number): void {
  if (nextTotal < previousTotal) {
    // The engine restarted and its counters went back to zero: restart the window too.
    const state = loadBudgetState();
    state.startedAt = Date.now();
    saveBudgetState(state);
  }
}

function requireMissionId(value: unknown): string | null {
  return typeof value === "string" && MISSION_ID_RE.test(value) ? value : null;
}

function readVaultJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeVaultJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

fastify.get("/api/v1/telemetry", async () => {
  const cpus = os.cpus();
  const cpuTotal = cpus.reduce((acc, cpu) => {
    const total = Object.values(cpu.times).reduce((a: number, b: number) => a + b, 0);
    const idle = cpu.times.idle;
    return acc + ((total - idle) / total);
  }, 0);
  const cpu = cpus.length ? (cpuTotal / cpus.length) * 100 : 0;

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const ramUsed = totalMem - freeMem;
  const ramTotal = totalMem;

  const inputTokens = Number(lastTelemetryResponse.input_tokens ?? 0);
  const outputTokens = Number(lastTelemetryResponse.output_tokens ?? 0);
  const now = Date.now();
  const state = loadBudgetState();
  const elapsedSec = Math.max(1, (now - state.startedAt) / 1000);
  const totalTokens = inputTokens + outputTokens;
  void totalTokens;
  const burnRate = burnRatePerMin();

  return {
    cpu: Math.round(cpu * 100) / 100,
    ramUsed,
    ramTotal,
    inputTokens,
    outputTokens,
    burnRate: Math.round(burnRate * 100) / 100,
    ceilActive: state.ceilActive,
    budgetRemaining: budgetPool.remaining(),
    budgetTotal: budgetPool.getTotalAllocated()
  };
});

fastify.post("/api/v1/telemetry/budget", async () => {
  const state = loadBudgetState();
  state.ceilActive = !state.ceilActive;
  saveBudgetState(state);
  return { status: "ok", ceilActive: state.ceilActive };
});

fastify.post("/api/v1/budget/refill", async (request, reply) => {
  const body = (request.body as any) || {};
  const tokens = Number(body.tokens ?? 50000);
  if (!Number.isFinite(tokens) || tokens <= 0 || tokens > 1_000_000_000) {
    return reply.status(400).send({ status: "error", message: "tokens must be a positive number" });
  }
  // The engine owns the pool: the refill is forwarded to it and the new state comes
  // back as a budget_update frame. The gateway never inflates its own copy.
  try {
    await sendIpcFrame(JSON.stringify({ type: "budget_refill", payload: { tokens } }));
  } catch {
    return reply.status(503).send({ status: "error", message: "Engine unavailable, refill not applied" });
  }
  return { status: "ok", requested: tokens, remaining: budgetPool.remaining(), totalAllocated: budgetPool.getTotalAllocated() };
});

fastify.get("/api/v1/budget/status", async () => {
  return {
    remaining: budgetPool.remaining(),
    totalAllocated: budgetPool.getTotalAllocated()
  };
});

fastify.get("/api/v1/budget", async () => {
  const state = loadBudgetState();
  return budgetPool.toDto(burnRatePerMin(), state.ceilActive);
});

fastify.get("/api/v1/decisions", async (request) => {
  const query = (request.query as any) || {};
  // Without a filter, return the most recent decisions of every mission.
  const missionId = typeof query.missionId === "string" && query.missionId.trim() ? query.missionId.trim() : null;
  const decisions = missionId ? db.getDecisionsByMission(missionId) : db.getRecentDecisions(200);
  const records: any[] = [];
  for (const d of decisions) {
    const taskId = d.task_id as number | undefined;
    const logs = taskId ? db.getExecutionLogsByTask(taskId) : [];
    const executionLogs = logs.length > 0
      ? logs.map((l) => `[${l.phase}] ${l.status}: ${l.error_message || l.output_json || ""}`).join("\n")
      : null;
    records.push({
      id: String(d.id),
      missionId: d.mission_id ?? null,
      thought: d.thought,
      action: d.action ?? null,
      execution_logs: executionLogs
    });
  }
  return records;
});

fastify.get("/api/v1/missions/:id/decisions", async (request, reply) => {
  const missionId = requireMissionId((request.params as any).id);
  if (!missionId) return reply.status(400).send({ status: "error", message: "invalid mission id" });
  const decisions = db.getDecisionsByMission(missionId);
  return decisions.map((d: any) => ({
    id: String(d.id),
    missionId,
    thought: d.thought,
    action: d.action ?? null,
    execution_logs: db.getExecutionLogsByTask(d.task_id).map((l: any) => `[${l.phase}] ${l.status}: ${l.error_message || l.output_json || ""}`).join("\n") || null,
  }));
});

fastify.get("/api/v1/interruptions", async () => db.getRecentInterruptions(200).map((r: any) => serializeInterruption(r)));

fastify.get("/api/v1/artifacts", async () => db.getRecentArtifacts(200));

// ── Agent fleet: the managed harnesses and their skills ──────────────────────
// The gateway talks to the same registry tables as the engine (both processes
// share the SQLite file), so an agent can register through REST and be seen by
// the supervisor loop immediately.
fastify.get("/api/v1/fleet/harnesses", async () => {
  const { ensureHarnessSchema, listHarnesses } = await import("./utils/harness_registry.js");
  ensureHarnessSchema();
  return { harnesses: listHarnesses() };
});

fastify.post("/api/v1/fleet/harnesses", async (request, reply) => {
  const { ensureHarnessSchema, registerHarness } = await import("./utils/harness_registry.js");
  ensureHarnessSchema();
  const body = (request.body as any) || {};
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 128) {
    return reply.status(400).send({ status: "error", message: "name is required (max 128 chars)" });
  }
  const capabilities = Array.isArray(body.capabilities)
    ? body.capabilities.filter((c: unknown) => typeof c === "string").slice(0, 32)
    : [];
  try {
    const harness = registerHarness({
      name,
      kind: typeof body.kind === "string" ? body.kind : undefined,
      endpoint: typeof body.endpoint === "string" ? body.endpoint : undefined,
      capabilities,
      metadata: body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata) ? body.metadata : {},
    });
    // The engine's supervisor re-broadcasts the fleet on its next sweep; the
    // registration is acknowledged right away.
    return reply.status(201).send({ status: "ok", harness });
  } catch (error: any) {
    return reply.status(400).send({ status: "error", message: error.message });
  }
});

fastify.post("/api/v1/fleet/harnesses/:id/heartbeat", async (request, reply) => {
  const { ensureHarnessSchema, heartbeatHarness } = await import("./utils/harness_registry.js");
  ensureHarnessSchema();
  const id = String((request.params as any).id || "");
  const body = (request.body as any) || {};
  const missionId = typeof body.mission_id === "string" && body.mission_id ? body.mission_id : undefined;
  const harness = heartbeatHarness(id, missionId);
  if (!harness) return reply.status(404).send({ status: "error", message: "harness not found" });
  return { status: "ok", harness };
});

fastify.delete("/api/v1/fleet/harnesses/:id", async (request, reply) => {
  const { ensureHarnessSchema, unregisterHarness } = await import("./utils/harness_registry.js");
  ensureHarnessSchema();
  const id = String((request.params as any).id || "");
  if (!unregisterHarness(id)) return reply.status(404).send({ status: "error", message: "harness not found" });
  return { status: "ok" };
});

fastify.get("/api/v1/fleet/skills", async () => {
  const { ensureSkillSchema, listSkills, refreshSkillLibrary } = await import("./utils/skill_library.js");
  ensureSkillSchema();
  refreshSkillLibrary();
  return { skills: listSkills() };
});

// Feedback about a managed agent; a learned lesson becomes a fleet-wide skill.
fastify.post("/api/v1/fleet/feedback", async (request, reply) => {
  const body = (request.body as any) || {};
  if (typeof body.harness_id !== "string" || !body.harness_id) {
    return reply.status(400).send({ status: "error", message: "harness_id is required" });
  }
  if (body.rating !== "good" && body.rating !== "bad") {
    return reply.status(400).send({ status: "error", message: "rating must be good or bad" });
  }
  // Forwarded to the engine, which owns the supervisor (single writer of the
  // feedback log and the learned-skill library).
  await sendIpcFrame(JSON.stringify({
    type: "agent_feedback",
    payload: {
      harness_id: body.harness_id.slice(0, 64),
      mission_id: typeof body.mission_id === "string" ? body.mission_id.slice(0, 128) : undefined,
      rating: body.rating,
      comment: typeof body.comment === "string" ? body.comment.slice(0, 2000) : undefined,
      learned_skill: typeof body.learned_skill === "string" ? body.learned_skill.slice(0, 2000) : undefined,
    }
  }));
  return { status: "queued" };
});

fastify.get("/api/v1/processes", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const ps = await promisify(execFile)("ps", ["-eo", "pid,comm,stat"], { encoding: "utf8", timeout: 5000 });
  const lines = ps.stdout.split("\n").slice(1).filter(Boolean);
  const processes = lines.slice(0, 50).map((line) => {
    const parts = line.trim().split(/\s+/);
    const rawName = parts.slice(1, -1).join(" ") || parts[1] || "unknown";
    const name = path.basename(rawName);
    const stat = parts[parts.length - 1] || "";
    const status = stat.includes("Z") ? "ZOMBIE" : stat.includes("T") ? "STOPPED" : "RUNNING";
    return { name, status };
  });
  return processes;
});

fastify.post("/api/v1/jobs/resume", async (request, reply) => {
  const body = (request.body as any) || {};
  const sessionId = body.sessionId;
  if (typeof sessionId !== "string" || !sessionId) {
    reply.status(400).send({ status: "error", message: "sessionId must be a non-empty string" });
    return;
  }
  const taskId = Number(sessionId);
  if (!Number.isFinite(taskId) || taskId <= 0) {
    reply.status(400).send({ status: "error", message: "sessionId must be a valid task identifier" });
    return;
  }
  const approved = typeof body.approved === "boolean" ? body.approved : true;
  const choice = typeof body.choice === "string" ? body.choice : undefined;
  const answer = typeof body.answer === "string" ? body.answer : undefined;

  if (!approved) {
    db.createHumanIntervention(`intervention-${taskId}`, taskId, "rejection", JSON.stringify({ choice, answer }));
    db.resolveHumanIntervention(`intervention-${taskId}`, "REJECTED");
  }

  const frame = JSON.stringify({
    type: "human_directive",
    payload: { taskId, approved, choice, answer },
  });
  try {
    await sendIpcFrame(frame);
    return reply.status(200).send({ status: "ok", taskId, approved });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/wallet/cookies", async (request, reply) => {
  const body = (request.body as any) || {};
  const missionId = requireMissionId(body.missionId || "default");
  if (!missionId) return reply.status(400).send({ status: "error", message: "invalid missionId" });
  if (!body.cookies || typeof body.cookies !== "object") {
    return reply.status(400).send({ status: "error", message: "cookies object is required" });
  }
  try {
    const sessionDir = await getSecureSessionContext(missionId);
    const cookiePath = path.join(sessionDir, "cookies.json");
    fs.writeFileSync(cookiePath, JSON.stringify(body.cookies), { mode: 0o600 });
    return { status: "ok" };
  } catch {
    return reply.status(400).send({ status: "error", message: "invalid session context" });
  }
});

fastify.post("/api/v1/wallet/vault", async (request, reply) => {
  const body = (request.body as any) || {};
  const id = typeof body.id === "string" ? body.id : "vault";
  if (!VAULT_ID_RE.test(id)) {
    return reply.status(400).send({ status: "error", message: "invalid vault id" });
  }
  if (!body.data || typeof body.data !== "object") {
    return reply.status(400).send({ status: "error", message: "data object is required" });
  }
  try {
    writeVaultJson(path.join(VAULT_DIR, `${id}.json`), body.data);
  } catch {
    return reply.status(500).send({ status: "error", message: "vault unavailable" });
  }
  return { status: "ok", id };
});

// The operator PWA verifies its token before opening the sockets.
for (const method of ["get", "post"] as const) {
  fastify[method]("/api/v1/auth/verify", async () => ({ status: "ok" }));
}

// One-time, 60-second ticket the PWA exchanges for its header-authenticated
// token, then uses to open the WebSocket streams without leaking the token.
fastify.post("/api/v1/auth/ws-ticket", async () => {
  const ticket = issueWsTicket();
  return { status: "ok", ticket, expires_in_ms: WS_TICKET_TTL_MS };
});

fastify.post("/api/v1/missions/start", async (request, reply) => {
  const body = (request.body as any) || {};
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    return reply.status(400).send({ status: "error", message: "prompt is required" });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return reply.status(413).send({ status: "error", message: `prompt exceeds ${MAX_PROMPT_CHARS} characters` });
  }
  if (body.missionId !== undefined && body.missionId !== null && typeof body.missionId !== "string") {
    return reply.status(400).send({ status: "error", message: "missionId must be a string" });
  }
  const missionId = typeof body.missionId === "string" && body.missionId.trim()
    ? body.missionId.trim()
    : `mission-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (!MISSION_ID_RE.test(missionId)) {
    return reply.status(400).send({ status: "error", message: "missionId contains invalid characters" });
  }
  const resumeFrom = typeof body.resumeFrom === "string" && body.resumeFrom.trim() ? body.resumeFrom.trim().slice(0, 128) : undefined;
  const attributes = (body.attributes && typeof body.attributes === "object" && !Array.isArray(body.attributes)) ? body.attributes : undefined;
  const attributesJson = attributes ? JSON.stringify(attributes) : undefined;
  const policy = getPolicy();
  const priority = attributes ? computePriority(attributes, policy) : Number(body.priority || 0);
  if (!Number.isFinite(priority) || priority < 0 || priority > 100000) {
    return reply.status(400).send({ status: "error", message: "priority must be between 0 and 100000" });
  }
  const budgetTokens = attributes && typeof attributes.budgetCap === "number"
    ? attributes.budgetCap
    : Number(body.budgetTokens || 50000);
  if (!Number.isFinite(budgetTokens) || budgetTokens <= 0 || budgetTokens > 1_000_000_000) {
    return reply.status(400).send({ status: "error", message: "budgetTokens must be a positive number" });
  }

  const idempotencyKey = request.headers["x-idempotency-key"];
  if (typeof idempotencyKey === "string" && idempotencyKey) {
    const cached = idempotencyCache.get(idempotencyKey);
    if (cached && Date.now() - cached.createdAt < IDEMPOTENCY_TTL_MS) {
      return reply.status(200).send({ status: "queued", mission_id: cached.missionId, deduplicated: true });
    }
  }

  // Re-submitting a live mission id must not silently reset it.
  const existing = db.getMissionQueueEntry(missionId);
  if (existing && !TERMINAL_STATUSES.has(String(existing.status))) {
    return reply.status(409).send({ status: "error", message: `mission ${missionId} is already ${existing.status}` });
  }

  db.createMission(missionId, prompt, attributesJson);
  db.createMissionQueueEntry({ missionId, priority, budgetAllocatedTokens: budgetTokens, attributes: attributesJson });

  if (attributes?.recurrence && attributes.recurrence.kind && attributes.recurrence.kind !== "none") {
    const rec = attributes.recurrence;
    db.createTaskSchedule({
      name: `Recurring: ${prompt.slice(0, 60)}`,
      missionId,
      prompt,
      cronExpr: rec.cron,
      intervalMinutes: rec.intervalMinutes,
      nextTriggerAt: rec.nextAt || new Date(Date.now() + 60000).toISOString(),
      priorityOverride: priority,
      budgetAllocatedTokens: budgetTokens,
      attributes: attributesJson
    });
  }

  const framePayload: any = { mission_id: missionId, prompt, priority, budget_tokens: budgetTokens };
  if (resumeFrom) framePayload.resume_from = resumeFrom;
  if (attributes) framePayload.attributes = attributes;

  const frame = JSON.stringify({ type: "prompt_submit", session_id: missionId, payload: framePayload });
  try {
    await sendIpcFrame(frame);
  } catch {
    // Do not leave an orphan QUEUED row that nothing will ever execute.
    db.updateMissionQueueStatus(missionId, "FAILED", { completedAt: new Date().toISOString() });
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
  if (typeof idempotencyKey === "string" && idempotencyKey) rememberIdempotent(idempotencyKey, missionId);
  return reply.status(200).send({ status: resumeFrom ? "resuming" : "queued", mission_id: missionId });
});

fastify.get("/api/v1/policy", async () => {
  return getPolicy();
});

fastify.post("/api/v1/missions/:id/pause", async (request, reply) => {
  const missionId = (request.params as any).id;
  const frame = JSON.stringify({ type: "mission_pause", session_id: missionId, payload: { mission_id: missionId } });
  try {
    await sendIpcFrame(frame);
    broadcastMissionUpdate();
    return reply.status(200).send({ status: "paused", mission_id: missionId });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/missions/:id/resume", async (request, reply) => {
  const missionId = (request.params as any).id;
  const frame = JSON.stringify({ type: "mission_resume", session_id: missionId, payload: { mission_id: missionId } });
  try {
    await sendIpcFrame(frame);
    broadcastMissionUpdate();
    return reply.status(200).send({ status: "resumed", mission_id: missionId });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/missions/:id/cancel", async (request, reply) => {
  const missionId = (request.params as any).id;
  const frame = JSON.stringify({ type: "mission_cancel", session_id: missionId, payload: { mission_id: missionId } });
  try {
    await sendIpcFrame(frame);
    db.updateMissionQueueStatus(missionId, "CANCELLED", { completedAt: new Date().toISOString() });
    broadcastMissionUpdate();
    return reply.status(200).send({ status: "cancelled", mission_id: missionId });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/missions/:id/interrupt", async (request, reply) => {
  const missionId = (request.params as any).id;
  const body = (request.body as any) || {};
  const force = body.force === true;
  const frame = JSON.stringify({ type: "mission_interrupt", session_id: missionId, payload: { mission_id: missionId, force } });
  try {
    await sendIpcFrame(frame);
    db.updateMissionQueueStatus(missionId, "INTERRUPTED");
    broadcastMissionUpdate();
    return reply.status(200).send({ status: "interrupted", mission_id: missionId });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/missions/:id/priority", async (request, reply) => {
  const missionId = (request.params as any).id;
  const body = (request.body as any) || {};
  const priority = Number(body.priority);
  if (!Number.isFinite(priority)) {
    return reply.status(400).send({ status: "error", message: "priority is required" });
  }
  const frame = JSON.stringify({ type: "mission_priority", session_id: missionId, payload: { mission_id: missionId, priority } });
  try {
    await sendIpcFrame(frame);
    db.updateMissionQueueStatus(missionId, db.getMissionQueueEntry(missionId)?.status || "QUEUED");
    const entry = db.getMissionQueueEntry(missionId);
    if (entry) {
      db.getDb().prepare("UPDATE mission_queue SET priority = ? WHERE mission_id = ?").run(priority, missionId);
    }
    broadcastMissionUpdate();
    return reply.status(200).send({ status: "prioritized", mission_id: missionId, priority });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.post("/api/v1/missions/:id/budget", async (request, reply) => {
  const missionId = (request.params as any).id;
  const body = (request.body as any) || {};
  const tokens = Number(body.tokens);
  if (!Number.isFinite(tokens)) {
    return reply.status(400).send({ status: "error", message: "tokens is required" });
  }
  const frame = JSON.stringify({ type: "mission_budget", session_id: missionId, payload: { mission_id: missionId, tokens } });
  try {
    await sendIpcFrame(frame);
    const entry = db.getMissionQueueEntry(missionId);
    if (entry) {
      db.getDb().prepare("UPDATE mission_queue SET budget_allocated_tokens = ? WHERE mission_id = ?").run(tokens, missionId);
    }
    broadcastMissionUpdate();
    broadcastBudgetUpdate();
    return reply.status(200).send({ status: "budgeted", mission_id: missionId, tokens });
  } catch {
    return reply.status(502).send({ status: "error", message: "IPC pipe unavailable" });
  }
});

fastify.get("/api/v1/artifacts/download/:id", async (request, reply) => {
  const id = (request.params as any).id;
  const artifact = db.getArtifactById(id);
  if (!artifact) {
    return reply.status(404).send({ error: "Artifact not found" });
  }
  try {
    const stat = fs.statSync(artifact.file_path);
    const stream = fs.createReadStream(artifact.file_path);
    reply.header("Content-Type", artifact.mime_type || "application/octet-stream");
    reply.header("Content-Length", String(stat.size));
    reply.header("Content-Disposition", `attachment; filename="${encodeURIComponent(artifact.file_name)}"`);
    return stream;
  } catch {
    return reply.status(404).send({ error: "Artifact file missing" });
  }
});

fastify.get("/api/v1/missions/:id/artifacts", async (request) => {
  const missionId = (request.params as any).id;
  const artifacts = db.getArtifactsByMission(missionId);
  return { mission_id: missionId, artifacts };
});

fastify.get("/api/v1/missions/:id/state", async (request) => {
  const missionId = (request.params as any).id;
  const queueEntry = db.getMissionQueueEntry(missionId);
  const mission = db.getMission(missionId);
  return {
    mission_id: missionId,
    state: queueEntry?.status || "UNKNOWN",
    priority: queueEntry?.priority || 0,
    budget_allocated: queueEntry?.budget_allocated_tokens || 0,
    budget_consumed: queueEntry?.budget_consumed_tokens || 0,
    started_at: queueEntry?.started_at || null,
    completed_at: queueEntry?.completed_at || null,
    prompt: mission?.prompt || null
  };
});

fastify.get("/api/v1/missions", async () => {
  const queue = db.getAllQueueEntries();
  return queue.map((q: any) => serializeMission(q, db.getMission(q.mission_id)));
});

fastify.get("/api/v1/missions/:id/checkpoints", async (request) => {
  const missionId = (request.params as any).id;
  const rows = db.getCheckpointsByMission(missionId);
  return rows.map((r: any) => serializeCheckpoint(r));
});

fastify.get("/api/v1/missions/:id/interruptions", async (request) => {
  const missionId = (request.params as any).id;
  const rows = db.getInterruptionsByMission(missionId);
  return rows.map((r: any) => serializeInterruption(r));
});

fastify.get("/api/v1/tags", async () => {
  return db.getDistinctTags();
});

fastify.post("/api/v1/schedules", async (request, reply) => {
  const body = (request.body as any) || {};
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "";
  if (!name) {
    return reply.status(400).send({ status: "error", message: "name is required" });
  }
  const cronExpr = typeof body.cronExpr === "string" ? body.cronExpr : undefined;
  const intervalMinutes = Number(body.intervalMinutes);
  const now = new Date(Date.now() + 60000).toISOString();
  const attributes = (body.attributes && typeof body.attributes === "object") ? JSON.stringify(body.attributes) : undefined;
  const scheduleParams: {
    name: string;
    prompt?: string;
    cronExpr?: string;
    intervalMinutes?: number;
    nextTriggerAt: string;
    priorityOverride?: number;
    budgetAllocatedTokens?: number;
    missionId?: string;
    attributes?: string;
    maxConcurrentRuns?: number;
  } = {
    name,
    nextTriggerAt: now
  };
  if (typeof body.prompt === "string" && body.prompt.trim()) scheduleParams.prompt = body.prompt.trim().slice(0, MAX_PROMPT_CHARS);
  else if (typeof scheduleParams.prompt !== "string" && !body.missionId) {
    return reply.status(400).send({ status: "error", message: "prompt is required for a schedule" });
  }
  if (cronExpr !== undefined) scheduleParams.cronExpr = cronExpr;
  if (Number.isFinite(intervalMinutes) && intervalMinutes > 0) scheduleParams.intervalMinutes = intervalMinutes;
  if (scheduleParams.cronExpr === undefined && scheduleParams.intervalMinutes === undefined) {
    return reply.status(400).send({ status: "error", message: "cronExpr or intervalMinutes is required" });
  }
  if (body.priorityOverride !== undefined) scheduleParams.priorityOverride = Number(body.priorityOverride);
  scheduleParams.budgetAllocatedTokens = Number(body.budgetAllocatedTokens || body.budgetTokens || 10000);
  if (Number.isInteger(body.maxConcurrentRuns) && (body.maxConcurrentRuns as number) > 0) scheduleParams.maxConcurrentRuns = body.maxConcurrentRuns;
  if (typeof body.missionId === "string") scheduleParams.missionId = body.missionId;
  if (attributes) scheduleParams.attributes = attributes;
  const id = db.createTaskSchedule(scheduleParams);
  return { status: "ok", id };
});

fastify.get("/api/v1/schedules", async () => {
  const rows = db.getAllTaskSchedules();
  return rows.map((r: any) => serializeSchedule(r));
});

fastify.patch("/api/v1/schedules/:id", async (request, reply) => {
  const id = Number((request.params as any).id);
  if (!Number.isInteger(id) || id <= 0) {
    return reply.status(400).send({ status: "error", message: "invalid schedule id" });
  }
  if (!db.getTaskScheduleById(id)) {
    return reply.status(404).send({ status: "error", message: "schedule not found" });
  }
  const body = (request.body as any) || {};
  const updates: {
    name?: string; prompt?: string; cronExpr?: string | null; intervalMinutes?: number | null; nextTriggerAt?: string; lastStatus?: string;
    lastRunAt?: string; enabled?: number; priorityOverride?: number; budgetAllocatedTokens?: number; maxConcurrentRuns?: number; attributes?: string;
  } = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return reply.status(400).send({ status: "error", message: "name cannot be empty" });
    updates.name = name;
  }
  if (body.prompt !== undefined) updates.prompt = String(body.prompt);
  if (body.cronExpr !== undefined) updates.cronExpr = body.cronExpr === null || body.cronExpr === "" ? null : String(body.cronExpr);
  if (body.intervalMinutes !== undefined) updates.intervalMinutes = body.intervalMinutes === null ? null : Number(body.intervalMinutes);
  if (updates.intervalMinutes !== undefined && updates.intervalMinutes !== null && (!(Number.isFinite(updates.intervalMinutes)) || updates.intervalMinutes <= 0)) {
    return reply.status(400).send({ status: "error", message: "intervalMinutes must be positive" });
  }
  if (body.priorityOverride !== undefined) updates.priorityOverride = Number(body.priorityOverride);
  if (body.budgetAllocatedTokens !== undefined) updates.budgetAllocatedTokens = Number(body.budgetAllocatedTokens);
  if (body.maxConcurrentRuns !== undefined) updates.maxConcurrentRuns = Number(body.maxConcurrentRuns);
  if (body.enabled !== undefined) updates.enabled = body.enabled ? 1 : 0;
  if (body.nextTriggerAt !== undefined) {
    const next = String(body.nextTriggerAt);
    if (Number.isNaN(Date.parse(next))) return reply.status(400).send({ status: "error", message: "nextTriggerAt is not a date" });
    updates.nextTriggerAt = next;
  }
  if (body.attributes !== undefined && body.attributes !== null && typeof body.attributes === "object") updates.attributes = JSON.stringify(body.attributes);
  if (Object.keys(updates).length === 0) {
    return reply.status(400).send({ status: "error", message: "no updatable field in body" });
  }
  db.updateTaskSchedule(id, updates);
  return { status: "ok", id, updated: Object.keys(updates) };
});

fastify.delete("/api/v1/schedules/:id", async (request, reply) => {
  const id = Number((request.params as any).id);
  if (!Number.isInteger(id) || id <= 0) {
    return reply.status(400).send({ status: "error", message: "invalid schedule id" });
  }
  if (!db.getTaskScheduleById(id)) {
    return reply.status(404).send({ status: "error", message: "schedule not found" });
  }
  db.deleteTaskSchedule(id);
  return { status: "ok", id };
});

fastify.post("/api/v1/schedules/:id/toggle", async (request, reply) => {
  const id = Number((request.params as any).id);
  const body = (request.body as any) || {};
  if (!Number.isInteger(id) || id <= 0) {
    return reply.status(400).send({ status: "error", message: "invalid schedule id" });
  }
  const current = db.getTaskScheduleById(id);
  if (!current) {
    return reply.status(404).send({ status: "error", message: "schedule not found" });
  }
  const enabled = body.enabled === undefined ? (current.enabled ? 0 : 1) : (body.enabled ? 1 : 0);
  db.updateTaskSchedule(id, { enabled });
  return { status: "ok", id, enabled: enabled === 1 };
});

fastify.post("/api/v1/push/subscribe", async (request, reply) => {
  const body = (request.body as any) || {};
  const endpoint = body.endpoint;
  const keys = body.keys || {};
  if (typeof endpoint !== "string" || !/^https:\/\//.test(endpoint) || endpoint.length > 2048
    || typeof keys.p256dh !== "string" || !keys.p256dh || typeof keys.auth !== "string" || !keys.auth) {
    return reply.status(400).send({ status: "error", message: "endpoint must be an https URL and keys must include p256dh and auth" });
  }
  const vaultFile = path.join(VAULT_DIR, "push-subscriptions.json");
  const subscriptions: any[] = readVaultJson(vaultFile) || [];
  const existing = subscriptions.findIndex((s: any) => s.endpoint === endpoint);
  const entry = { endpoint, keys: { p256dh: String(keys.p256dh), auth: String(keys.auth) }, updated_at: new Date().toISOString() };
  if (existing >= 0) {
    subscriptions[existing] = entry;
  } else if (subscriptions.length < 500) {
    subscriptions.push(entry);
  }
  try {
    writeVaultJson(vaultFile, subscriptions);
  } catch {
    return reply.status(500).send({ status: "error", message: "subscription store unavailable" });
  }
  return { status: "ok", count: subscriptions.length };
});

fastify.get("/pwa", async (request, reply) => {
  const pwaDir = path.join(process.cwd(), "src", "pwa");
  const indexPath = path.join(pwaDir, "index.html");
  try {
    const html = fs.readFileSync(indexPath, "utf8");
    reply.type("text/html").send(html);
  } catch {
    reply.status(404).send({ error: "PWA not found" });
  }
});

fastify.get("/pwa/manifest.json", async (request, reply) => {
  const manifestPath = path.join(process.cwd(), "src", "pwa", "manifest.json");
  try {
    const manifest = fs.readFileSync(manifestPath, "utf8");
    reply.type("application/json").send(manifest);
  } catch {
    reply.status(404).send({ error: "manifest not found" });
  }
});

fastify.get("/pwa/sw.js", async (request, reply) => {
  const swPath = path.join(process.cwd(), "src", "pwa", "sw.js");
  try {
    const sw = fs.readFileSync(swPath, "utf8");
    reply.type("application/javascript").send(sw);
  } catch {
    reply.status(404).send({ error: "service worker not found" });
  }
});

fastify.get("/pwa/app.js", async (request, reply) => {
  const appPath = path.join(process.cwd(), "src", "pwa", "app.js");
  try {
    const app = fs.readFileSync(appPath, "utf8");
    reply.type("application/javascript").send(app);
  } catch {
    reply.status(404).send({ error: "app not found" });
  }
});

fastify.get("/pwa/styles.css", async (request, reply) => {
  const cssPath = path.join(process.cwd(), "src", "pwa", "styles.css");
  try {
    const css = fs.readFileSync(cssPath, "utf8");
    reply.type("text/css").send(css);
  } catch {
    reply.status(404).send({ error: "styles not found" });
  }
});

fastify.get("/pwa/*", async (request, reply) => {
  reply.status(404).send({ error: "not found" });
});

fastify.get("/api/v1/captcha/active", async (request) => {
  const active = captchaInterceptor.getActive();
  if (!active) {
    return null;
  }
  // Never build a URL from client-controlled Host headers.
  const base = PUBLIC_URL || `http://localhost:${GATEWAY_PORT}`;
  return { id: active.id, url: `${base}${active.url}&interactive=true&showControls=true` };
});

fastify.get("/interactive", async (request, reply) => {
  const taskId = Number((request.query as any).taskId);
  if (!Number.isInteger(taskId) || taskId <= 0) {
    reply.status(400).send({ error: "Invalid taskId" });
    return;
  }
  reply.header("Cache-Control", "no-store");
  // The message target is restricted to the configured PWA origin (or the own origin).
  const targetOrigin = PWA_ORIGIN || "window.location.origin";
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Task Verification</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 640px; margin: 40px auto; padding: 0 20px; }
    button { padding: 12px 24px; font-size: 16px; border: none; cursor: pointer; margin: 8px 8px 0 0; }
    .approve { background: #4CAF50; color: white; }
    .reject { background: #f44336; color: white; }
  </style>
</head>
<body>
  <h1>Task #${taskId} Verification</h1>
  <p>The agent requires human verification for this task.</p>
  <form id="form">
    <button type="button" class="approve" onclick="send(true)">Approve</button>
    <button type="button" class="reject" onclick="send(false)">Reject</button>
  </form>
  <script>
    function send(approved) {
      var target = ${targetOrigin};
      if (target === window.location.origin && window.parent === window) {
        document.body.textContent = 'This page must be opened from the Kore Control Center.';
        return;
      }
      window.parent.postMessage({ type: 'resume', taskId: ${taskId}, approved }, target);
      document.body.textContent = 'Submitted. You can close this window.';
    }
  </script>
</body>
</html>`;
  reply.type("text/html").send(html);
});

function websocketBase(req: any): string {
  return PUBLIC_URL || `http://localhost:${GATEWAY_PORT}`;
}

fastify.register(async function (fastify) {
  fastify.get("/api/v1/stream/cognition", { websocket: true }, (socket, req) => {
    const query = (req as any).query || {};
    const sessionId = typeof query.session_id === "string" ? query.session_id.slice(0, 128) : undefined;
    addClient(cognitionClients, socket, sessionId);
    socket.send(JSON.stringify({ intent: "Idle", rationale: "", session_id: sessionId }));
  });
});

fastify.register(async function (fastify) {
  fastify.get("/api/v1/stream/intervention", { websocket: true }, (socket, req) => {
    const query = (req as any).query || {};
    const sessionId = typeof query.session_id === "string" ? query.session_id.slice(0, 128) : undefined;
    addClient(interventionClients, socket, sessionId);
    const active = captchaInterceptor.getActive();
    if (active) {
      const base = websocketBase(req);
      const wsFrame = {
        type: "intervention_request",
        session_id: sessionId,
        payload: {
          intervention_type: "captcha",
          task_id: active.taskId,
          url: `${base}${active.url}&interactive=true&showControls=true`
        }
      };
      socket.send(JSON.stringify(wsFrame));
    }
  });
});

let ipcClient: net.Socket | null = null;
let ipcReconnectTimer: NodeJS.Timeout | null = null;
let ipcBuffer = "";

function handleIpcFrame(frame: any): void {
  if (!frame || typeof frame !== "object" || typeof frame.type !== "string") return;
  const sessionId = typeof frame.session_id === "string" ? frame.session_id : undefined;
  const forward = (map: Map<string, Set<any>>) => sendToSession(map, sessionId, { ...frame, session_id: sessionId });
  if (frame.type === "thinking" || frame.type === "tool_execution" || frame.type === "mission_complete" || frame.type === "telemetry_response") {
    const payload = frame.payload || {};
    const previousTotal = Number(lastTelemetryResponse.input_tokens ?? 0) + Number(lastTelemetryResponse.output_tokens ?? 0);
    if (Number.isFinite(payload.input_tokens)) lastTelemetryResponse.input_tokens = payload.input_tokens;
    if (Number.isFinite(payload.output_tokens)) lastTelemetryResponse.output_tokens = payload.output_tokens;
    if (payload.input_tokens !== undefined || payload.output_tokens !== undefined) {
      noteTokenCounters(previousTotal, Number(lastTelemetryResponse.input_tokens ?? 0) + Number(lastTelemetryResponse.output_tokens ?? 0));
      broadcastBudgetUpdate();
    }
  }
  captchaInterceptor.ingest(frame);
  switch (frame.type) {
    case "telemetry_response":
      lastTelemetryResponse = frame.payload || {};
      return;
    case "thinking": {
      const payload = frame.payload || {};
      // Cognition subscribers receive the compact {intent, rationale} shape of the contract.
      const cognitionFrame = {
        session_id: sessionId,
        intent: payload.action || "thinking",
        rationale: payload.thought || "",
        timestamp: Date.now()
      };
      sendToSession(cognitionClients, sessionId, cognitionFrame);
      sendToSession(interventionClients, sessionId, { ...frame, session_id: sessionId });
      return;
    }
    case "intercept_start": {
      const payload = frame.payload || {};
      const taskId = Number(payload.task_id ?? 0);
      if (Number.isInteger(taskId) && taskId > 0) {
        const base = PUBLIC_URL || `http://localhost:${GATEWAY_PORT}`;
        const wsFrame = {
          type: "intervention_request",
          session_id: sessionId,
          payload: {
            intervention_type: "captcha",
            task_id: taskId,
            url: `${base}/interactive?taskId=${taskId}&interactive=true&showControls=true`
          }
        };
        sendToSession(interventionClients, sessionId, wsFrame);
      }
      return;
    }
    case "intervention_request":
    case "mission_update":
    case "checkpoint":
    case "interruption":
    case "alert":
    case "tool_execution":
    case "fleet_update":   // fleet snapshots are shown in the Agents tab
    case "harness_event":  // live agent lifecycle events (offline, dead, assigned…)
      forward(interventionClients);
      return;
    case "state_change":
      forward(interventionClients);
      broadcastMissionUpdate();
      return;
    case "budget_update": {
      // Mirror the engine's pool, then publish it with the gateway's own burn rate and ceiling.
      if (budgetPool.applyDto((frame.payload as any)?.pool)) broadcastBudgetUpdate();
      return;
    }
    case "artifact_manifest": {
      const payload = frame.payload as any;
      if (payload && typeof payload.id === "string" && typeof payload.mission_id === "string") {
        try {
          db.createMissionArtifact(
            payload.id,
            payload.mission_id,
            payload.task_id ?? undefined,
            payload.file_name || `artifact-${payload.id}`,
            payload.file_path || "",
            Number(payload.file_size ?? 0),
            payload.mime_type || "application/octet-stream"
          );
        } catch {}
      }
      return;
    }
    case "telemetry_heartbeat": {
      const payload = frame.payload || {};
      // The heartbeat reports CPU/RAM only; it never resets the token counters.
      if (Number.isFinite(payload.burn_rate)) lastTelemetryResponse.burn_rate = payload.burn_rate;
      if (payload.cpu !== undefined || payload.ram !== undefined) {
        sendToSession(cognitionClients, sessionId, { type: "telemetry_heartbeat", session_id: sessionId, payload });
        sendToSession(interventionClients, sessionId, { type: "telemetry_heartbeat", session_id: sessionId, payload });
      }
      return;
    }
    default:
  }
}

function connectIpcPipe(): void {
  if (ipcClient) {
    try {
      ipcClient.destroy();
    } catch {}
    ipcClient = null;
  }
  ipcBuffer = "";
  const client = net.createConnection({ path: IPC_SOCKET_PATH }, () => {
    console.error("[GATEWAY] Connected to IPC pipe");
    if (ipcReconnectTimer) {
      clearTimeout(ipcReconnectTimer);
      ipcReconnectTimer = null;
    }
  });
  client.on("data", (data) => {
    // Frames are newline-delimited: a chunk may hold several frames or only part of one.
    ipcBuffer += data.toString();
    let newline = ipcBuffer.indexOf("\n");
    while (newline !== -1) {
      const line = ipcBuffer.slice(0, newline).trim();
      ipcBuffer = ipcBuffer.slice(newline + 1);
      newline = ipcBuffer.indexOf("\n");
      if (!line) continue;
      if (line.length > 4 * 1024 * 1024) continue;
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      try {
        handleIpcFrame(frame);
      } catch (err) {
        fastify.log.warn({ err, type: frame?.type }, "[GATEWAY] failed to forward IPC frame");
      }
    }
    if (ipcBuffer.length > 8 * 1024 * 1024) ipcBuffer = "";
  });
  client.on("error", () => {
    console.error("[GATEWAY] IPC pipe error, will retry...");
    client.destroy();
    ipcClient = null;
    scheduleIpcReconnect();
  });
  client.on("close", () => {
    if (ipcClient === client) {
      ipcClient = null;
    }
    scheduleIpcReconnect();
  });
  ipcClient = client;
}

function scheduleIpcReconnect(): void {
  if (ipcReconnectTimer) return;
  ipcReconnectTimer = setTimeout(() => {
    ipcReconnectTimer = null;
    connectIpcPipe();
  }, 1000);
}

async function sendIpcFrame(frame: string): Promise<void> {
  const timeoutMs = 5000;
  const start = Date.now();
  while (!ipcClient || ipcClient.destroyed) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("IPC pipe unavailable");
    }
    await new Promise(r => setTimeout(r, 50));
  }
  // Never log the frame itself: it carries operator prompts and answers.
  let frameType = "unknown";
  try { frameType = JSON.parse(frame).type ?? frameType; } catch {}
  fastify.log.debug({ frameType }, "[GATEWAY] IPC write");
  ipcClient.write(frame + "\n");
}

function broadcastBudgetUpdate(): void {
  const state = loadBudgetState();
  const payload = budgetPool.toDto(burnRatePerMin(), state.ceilActive);
  sendToAll(interventionClients, { type: "budget_update", payload: { pool: payload } });
}

function broadcastMissionUpdate(): void {
  const queue = db.getAllQueueEntries();
  const missions = queue.map((q: any) => serializeMission(q, db.getMission(q.mission_id)));
  sendToAll(interventionClients, { type: "mission_update", payload: { missions } });
}

connectIpcPipe();

let lastTelemetryResponse: Record<string, unknown> = {};

interface BudgetState {
  ceilActive: boolean;
  startedAt: number;
}

const BUDGET_STATE_PATH = path.join(VAULT_DIR, "budget.json");

function loadBudgetState(): BudgetState {
  const parsed = readVaultJson(BUDGET_STATE_PATH);
  if (parsed && typeof parsed === "object" && Number.isFinite(parsed.startedAt)) {
    return { ceilActive: parsed.ceilActive === true, startedAt: parsed.startedAt };
  }
  // First boot: the burn-rate window starts now and is persisted so it survives restarts.
  const fresh: BudgetState = { ceilActive: false, startedAt: Date.now() };
  saveBudgetState(fresh);
  return fresh;
}

function saveBudgetState(state: BudgetState): void {
  try {
    fs.mkdirSync(path.dirname(BUDGET_STATE_PATH), { recursive: true });
    fs.writeFileSync(BUDGET_STATE_PATH, JSON.stringify(state), "utf8");
  } catch {
    // ignore persistence errors
  }
}

const start = async () => {
  try {
    // The gateway may boot before the engine: the schema is idempotent, so create it here too.
    db.ensureSchema();
    budgetPool.initialize(Number(process.env.KORE_BUDGET_POOL_TOKENS || 100000));
    const port = GATEWAY_PORT;
    await fastify.listen({ port, host: GATEWAY_HOST });
    console.error(`[GATEWAY] Fastify listening on ${GATEWAY_HOST}:${port}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
