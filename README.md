# Kore OS — TEP (engine)

Self-hosted administration engine. An operator commands a fleet of missions from the
web app (`Kore-OS_WPA`); the **gateway** (Fastify) exposes the REST API and two WebSocket
rooms; the **engine** runs each mission with an agent loop that calls validated tools,
inside budgets and under interruption control.

```
web app ── REST / WebSocket ──▶ gateway ── Unix socket (JSON lines) ──▶ engine ──▶ tools
                                   │                                      │
                                   └──────────── SQLite (WAL) ◀───────────┘
```

## Layout

| Folder | Role |
| --- | --- |
| `src/server.ts` | Gateway: authentication, validation, rate limit, REST routes, WebSocket rooms |
| `src/index.ts` | Engine entry point: mission lifecycle, IPC frames, scheduling, reconciliation |
| `src/utils/agent_loop.ts` | Agent loop (decision → tool → observation), bounded in steps and parse failures |
| `src/utils/tool_dispatcher.ts` | Tool validation (zod) and dispatch |
| `src/utils/` | Queue, budget pool, scheduler, sandbox, security and network guards |
| `src/tools/` | Tools: reports, patches, browser, marketing assets, service and git helpers |
| `workers/`, `zones/`, `cron/` | Python workers (monitoring, scraping, chat, zones Z1–Z6) |
| `packages/conversational-ai` | Chat service used by the chat worker |
| `docker/` | Entrypoint, healthcheck and seccomp profile |

## Run

Requirements: Node.js 20 or later, Python 3.10 or later.

```bash
npm install
cp .env.example .env          # set at least KORE_CORE_TOKEN and a model key
npm run build                 # type-check and compile to dist/
npm start                     # engine
npm run start:gateway         # gateway (another terminal)
```

With Docker, `docker/entrypoint.sh` starts both processes and stops the container when
either one exits. Mount a volume on `/home/elo/data` to keep the database and reports.

## Check

```bash
npm test                                  # unit tests (queue, budget, scheduler, guards…)
node tests/engine_ipc_smoke.mjs           # engine started for real, 18 checks on the IPC link
bash scripts/smoke_gateway.sh             # gateway on an isolated database, 23 checks
```

## Environment

Every variable is described in [`.env.example`](.env.example). The gateway refuses to start
when `KORE_CORE_TOKEN` is empty. Secrets belong in the environment or in `.env`, never in the
repository.

## Operational rules

- One token pool lives in the engine; the gateway only mirrors it.
- A mission is `COMPLETED` only when its last task succeeded; it is `PAUSED` after an
  engine restart until an operator resumes it.
- Sandboxed binaries run under resource limits, without the caller's environment, and are
  stopped when their mission is paused or cancelled.
- Files written by tools stay inside the configured roots; network tools refuse private
  addresses unless `KORE_ALLOW_PRIVATE_NETWORK` is set.
