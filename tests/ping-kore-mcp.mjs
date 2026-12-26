#!/usr/bin/env node
/**
 * FK1-T1 — ping-kore-mcp.mjs
 * Démarre le serveur MCP Kore (npx tsx src/index.ts) et parle le protocole MCP
 * sur stdio (newline-delimited JSON-RPC) : initialize → notifications/initialized
 * → tools/list. Affiche les outils découverts et leur inputSchema.
 *
 * Usage:
 *   node tests/ping-kore-mcp.mjs [cheminKoreOsTep]
 * Env de test requis (mis par défaut ici) :
 *   KORE_DB_PATH=/tmp/fk1-test.db  KORE_STATE_REPO=/tmp/fk1-test-state
 * Timeout protocole : 10 s par étape. En cas de blocage, rapporte précisément
 * où ça bloque (stderr du serveur + dernière requête envoyée).
 */
import { spawn } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const KORE_DIR = process.argv[2] || "/root/Kore-OS_TEP";
const TIMEOUT_MS = 10_000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const env = {
  ...process.env,
  KORE_DB_PATH: process.env.KORE_DB_PATH || "/tmp/fk1-test.db",
  KORE_STATE_REPO: process.env.KORE_STATE_REPO || "/tmp/fk1-test-state",
};

const child = spawn("npx", ["tsx", "src/index.ts"], { cwd: KORE_DIR, env, stdio: ["pipe", "pipe", "pipe"] });

let stderrBuf = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => { stderrBuf += d; if (process.env.VERBOSE) process.stderr.write(d); });

// Réponses JSON-RPC (1 message par ligne sur stdout)
const pending = new Map(); // id -> {resolve, reject, timer}
let buf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (d) => {
  buf += d;
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.error("[probe] ligne non-JSON sur stdout:", line.slice(0, 200)); continue; }
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      clearTimeout(p.timer);
      pending.delete(msg.id);
      p.resolve(msg);
    } else if (msg.method) {
      // notification/request serveur → ignorer proprement
      if (process.env.VERBOSE) console.error("[probe] message serveur ignoré:", msg.method);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`TIMEOUT ${TIMEOUT_MS}ms sur « ${method} » — le protocole bloque ici.`));
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    const msg = { jsonrpc: "2.0", id, method, params };
    child.stdin.write(JSON.stringify(msg) + "\n");
  });
}

function fail(stage, err) {
  console.error(`\n[BLOCAGE] Étape: ${stage}`);
  console.error(`[BLOCAGE] Erreur: ${err.message}`);
  console.error(`[BLOCAGE] Stderr du serveur Kore (fin):\n${stderrBuf.slice(-2000)}`);
  try { child.kill("SIGKILL"); } catch {}
  process.exit(1);
}

try {
  // --- 1. initialize (clientInfo générique — le serveur Kore n'exige pas un client particulier) ---
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "fk1-probe", version: "1.0.0" },
  });
  if (init.error) fail("initialize", new Error(JSON.stringify(init.error)));
  console.log("=== initialize OK ===");
  console.log(JSON.stringify(init.result.serverInfo), "| protocol:", init.result.protocolVersion);

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  // --- 2. tools/list ---
  const list = await rpc("tools/list", {});
  if (list.error) fail("tools/list", new Error(JSON.stringify(list.error)));
  const tools = list.result.tools || [];
  console.log(`\n=== tools/list OK — ${tools.length} outils découverts ===`);
  for (const t of tools) {
    console.log(`\n- ${t.name}${t.description ? " — " + t.description.split("\n")[0].slice(0, 140) : ""}`);
    console.log("  inputSchema:", JSON.stringify(t.inputSchema));
  }
  console.log(`\n[OK] Protocole MCP fonctionnel: ${tools.length} outils listés.`);
  child.kill("SIGTERM");
  process.exit(0);
} catch (err) {
  fail("protocole", err);
}
