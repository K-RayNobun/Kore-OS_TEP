---
name: kore-missions
description: "Use when the user asks for a long-running/persistent mission. Route it to Kore-OS via mcp_kore_* tools instead of an ephemeral worker."
version: 1.0.0
metadata:
  hermes:
    tags: [kore, kore-os, missions, mcp, orchestration, persistence]
    category: project
    related_skills: [kore-os, vps-orchestrator]
---

# Kore-Missions — piloter Kore via MCP pour des missions persistantes

Règle de décision : l'utilisateur demande un travail **long** (multi-étapes, boucle agent, budget en tokens, suivi sur la durée) → mission Kore via les outils `mcp_kore_*`. Travail court ponctuel → outillage Hermes direct (terminal, patch, browser_exec) ; un worker éphémère meurt avec sa réponse, une mission Kore survit (checkpoint, reprise, file de priorité).

Le serveur MCP s'appelle `kore-os-TEP` (source : `/root/Kore-OS_TEP/src/index.ts`) — les outils arrivent préfixés selon la config Hermes (ci-dessous notés `mcp_kore_*`).

## Les outils

- **`mcp_kore_start_mission`** — `prompt` (string). Démarre la boucle agent autonome : décompose l'objectif en tâches, exécute les tools Kore, renvoie `{status: MISSION_EXECUTED|MISSION_AWAITING_HUMAN|MISSION_FAILED, mission_id, summary}`. Le serveur MCP reste vivant après.
- **`mcp_kore_executeTask`** — `id` (number). Exécute UNE tâche déjà en table (legacy path), commit git auto à chaque itération (`commitAndLogIterationProgress`). « Task N not found » = mauvais id.
- **`mcp_kore_git_state_checkpoint`** — checkpoint du dépôt d'état déclaratif `/etc/elo-state` : `action` = `commit`|`rollback`|`status`. `commit` exige `message` (≤200 chars, idéal avec `mission_id` pour l'audit) ; `rollback` exige `target_sha` (7–40 hex, validé anti-injection) ; retourne `{status, sha, files}` ou `NO_CHANGES`. Chaque commit est journalisé dans la table `state_commit` (forensic).
- **`mcp_kore_execute_sandbox_command`** — `binaryPath`, `args`, `timeoutMs`. Exécution **jetable** en sandbox restreinte, kill forcé après 10 s. Pour les binaires douteux/one-shot, jamais pour un process long (→ mission).
- **`mcp_kore_patch_file_diff`** — `targetPath`, `searchBlock`, `replacementBlock`. Patch chirurgical d'un bloc exact : économise le contexte vs relecture du fichier.
- **`mcp_kore_vault_put`** — `provider`, `key_id`, `key`. Cofre AES-256-GCM, écrase une même key_id. **`mcp_kore_vault_get`** — ne renvoie que les MÉTADATA (id, provider, stored_at, key_length), JAMAIS le secret.
- **`mcp_kore_execute_browser_flow`** — `url`, `taskDescription`, `sessionProfile` (session isolée obligatoire), `screenshotName`, `actions`. Automatisation web jetable.
- Aussi : `search_workspace`, `get_system_telemetry`, `stage_secure_backup`, `audit_network_sockets`, `manage_background_service`, `inspect_binary_metadata`, `optimize_marketing_assets`, `log_campaign_metrics`, `get_marketing_policy`, `playbook_compiler`.

## Procédure de mission complète

1. **Créer** : `mcp_kore_start_mission` avec un prompt de haut niveau autoportant (objectif + contraintes + définition de fini). Alternative passerelle : `POST /api/v1/missions/start` (body: prompt, priority, budget_tokens — défaut 50000). Noter le `mission_id`. Si le budget pool est épuisé, la mission part en `QUEUED/budget_exhausted` — ne pas re-spammer, libérer du budget (`POST /api/v1/missions/:id/budget`).
2. **Exécuter** : la boucle décompose en tâches (`mission_start` → total, `task_start` → progression), appelle les tools Kore elle-même ; chaques itérations commitent (`chore(task-N)`). `MAX_LOOP_ITERATIONS = 50`.
3. **Suivre le thinking feed** : frames IPC `thinking` (→ `INTENT: …` stocké en base via `setMissionLastCognition`), `checkpoint` (itération), `tool_execution`, `state_change` ; via HTTP : `GET /api/v1/missions`, `/api/v1/missions/:id/state`, `/checkpoints`, `/interruptions`, `/artifacts`.
4. **Suspension / escrow humain** : une mission peut passer en `AWAITING_HUMAN` (réconciliation d'une tâche spéculative) ou suspendre une tâche (`SUSPENDED` → escalade). Arbitrage humain via l'endpoint de réconciliation (`{taskId, approved, choice, answer}`) ou `receiveHumanReconciliationDirective` : `approved=true` → DONE, sinon FAILED. Pilotage : `POST /api/v1/missions/:id/pause|resume|cancel|interrupt|priority`. **Reprise = depuis checkpoint** (prompt original relu depuis la table missions — le mission_id n'est JAMAIS réutilisé comme prompt).
5. **Rapport kaizen** : à la clôture, écrire la rétrospective dans `kaizen/retrospectives/` (convention Kore) : ce qui a marché/échoué, métriques (metrics_ledger), SHA des commits d'état (`git_state_checkpoint status`), et la décision de rollback éventuelle AVANT d'archiver.

## Limites honnêtes — quand NE PAS utiliser Kore

- **Mortalité des workers éphémères vs missions** : un worker/sous-process spawn-meurt est bon pour une tâche isolée, mais perd TOUT au crash — pas de checkpoint, pas de reprise. Une mission Kore paie ce coût d'infrastructure (queue, budget pool, state machine, DB) : ne la mobilise que si la persistance est le point.
- **NE PAS utiliser Kore pour du trivial** : lire un fichier, un grep, un patch unique, une question factuelle, un build court. Overhead injustifié — outillage Hermes direct. Règle empirique : < 3 étapes ou < 1 tool → pas de mission.
- **Sandbox = 10 s max, jetable** : un process long dans `execute_sandbox_command` sera tué.
- **`start_mission` est bloquant** dans l'appel MCP : une longue mission tient l'outil ; le suivi fin se fait par les endpoints HTTP/IPC, pas en re-callant.
- **Vérité terrain** : l'état réel vit dans la base et `git log` (checkpoints), pas dans le summary renvoyé ; vérifier `/state` et `/checkpoints` avant de déclarer succès. En cas de doute sur l'état d'une mission, `GET /api/v1/missions` d'abord.
- **Le vault Kore ne sort jamais un secret** : `vault_get` = métadonnées seulement ; ne pas tenter de contourner.
