# FK1 — Validation du pont MCP Kore (Worker-Heavy FK1b)

Date : 2026-10-25 · Cible : `/root/Kore-OS_TEP` (branche integration/v1-upgrade) ·
Scripts : `tests/ping-kore-mcp.mjs` (T1), `tests/call-tool.mjs` (T3).

## Verdict : **GO** pour le branchement dans la config Hermes live.

## Ce qui marche (vérifié en exécution réelle, pas déduit du code)

- **initialize OK** — protocole `2024-11-05`, `serverInfo: kore-os-TEP v1.0.0`. Le serveur
  n'exige AUCUN `clientInfo` particulier (testé avec `fk1-probe`). Handshake complet en ~2,6 s
  (démarrage tsx + better-sqlite3 inclus), largement sous le timeout de 10 s.
- **tools/list OK** — **18 outils** découverts, tous avec inputSchema JSON Schema complet
  (draft-07, required annotés) : get_system_telemetry, search_workspace, get_marketing_policy,
  execute_sandbox_command, patch_file_diff, manage_background_service, audit_network_sockets,
  stage_secure_backup, inspect_binary_metadata, optimize_marketing_assets, logTechnicalProgress,
  execute_browser_flow, log_campaign_metrics, start_mission, vault_put, vault_get,
  git_state_checkpoint, executeTask.
- **tools/call OK** — `git_state_checkpoint {action:"status"}` renvoie un JSON structuré :
  `status:"OK"`, `repo_path`, `head`, `tracked_files`, `dirty_files`, `recent_commits`.
  Le dépôt d'état est auto-initialisé (idempotent) s'il manque — conforme WP1.
- **Gestion d'erreur propre** : entrée invalide (commit sans message) → `isError:true`
  + texte explicite ; outil inconnu → erreur MCP `-32602`. Pas de crash du serveur.

## Conditions de branchement (à respecter dans la config Hermes)

1. **Isoler la DB et le dépôt d'état** pour tout usage non-production :
   `KORE_DB_PATH`, `KORE_STATE_REPO` (défauts du code : `/home/elo/data/tasks.db`,
   `/etc/elo-state`). En production, la DB réelle et `/etc/elo-state` seront utilisés.
2. Le serveur tourne via `npx tsx src/index.ts` (cwd `/root/Kore-OS_TEP`). Compiler en `dist/`
   (`npm run build`) réduirait le temps de démarrage et éviterait la dépendance tsx.
3. Stdio = JSON-RPC **newline-delimited** sur stdout ; tout le log du serveur va sur stderr
   (propre pour Hermes MCP client).
4. Au démarrage, le serveur résume les missions interrompues (`resumeInterruptedMissions`)
   et démarre le scheduler — prévoir un état DB propre au premier branchement.
5. `start_mission` exécute la boucle agent COMPLÈTE (LLM via apiGuard) — ne pas l'appeler
   en validation sans pool de clés factice ; c'est aussi vrai pour `executeTask`.

## Blocages rencontrés (mineurs, corrigés)

- Premier run de `call-tool.mjs` : le script Node ne se terminait pas (streams du child
  ouverts) → patché (`SIGKILL` + `process.exit` explicite). Rien à voir avec le protocole MCP.
- Aucun blocage du protocole : les 3 étapes (initialize, tools/list, tools/call) répondent
  en < 3 s chacune sur cette machine.

## Ce qui reste à couvrir avant production

- Appel multi-session (routage IPC `session_id`) : non testé ici.
- Outils à effets de bord (patch_file_diff, manage_background_service, execute_sandbox_command) :
  validés au level schema seulement — tests dédiés recommandés avant exposition à Hermes.
- Perf : 18 outils avec schemas complets ≈ payload tools/list de ~9 KB — sans risque
  pour le contexte LLM, mais à surveiller si Kore ajoute des descriptions volumineuses.
