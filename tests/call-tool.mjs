#!/usr/bin/env node
/**
 * FK1-T3 — call-tool.mjs
 * Appelle UN outil Kore via MCP stdio : git_state_checkpoint action:"status"
 * (le plus sûr — lecture seule, auto-init du dépôt d'état). Affiche la réponse JSON.
 *
 * Usage: node tests/call-tool.mjs [cheminKoreOsTep]
 * Env de test : KORE_DB_PATH=/tmp/fk1-test.db, KORE_STATE_REPO=/tmp/fk1-test-state
 */
import { spawn } from "node:child_process";

const KORE_DIR = process.argv[2] || "/root/Kore-OS_TEP";
const TIMEOUT_MS = 10_000;

const env = {
  ...process.env,
  KORE_DB_PATH: process.env.KORE_DB_PATH || "/tmp/fk1-test.db",
  KORE_STATE_REPO: process.env.KORE_STATE_REPO || "/tmp/fk1-test-state",
};

const child = spawn("npx", ["tsx", "src/index.ts"], { cwd: KORE_DIR, env, stdio: ["pipe", "pipe", "pipe"] });

let stderrBuf = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => { stderrBuf += d; if (process.env.VERBOSE) process.stderr.write(d); });

const pending = new Map();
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
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      clearTimeout(p.timer);
      pending.delete(msg.id);
      p.resolve(msg);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`TIMEOUT ${TIMEOUT_MS}ms sur « ${method} »`));
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "fk1-probe", version: "1.0.0" },
  });
  console.log("initialize OK");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const res = await rpc("tools/call", {
    name: "git_state_checkpoint",
    arguments: { action: "status" },
  });

  console.log("\n=== tools/call git_state_checkpoint {action:'status'} ===");
  if (res.error) {
    console.error("ERREUR JSON-RPC:", JSON.stringify(res.error, null, 2));
    process.exitCode = 1;
  } else {
    console.log("isError:", res.result.isError ?? false);
    for (const c of res.result.content || []) {
      if (c.type === "text") {
        // le texte est du JSON pur — pretty-print si parsable
        try { console.log(JSON.stringify(JSON.parse(c.text), null, 2)); }
        catch { console.log(c.text); }
      } else {
        console.log(`[${c.type}]`, c);
      }
    }
  }
  child.kill("SIGKILL");
  process.exit(process.exitCode || 0);
} catch (err) {
  console.error(`[BLOCAGE] ${err.message}`);
  console.error(`[BLOCAGE] Stderr serveur (fin):\n${stderrBuf.slice(-1500)}`);
  try { child.kill("SIGKILL"); } catch {}
  process.exit(1);
}
