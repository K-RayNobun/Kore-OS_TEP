// Integration smoke test: starts the engine and talks to it over the IPC socket
// the way the gateway does. Run: node tests/engine_ipc_smoke.mjs
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = path.resolve(new URL("..", import.meta.url).pathname);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kore-smoke-"));
const sockPath = path.join(tmp, "kore.sock");
const dbPath = path.join(tmp, "tasks.db");

// Started through the node binary itself (no npx wrapper) so SIGTERM reaches the engine.
const engine = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: repoRoot,
  env: {
    ...process.env,
    KORE_DB_PATH: dbPath,
    KORE_IPC_SOCKET: sockPath,
    KORE_REPORTS_PATH: path.join(tmp, "reports"),
    KORE_SANDBOX_TMP: tmp
  },
  stdio: ["ignore", "ignore", "pipe"]
});
let engineLog = "";
engine.stderr.on("data", (d) => { engineLog += d.toString(); });

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${detail}`}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(sockPath);
    const frames = [];
    let buffer = "";
    socket.on("data", (d) => {
      buffer += d.toString();
      let i;
      while ((i = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (line) frames.push(JSON.parse(line));
      }
    });
    socket.on("error", reject);
    socket.on("connect", () => resolve({ socket, frames }));
  });
}

const waitFor = async (frames, predicate, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = frames.find(predicate);
    if (found) return found;
    await sleep(50);
  }
  return undefined;
};

let exitCode = 1;
try {
  const end = Date.now() + 60000;
  while (!fs.existsSync(sockPath) && Date.now() < end) await sleep(200);
  check("engine creates the IPC socket", fs.existsSync(sockPath));
  check("socket mode is 0600", (fs.statSync(sockPath).mode & 0o777) === 0o600, (fs.statSync(sockPath).mode & 0o777).toString(8));

  const { socket, frames } = await connect();
  await sleep(300);

  socket.write("this is not json\n");
  check("invalid JSON answered with nak", Boolean(await waitFor(frames, (f) => f.type === "nak" && f.payload?.reason === "invalid_json")));

  socket.write('{"type":"prompt_submit","payload":{"prompt":123}}\n');
  check("schema-invalid frame answered with nak", Boolean(await waitFor(frames, (f) => f.type === "nak" && f.payload?.reason === "schema_invalid")));

  socket.write('{"type":"bogus_type","payload":{}}\n');
  check("unknown frame type answered with nak", Boolean(await waitFor(frames, (f) => f.type === "nak" && f.payload?.reason === "schema_invalid" && f.correlation_id === "unknown")));

  const before = frames.length;
  // One frame written in two pieces must still be handled exactly once.
  socket.write('{"type":"mission_cancel","payload":{"mission_i');
  await sleep(100);
  socket.write('d":"ghost-mission"}}\n');
  const unknown = await waitFor(frames, (f) => f.type === "state_change" && f.payload?.mission_id === "ghost-mission", 4000);
  check("frame split across writes is reassembled", Boolean(unknown));
  check("split frame handled once", frames.slice(before).filter((f) => f.type === "state_change" && f.payload?.mission_id === "ghost-mission").length === 1);

  socket.write(JSON.stringify({ type: "budget_refill", payload: { tokens: 5000 } }) + "\n");
  const budget = await waitFor(frames, (f) => f.type === "budget_update" && f.payload?.pool?.totalTokens === 105000);
  check("budget_refill publishes the new pool total", Boolean(budget));
  check("pool payload carries allocations array", Array.isArray(budget?.payload?.pool?.allocations));

  socket.write(JSON.stringify({ type: "budget_refill", payload: { tokens: -5 } }) + "\n");
  check("negative refill refused", Boolean(await waitFor(frames, (f) => f.type === "alert")) && !frames.some((f) => f.type === "budget_update" && f.payload?.pool?.totalTokens < 105000));

  socket.write(JSON.stringify({ type: "prompt_submit", payload: { mission_id: "bad id with spaces", prompt: "x" } }) + "\n");
  check("invalid mission id rejected", Boolean(await waitFor(frames, (f) => f.type === "alert" && /Mission id rejected/.test(f.payload?.message || ""))));

  socket.write(JSON.stringify({ type: "mission_resume", payload: { mission_id: "ghost-mission" } }) + "\n");
  check("resume of unknown mission reported, not created", Boolean(await waitFor(frames, (f) => f.type === "state_change" && f.payload?.mission_id === "ghost-mission" && f.payload?.detail === "mission_not_resumable")));
  check("no queue row created for unknown mission", !engineLog.includes("Resumed ghost-mission"));

  socket.write("x".repeat(1024 * 1024 + 10) + "\n");
  check("oversized frame refused", Boolean(await waitFor(frames, (f) => f.type === "nak" && f.payload?.reason === "frame_too_large")));
  await sleep(300);
  check("oversized frame closes the connection", socket.destroyed);

  // A second engine must refuse to start while the first one owns the socket.
  const second = spawn(process.execPath, ["--import", "tsx", "-e", `import { ipcPipe } from "./src/utils/ipc_pipe.ts"; ipcPipe.start().then(()=>process.exit(0)).catch(()=>process.exit(3));`], {
    cwd: repoRoot,
    env: { ...process.env, KORE_IPC_SOCKET: sockPath, KORE_DB_PATH: dbPath },
    stdio: "ignore"
  });
  const secondCode = await new Promise((r) => second.on("exit", r));
  check("second engine refused on a live socket", secondCode === 3, `exit ${secondCode}`);

  check("no prompt text in engine logs", !/IPC RECV: prompt_submit .*\{/.test(engineLog));
  socket.destroy();
  exitCode = failures.length === 0 ? 0 : 1;
} catch (error) {
  console.error("SMOKE ERROR", error);
  console.error(engineLog.slice(-1500));
} finally {
  engine.kill("SIGTERM");
  await sleep(500);
  check("socket removed on shutdown", !fs.existsSync(sockPath));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join("; ")}` : "\nALL ENGINE IPC CHECKS PASSED");
  process.exit(failures.length ? 1 : exitCode);
}
