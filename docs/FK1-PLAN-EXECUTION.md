# FK1 — Plan d'exécution : brancher le serveur MCP Kore dans Hermes (option A)

Objectif : exposer les 18 outils du moteur MCP `kore-os-TEP` comme outils natifs
Hermes (`mcp_kore_*`) via la section `mcp_servers` de `~/.hermes/config.yaml`.
La stanza à insérer : `/root/hermes-kore-fusion/config/kore-mcp-stanza.yaml`.

## Outils exposés (inventaire T1)

17 outils de `src/tools/*` + `executeTask` (index.ts), transport `StdioServerTransport` :

| Outil MCP | Params clés (zod) | Rôle |
|---|---|---|
| get_system_telemetry | — | CPU/mémoire temps réel + hash différentiel de l'espace de travail |
| search_workspace | domain: enum(config,system,workspace,core,logs), keyword: string, extension?: string | ripgrep sémantique par domaine |
| get_marketing_policy | platform: enum(facebook,instagram,linkedin,x), brandProfile: enum(cosmetics,automotive,infoproducts) | règle de routage marketing |
| execute_sandbox_command | binaryPath: string, args: string[] (def []), timeoutMs: number (def 10000) | exécution sandboxée, SIGKILL à 10 s |
| patch_file_diff | targetPath: string, searchBlock: string, replacementBlock: string | remplacement chirurgical de bloc |
| manage_background_service | target: string(regex ^[a-zA-Z0-9_.-]+$), action: enum(status,start,stop,restart,kill), isSystemDaemon: bool (def false) | cycle de vie services OpenRC/PID |
| audit_network_sockets | protocol: enum(all,tcp,udp) (def all), listeningOnly: bool (def true) | scan ports/connexions |
| stage_secure_backup | sourcePath: string, backupName: string | snapshot .tar.gz transactionnel |
| inspect_binary_metadata | targetFilePath: string | métadonnées binaires (file/header/strings) |
| optimize_marketing_assets | inputPath: string, platform: enum(instagram_reels,facebook_feed,linkedin_document,standard_image), outputDirectory: string (def $KORE_WORKSPACE_ROOT/optimized_out) | FFmpeg resize/crop/compress |
| logTechnicalProgress | missionId: string, entry: string | append rapport technique mission |
| execute_browser_flow | url: url, taskDescription: string, sessionProfile: string, screenshotName?: string, actions?: flowActionSchema[] | automatisation web (actions click/fill/wait/submit) |
| log_campaign_metrics | project: string, impressions/clicks/conversions: number | ledger SQLite analytics |
| start_mission | prompt: string | boucle agent autonome (décomposition → exécution → rapport) |
| vault_put / vault_get | provider: string, key_id: string, key: string (put uniquement) | coffre clés AES-256-GCM (get = métadonnées uniquement) |
| git_state_checkpoint | action: enum(commit,rollback,status), message?: string(max 200), target_sha?: string(regex hex 7-40), mission_id?: string | dépôt d'état déclaratif + audit state_commit |
| executeTask | id: number | exécute une tâche SQLite par ID (chemin hérité) |

## Étapes d'application

1. **Vérifier que le serveur démarre seul** (depuis /root/Kore-OS_TEP, base integration) :
   ```bash
   cd /root/Kore-OS_TEP && npx tsx src/index.ts < /dev/null 2>&1 | head -3
   ```
   Attendue : la bannière `kore-os-TEP System core fully loaded and listening on standard IO channels.`
   (sans stdin le serveur reste bloqué en attente — `< /dev/null` le fait sortir immédiatement ;
   toute trace `Fatal initialization collapse` = échec, ne pas insérer la stanza).
   Script prêt : `bash /root/hermes-kore-fusion/scripts/check-kore-boot.sh` (exécute ce test
   avec les chemins de la stanza).
   **Vérifié le 25/10 avec les chemins de la stanza (KORE_DB_PATH=/root/hermes-kore-fusion/data/tasks.db,
   KORE_DATA_ROOT=…/data, KORE_WORKSPACE_ROOT=…/workspace) : bannière atteinte, 0 erreur
   fatale ; seuls avertissements `[API_GUARD] api_pool.json not found` (normal, pool absent).
   Préalable : créer les répertoires cibles (faits : data/, data/reports, workspace/,
   data/browser-context, data/kore-vault, data/elo-state) et renseigner
   `KORE_VAULT_MASTER_KEY` (`openssl rand -hex 32`).
2. **Insérer la stanza** : recopier le bloc `mcp_servers:` de
   `/root/hermes-kore-fusion/config/kore-mcp-stanza.yaml` dans `~/.hermes/config.yaml`
   (racine du YAML). Si une clé `mcp_servers:` existe déjà, fusionner sous la même clé.
   Vérifier le YAML : `python3 -c "import yaml;yaml.safe_load(open('/root/.hermes/config.yaml'))"`.
3. **Redémarrer le gateway Hermes** (le processus agent doit relire la config et reconnecter) :
   `hermes gateway restart` ou relancer la session/CLI selon le mode d'exécution en cours.
   La découverte MCP se fait au startup (`discover_mcp_tools()`).
4. **Vérifier les outils visibles** : les 18 outils doivent apparaître sous les noms
   `mcp_kore_get_system_telemetry`, `mcp_kore_start_mission`, `mcp_kore_search_workspace`, etc.
   Contrôler les logs au démarrage (connexions MCP, erreurs spawn `tsx`) ; si le paquet
   Python `mcp` manque côté Hermes, l'installer (`pip install mcp`) — sinon support silencieusement off.
5. **Mission test** : appeler un outil sûr en lecture (ex. `mcp_kore_get_system_telemetry`),
   puis lancer une mission courte via `mcp_kore_start_mission` avec un prompt trivial
   et vérifier dans `$KORE_DB_PATH` (table missions) l'état COMPLETED/FAILED.

## Critères de rollback

- Déclencheurs : gateway Hermes qui ne redémarre pas ; outils `mcp_kore_*` absents après 2
  tentatives ; crash du serveur Kore à la connexion (stderr `Fatal initialization collapse`) ;
  toute régression des outils natifs Hermes (terminal, read_file…).
- Procédure : retirer le bloc `mcp_servers: kore:` de `~/.hermes/config.yaml` (garder une
  copie avant insertion : `cp ~/.hermes/config.yaml ~/.hermes/config.yaml.bak-fk1`),
  puis redémarrer le gateway Hermes. La suppression de la stanza est suffisante — aucun
  état résiduel côté Hermes (la découverte est idempotente au startup). Les données Kore
  ($KORE_DB_PATH) sont conservées telles quelles.
