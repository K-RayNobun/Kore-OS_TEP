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

## Agent fleet administration (24/7)

Kore OS is the resident administrator of the VPS: besides running its own
missions, it manages other AI harnesses (Claude Code-style agents, workers,
bots) around the clock. Three pieces make this work:

- **Harness registry** (`src/utils/harness_registry.ts`, SQLite table
  `harnesses`): every managed agent registers with a name, a kind and its
  capabilities, then beats. A harness silent for 90 s is `OFFLINE`, then
  `DEAD`, and is pruned after one hour. The engine and the gateway share the
  same table.
- **Skill library** (`src/utils/skill_library.ts`): skills are folders under
  `runtime/data/skills/<id>/SKILL.md` with a JSON front-matter
  (`name`, `description`, `capabilities`). Skills can be written by the
  operator or *learned* by agents from mission feedback, then granted to any
  harness.
- **Fleet supervisor** (`src/utils/fleet_supervisor.ts`): a loop started with
  the engine that sweeps heartbeats every 30 s, refreshes the skill library,
  broadcasts `fleet_update` / `harness_event` frames to the operator PWA and
  records feedback (a lesson learned becomes a skill for the whole fleet).

REST surface (all authenticated with the core token):

| Method | Route | Role |
| --- | --- | --- |
| `GET` | `/api/v1/fleet/harnesses` | list the managed agents |
| `POST` | `/api/v1/fleet/harnesses` | register (re-register by name is idempotent) |
| `POST` | `/api/v1/fleet/harnesses/:id/heartbeat` | beat (optionally attached to a mission) |
| `DELETE` | `/api/v1/fleet/harnesses/:id` | remove an agent from the fleet |
| `GET` | `/api/v1/fleet/skills` | list the skill library |
| `POST` | `/api/v1/fleet/feedback` | report good/bad feedback, optionally a learned skill |

The agent loop can delegate work itself through four dispatcher actions:
`FLEET_LIST`, `FLEET_DELEGATE` (picks the best harness for the required
capabilities and builds a brief with the granted skills injected),
`FLEET_GRANT_SKILL` and `FLEET_FEEDBACK`.

A harness living on the same machine registers with a one-liner:

```bash
curl -X POST -H "X-Kore-Core-Token: $KORE_CORE_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"claude-code-1","kind":"claude-code","capabilities":["code","git"]}' \
  http://127.0.0.1:3000/api/v1/fleet/harnesses
# then every 30 s while working:
curl -X POST -H "X-Kore-Core-Token: $KORE_CORE_TOKEN" \
  http://127.0.0.1:3000/api/v1/fleet/harnesses/<id>/heartbeat
```
