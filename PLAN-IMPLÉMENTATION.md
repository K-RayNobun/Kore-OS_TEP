# PLAN D'IMPLÉMENTATION — Fusion Hermes + Kore (WPA Next.js)

**Date :** 02/11/2026  
**Cible :** WPA Next.js sur `http://206.72.195.234:8081` + serveur Kore sur `8082` + Hermes 2 (pont MCP)  
**Statut :** À exécuter. Aucune des 12 exigences n'est actuellement implémentée.

---

## EXIGENCES UTILISATEUR (12 points)

| # | Exigence | Domaine |
|---|----------|---------|
| 1 | Séparer messages de réflexion vs réponses d'instruction dans le chat | UI Chat |
| 2 | Alternance automatique entre modèles d'API | Backend / Config |
| 3 | Répertoire de skills dédié + traçabilité (couleurs/bordures sur messages UI) | UI + Skills |
| 4 | Plusieurs sessions simultanées + altération entre elles | UI Session |
| 5 | Données temps réel VPS (RAM, CPU, SWAP, disque) sans appel IA | Worker + API |
| 6 | Ajouter / modifier des skills | UI Skills + Backend |
| 7 | Rôles de sub-agents (admin, superviseur/manager, worker/implémenteur, cron jobber, renseigneur) | Backend + UI |
| 8 | Lanes pour travail parallèle sans mélange de contexte | Backend + UI |
| 9 | Dashboard workers actifs + skill qui narre la finalité du travail | UI Dashboard |
| 10 | Quota providers par minute/jour, modèle actif par sub-agent, code couleur par modèle + légende | UI + Backend |
| 11 | Catégorie de tâches tournant à 100% en fond, pré-établies, automatique | Backend + Worker |
| 12 | Vue de toutes les instructions avec statut + derniers messages de la Lane | UI Instruction |

---

## ZONES DE TRAVAIL INDÉPENDANTES

Pour permettre le travail en parallèle sur plusieurs angles, le projet est découpé en **6 zones indépendantes** :

| Zone | Nom | Responsabilité | Fichiers/dossiers cibles |
|------|-----|----------------|--------------------------|
| **Z1** | Frontend UI | Composants Next.js, pages, styles, layout | `/root/Kore-OS_WPA-next/app/`, `/root/Kore-OS_WPA-next/components/` |
| **Z2** | Backend API | Routes Next.js API, logique métier, intégration Kore | `/root/Kore-OS_WPA-next/app/api/`, `/root/Kore-OS_TEP/src/` |
| **Z3** | Workers de fond | Scripts Python indépendants (telemetry, quotas, tâches auto) | `/root/hermes-kore-fusion/workers/` |
| **Z4** | Configuration & Skills | Répertoire skills, fichiers de config, modèles, rôles | `/root/hermes-kore-fusion/skills/`, `/root/hermes-kore-fusion/config/` |
| **Z5** | Traçabilité & Logs | bridge.jsonl, trace_id, surveillance MCP | `/root/.hermes-kore/logs/` |
| **Z6** | Sessions & Lanes | Gestion multi-sessions, isolation contexte, lanes | `/root/hermes-kore-fusion/data/` |

---

## PHASE 1 — Fondations : Sessions, Lanes, Rôles (Z4, Z6, Z2)

**Objectif :** Permettre plusieurs sessions simultanées, isoler les contextes par Lane, définir les rôles de sub-agents.

### Tâches
1. **Modèle de données Session** (Z6) : fichier JSON par session avec `id`, `nom`, `lane`, `token`, `derniere_activite`, `contexte_isole`.
2. **Modèle de données Lane** (Z6) : `id`, `nom`, `couleur`, `workers[]`, `instructions[]`.
3. **Modèle de données Sub-agent / Worker** (Z6) : `id`, `nom`, `role` (admin, superviseur, worker, cron_jobber, renseigneur), `lane_id`, `model_actif`, `statut`, `mission_actuelle`.
4. **API Next.js** `/api/sessions` (Z2) : CRUD sessions, list, switch, delete.
5. **API Next.js** `/api/lanes` (Z2) : CRUD lanes, assigner worker à lane.
6. **Composant UI SessionSwitcher** (Z1) : barre en haut pour alterner entre sessions actives.
7. **Composant UI LaneSelector** (Z1) : choisir la lane courante, isoler le contexte.

### Livrable Phase 1
- Plusieurs sessions ouvertes simultanément, basculables depuis l'UI.
- Chaque session appartient à une Lane, contexte isolé.
- Rôles de sub-agents définis et stockés.

---

## PHASE 2 — Skills : Répertoire dédié, traçabilité, ajout/modification (Z4, Z1, Z2)

**Objectif :** Créer un répertoire de skills dédié, pouvoir ajouter/modifier des skills, et tracer quelle skill a été utilisée pour quel message.

### Tâches
1. **Répertoire `/root/hermes-kore-fusion/skills/`** (Z4) : un dossier par skill avec `skill.json` (nom, description, type, couleur, rôle_assigne, dernier_utilisation).
2. **Compétences par défaut** (Z4) : cron_job, deploiement, monitoring, telemetry, config, instruction.
3. **API Next.js** `/api/skills` (Z2) : list, create, update, delete, get_by_id.
4. **Composant UI SkillsManager** (Z1) : liste des skills, formulaire add/edit, suppression.
5. **Traçabilité skill → message** (Z5) : chaque message dans le chat porte un `skill_id` référençant `/root/hermes-kore-fusion/skills/`.
6. **Composant UI MessageWithSkill** (Z1) : bulle de message avec bordure colorée selon la skill, tooltip au survol indiquant le nom de la skill.

### Livrable Phase 2
- Répertoire skills opérationnel, CRUD depuis l'UI.
- Chaque message du chat affiche sa skill via couleur/bordure + tooltip.

---

## PHASE 3 — Chat : Séparer réflexion vs réponse, modèles API, couleurs par modèle (Z1, Z2, Z4)

**Objectif :** Distinguer visuellement les messages de réflexion (interne) des réponses d'instruction (externe), alterner automatiquement les modèles d'API, colorer par modèle.

### Tâches
1. **Typage des messages** (Z2) : `type: 'reflection' | 'instruction' | 'response' | 'system'`.
2. **Composant UI ChatBubble** (Z1) :
   - Réflexion : fond sombre, texte gris, petite bordure左.
   - Réponse instruction : fond clair, texte principal, bordure selon modèle.
   - Réflexion masquable par toggle "Afficher réflexions".
3. **Modèle de données ModèleAPI** (Z4) : `id`, `nom`, `provider`, `couleur`, `quota_par_minute`, `quota_par_jour`, `actif`.
4. **Alternance automatique** (Z2) : logique qui choisit le modèle suivant selon quotas restants et modèle actif du sub-agent.
5. **Code couleur par modèle** (Z1) : petite bande colorée en haut de chaque message, légende dans un coin du dashboard.
6. **Composant UI ModelLegend** (Z1) : liste des modèles avec leurs couleurs et quotas restants.

### Livrable Phase 3
- Chat avec séparation visuelle réflexion/réponse.
- Alternance automatique des modèles API.
- Chaque message coloré selon le modèle utilisé, légende visible.

---

## PHASE 4 — Monitoring VPS temps réel sans appel IA (Z3, Z2, Z1)

**Objectif :** Afficher CPU, RAM, SWAP, disque en temps réel, fournis par un programme sur le VPS, pas par l'IA.

### Tâches
1. **Worker `vps_monitor_worker.py`** (Z3) : lit `/proc/meminfo`, `/proc/stat`, `df`, `swapon` toutes les 5s, écrit dans `/root/hermes-kore-fusion/data/vps_stats.json`.
2. **API Next.js** `/api/vps/stats` (Z2) : lit le fichier JSON et le renvoie.
3. **Composant UI VPSMonitor** (Z1) : jauges CPU, RAM, SWAP, disque avec %, mises à jour toutes les 5s via polling.
4. **Intégration dans le Monitor tab** (Z1) : remplacer les métriques statiques par les données réelles du worker.

### Livrable Phase 4
- Données VPS temps réel dans l'UI, sans aucun appel IA.

---

## PHASE 5 — Quotas providers et modèle par sub-agent (Z2, Z4, Z1)

**Objectif :** Suivre l'usage des providers (tokens/min, tokens/jour), connaître le modèle actif de chaque sub-agent, légende couleur.

### Tâches
1. **Modèle QuotaProvider** (Z4) : `provider`, `tokens_utilises_min`, `tokens_utilises_jour`, `limite_min`, `limite_jour`, `reset_heure`.
2. **Worker `quota_tracker_worker.py`** (Z3) : lit les logs MCP/bridge.jsonl, incrémente les compteurs, alerte si seuil proche.
3. **API Next.js** `/api/quotas` (Z2) : état des quotas par provider.
4. **Champ `model_actif` sur chaque sub-agent** (Z6) : stocké dans le worker JSON.
5. **Composant UI QuotaPanel** (Z1) : tableau provider, usage %, barre de progression, alerte rouge si > 90%.
6. **Légende couleur modèle** (Z1) : dans le dashboard, tableau modèle → couleur → sub-agents concernés.

### Livrable Phase 5
- Quotas visibles en temps réel, modèle actif par sub-agent, code couleur + légende.

---

## PHASE 6 — Tâches de fond 100% automatiques (Z3, Z2, Z1)

**Objectif :** Catégorie de tâches tournant en fond sans demander de reprise, pré-établies.

### Tâches
1. **Modèle TacheFond** (Z6) : `id`, `nom`, `categorie`, `frequence`, `statut` (auto/manuel), `derniere_execution`, `prochaine_execution`.
2. **Tâches de fond par défaut** (Z4) : rotation logs, vérification santé Kore, backup bridge.jsonl, surveillance swap.
3. **Worker `background_tasks_worker.py`** (Z3) : boucle qui exécute les tâches de fond selon leur fréquence, sans intervention utilisateur.
4. **API Next.js** `/api/background-tasks` (Z2) : list, activer/désactiver, voir historique.
5. **Composant UI BackgroundTasks** (Z1) : liste des tâches de fond, statut, last run, toggle auto/manuel.

### Livrable Phase 6
- Tâches de fond s'exécutent automatiquement, pas de demande de reprise utilisateur.

---

## PHASE 7 — Vue instructions avec statut + Lane (Z1, Z2, Z6)

**Objectif :** Voir toutes les instructions données, leur statut, et les derniers messages de la Lane associée.

### Tâches
1. **Modèle Instruction** (Z6) : `id`, `texte`, `statut` (en_cours, termine, echec, en_attente), `lane_id`, `date_creation`, `derniere_maj`, `worker_assigne`.
2. **API Next.js** `/api/instructions` (Z2) : CRUD, filter par lane, filter par statut.
3. **Composant UI InstructionList** (Z1) : tableau de toutes les instructions avec statut coloré.
4. **Composant UI InstructionDetail** (Z1) : cliquer sur une instruction → voir les derniers messages de sa Lane, workers impliqués, skills utilisées.
5. **Intégration dans le Dashboard principal** (Z1) : zone centrale montrant les instructions actives et leurs lanes.

### Livrable Phase 7
- Vue complète des instructions, statut, et détails de Lane associée.

---

## ORDRE D'EXÉCUTION RECOMMANDÉ

| Phase | Zones impliquées | Durée estimée | Dépendance |
|-------|------------------|---------------|------------|
| 1 | Z4, Z6, Z2 | ~2 jours | Aucune |
| 2 | Z4, Z1, Z2 | ~2 jours | Phase 1 (sessions) |
| 3 | Z1, Z2, Z4 | ~3 jours | Phase 2 (skills) |
| 4 | Z3, Z2, Z1 | ~1 jour | Aucune (indépendant) |
| 5 | Z2, Z4, Z1 | ~2 jours | Phase 3 (modèles) |
| 6 | Z3, Z2, Z1 | ~2 jours | Phase 1 (lanes) |
| 7 | Z1, Z2, Z6 | ~2 jours | Phases 1, 2, 3 |

**Total estimé : ~14 jours de travail.**

---

## FICHIERS CRÉÉS À CE JOUR (à ne pas casser)

- `/root/Kore-OS_WPA-next/` — WPA Next.js (coquille vide, à remplacer par le plan ci-dessus)
- `/root/hermes-kore-fusion/workers/` — 3 workers de traçabilité (traceability, system_monitor, mcp_bridge_monitor)
- `/root/.hermes-kore/logs/bridge.jsonl` — 1365+ entrées traçabilité MCP
- `/root/.hermes-kore/config.yaml` — Hermes 2 avec bloc mcp_servers.kore
- `/root/Kore-OS_TEP/src/server.ts` — Serveur Kore sur 8082, token `$KORE_CORE_TOKEN`

---

## PROCHAINE ÉTAPE IMMÉDIATE

Si vous validez ce plan, je commence par la **Phase 1 (Zones Z4, Z6, Z2)** :
1. Créer `/root/hermes-kore-fusion/data/sessions/`
2. Créer `/root/hermes-kore-fusion/data/lanes/`
3. Créer `/root/hermes-kore-fusion/data/workers/`
4. Implémenter les API Next.js `/api/sessions` et `/api/lanes`
5. Créer le composant `SessionSwitcher` dans le WPA

**Validez-vous ce plan et souhaitez-vous que je commence la Phase 1 maintenant ?**
