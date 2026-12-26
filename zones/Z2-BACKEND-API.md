# ZONE Z2 — Backend API (Next.js Routes + Logique Métier)

**Fichier :** `/root/hermes-kore-fusion/zones/Z2-BACKEND-API.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Z4 (skills/config), Z6 (sessions/lanes/workers), Z3 (workers de fond), Z5 (logs/traçabilité)  
**Statut :** À implémenter

---

## 1. VUE D'ENSEMBLE

Le Backend API expose les routes Next.js (App Router, `app/api/`) qui servent le frontend Z1. Il fait le pont entre l'interface utilisateur, le serveur Kore (port 8082 via pont MCP), et les fichiers de données stockés sur le VPS (sessions, lanes, workers, skills, quotas, instructions).

**Responsabilités de Z2 :**
- Routes API REST pour sessions, lanes, workers, missions, skills, quotas, instructions, VPS stats
- Authentification simplifiée (pas de vérification de token Kore côté backend, le frontend gère)
- Pont vers Kore via MCP (réutilisation du proxy existant sur `/root/.hermes-kore/logs/mcp_proxy.py`)
- Gestion des fichiers JSON de données sur le VPS (pas de base de données externe)
- Intégration avec les workers de fond Z3 (lecture des fichiers produits par les workers)
- Logs de traçabilité vers bridge.jsonl (Z5)

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Zone | Nature |
|------------|------|--------|
| Fichiers de données sessions/lanes/workers | Z6 | Stockés sur le VPS, lus/écrits par Z2 |
| Répertoire skills/ | Z4 | Fichiers skill.json lus par Z2 |
| Worker vps_monitor_worker.py | Z3 | Produit `/root/hermes-kore-fusion/data/vps_stats.json` |
| Worker quota_tracker_worker.py | Z3 | Produit les données de quotas |
| Fichier bridge.jsonl | Z5 | Destination des logs de traçabilité |
| Serveur Kore (port 8082) | — | Source des données telemetry, budget, schedules via MCP |
| Token `$KORE_CORE_TOKEN` | Z4 | Header `X-Kore-Core-Token` pour appels Kore |

---

## 3. MODÈLES DE DONNÉES (partagés Z2/Z4/Z6)

### Session
```json
{
  "id": "sess-001",
  "nom": "Session Hiver 2026",
  "lane_id": "lane-winter",
  "token": "$KORE_CORE_TOKEN",
  "statut": "active",
  "cree_le": "2026-11-02T08:00:00Z",
  "derniere_activite": "2026-11-02T08:30:00Z",
  "contexte_isole": true
}
```

### Lane
```json
{
  "id": "lane-winter",
  "nom": "Lane WINTER",
  "couleur": "#ef4444",
  "workers": ["w-001", "w-003"],
  "instructions": ["inst-001", "inst-005"],
  "statut": "active"
}
```

### Worker (Sub-agent)
```json
{
  "id": "w-001",
  "nom": "Worker Admin Principal",
  "role": "admin",
  "lane_id": "lane-winter",
  "model_actif": "gpt-oss-120b",
  "statut": "RUNNING",
  "mission_id": "m-101",
  "narration_finalite": "Garantir que la communication Hermes → Kore reste traçable et sans perte de message.",
  "derniere_maj": "2026-11-02T08:30:00Z"
}
```

Rôles autorisés : `admin`, `superviseur`, `worker`, `cron_jobber`, `renseigneur`

### Skill
```json
{
  "id": "skill-cron",
  "nom": "Cron Job Supervisor",
  "type": "cron_job",
  "couleur": "#3b82f6",
  "role_assigne": "cron_jobber",
  "derniere_utilisation": "2026-11-02T08:15:00Z",
  "description": "Supervise les tâches planifiées toutes les 10 minutes"
}
```

### Quota Provider
```json
{
  "provider": "nvidia",
  "tokens_utilises_min": 45,
  "tokens_utilises_jour": 12500,
  "limite_min": 60,
  "limite_jour": 50000,
  "reset_heure_jour": "00:00"
}
```

### Instruction
```json
{
  "id": "inst-001",
  "texte": "Mettre à jour la logique de template contrat domiciliation",
  "statut": "en_cours",
  "lane_id": "lane-winter",
  "date_creation": "2026-11-02T07:00:00Z",
  "derniere_maj": "2026-11-02T08:00:00Z",
  "worker_assigné": "w-002",
  "messages_lane": ["msg-001", "msg-003"]
}
```

---

## 4. PHASES D'IMPLÉMENTATION

### PHASE Z2.1 — Sessions et Lanes (CRUD)

**Objectif :** Créer les routes API pour gérer les sessions et les lanes, avec stockage sur fichiers JSON.

**Tâches :**
1. **`app/api/sessions/route.ts`** — GET (lister toutes les sessions), POST (créer une session), DELETE `:id` (supprimer une session). Stockage dans `/root/hermes-kore-fusion/data/sessions/`.
2. **`app/api/lanes/route.ts`** — GET (lister toutes les lanes), POST (créer une lane). Stockage dans `/root/hermes-kore-fusion/data/lanes/`.
3. **`app/api/sessions/[id]/route.ts`** — GET (détail d'une session), PUT (modifier une session), DELETE (supprimer).
4. **`app/api/lanes/[id]/route.ts`** — GET (détail), PUT (modifier), DELETE (supprimer une lane et ses workers associés).
5. **Middleware d'authentification** — Vérification simplifiée du header `X-Kore-Core-Token` (toute valeur non vide acceptée, conformément à la demande utilisateur).
6. **Écriture dans bridge.jsonl** — Chaque opération CRUD génère une entrée de traçabilité avec `trace_id`.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/sessions/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/sessions/[id]/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/lanes/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/lanes/[id]/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/lib/data-store.ts` (nouveau — utilitaire lecture/écriture JSON sur le VPS)

**Cas limites :**
- Session avec lane inexistante : création refusée avec erreur 400.
- Lane avec workers actifs : suppression refusée avec message "Lane contient des workers actifs".
- Fichier JSON corrompu : retourne une erreur 500 avec détail.

**Preuves attendues :**
- Créer une session via POST返回 l'objet session avec id généré.
- Lister les sessions retourne toutes les sessions créées.
- Supprimer une lane avec workers retourne une erreur explicite.

---

### PHASE Z2.2 — Workers et Missions

**Objectif :** Routes pour les workers (sub-agents) et les missions, avec intégration des données Z6.

**Tâches :**
1. **`app/api/workers/route.ts`** — GET (lister tous les workers, filtre optionnel par lane_id), POST (créer un worker). Stockage dans `/root/hermes-kore-fusion/data/workers/`.
2. **`app/api/workers/[id]/route.ts`** — GET (détail), PUT (modifier rôle, statut, model_actif, narration_finalite), DELETE.
3. **`app/api/missions/route.ts`** — GET (lister les missions, filtre optionnel par statut ou worker_id), POST (créer une mission).
4. **`app/api/missions/[id]/route.ts`** — GET (détail), PUT (modifier statut, progression, worker_assigné).
5. **Intégration avec Z6** : les workers sont créés avec un rôle parmi : admin, superviseur, worker, cron_jobber, renseigneur.
6. **Narration de finalité** : champ texte libre décrivant ce que le worker accomplit (ex: "Ce worker travaille pour rendre possible le remplissage de formulaire avec options X1, X2...").

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/workers/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/workers/[id]/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/missions/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/missions/[id]/route.ts` (nouveau)

**Cas limites :**
- Worker avec role invalide : rejet avec liste des rôles autorisés.
- Mission sans worker assigné : statut par défaut "en_attente".

**Preuves attendues :**
- Créer un worker avec rôle "superviseur" et le voir apparaître dans la liste.
- Modifier la narration_finalité d'un worker et la récupérer via GET.

---

### PHASE Z2.3 — VPS Stats et Telemetry (sans appel IA)

**Objectif :** Exposer les données temps réel du VPS (CPU, RAM, SWAP, disque) produites par le worker Z3, et les données telemetry de Kore.

**Tâches :**
1. **`app/api/vps/stats/route.ts`** — GET : lit le fichier `/root/hermes-kore-fusion/data/vps_stats.json` produit par le worker `vps_monitor_worker.py` (Z3). Retourne {cpu_pct, ram_used_mb, ram_total_mb, swap_pct, disk_pct, timestamp}.
2. **`app/api/telemetry/route.ts`** — GET : proxifie l'appel vers Kore sur `http://206.72.195.234:8082/api/v1/telemetry` avec le header `X-Kore-Core-Token: $KORE_CORE_TOKEN`. Retourne les données brutes de Kore.
3. **`app/api/telemetry/verify/route.ts`** — POST : endpoint de vérification simplifiée (toujours 200 OK si token présent, conformément à la demande utilisateur "tout ce qui est entré passe du moment que les champs ont des valeurs").

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/vps/stats/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/telemetry/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/telemetry/verify/route.ts` (nouveau)

**Cas limites :**
- Fichier vps_stats.json absent : retourne des valeurs par défaut (—) et log dans bridge.jsonl.
- Kore indisponible : retourne 503 avec message "Serveur Kore indisponible".

**Preuves attendues :**
- GET /api/vps/stats retourne des % réels du VPS.
- GET /api/telemetry retourne les données Kore (cpu, ramUsed, ramTotal, etc.).

---

### PHASE Z2.4 — Skills (CRUD)

**Objectif :** Gérer les skills depuis le répertoire dédié `/root/hermes-kore-fusion/skills/`.

**Tâches :**
1. **`app/api/skills/route.ts`** — GET (lister toutes les skills), POST (créer une skill — écrit un fichier skill.json dans le répertoire).
2. **`app/api/skills/[id]/route.ts`** — GET (détail), PUT (modifier nom, type, couleur, rôle_assigné), DELETE (supprimer le fichier skill.json).
3. **Chargement des skills par défaut** — Au premier démarrage, créer les skills par défaut : cron_job, deploiement, monitoring, telemetry, config, instruction.
4. **Association skill → message** : chaque skill a un `id` qui peut être référencé dans les messages de chat (Z1).

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/skills/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/skills/[id]/route.ts` (nouveau)
- `/root/hermes-kore-fusion/skills/` (répertoire avec skills par défaut)

**Skills par défaut à créer :**
- `skill-cron` — type: cron_job, couleur: #3b82f6, rôle: cron_jobber
- `skill-deploiement` — type: deploiement, couleur: #10b981, rôle: worker
- `skill-monitoring` — type: monitoring, couleur: #f59e0b, rôle: superviseur
- `skill-telemetry` — type: telemetry, couleur: #8b5cf6, rôle: renseigneur
- `skill-config` — type: config, couleur: #ef4444, rôle: admin
- `skill-instruction` — type: instruction, couleur: #06b6d4, rôle: worker

**Cas limites :**
- Skill avec id existant : PUT met à jour, POST retourne 409 (conflit).
- Suppression d'une skill référencée par des messages : avertissement mais suppression autorisée (les messages gardent l'id mais la skill est affichée comme "supprimée").

**Preuves attendues :**
- GET /api/skills retourne les 6 skills par défaut.
- POST /api/skills crée un nouveau fichier skill.json.
- Modification d'une skill est persistée dans le fichier JSON.

---

### PHASE Z2.5 — Quotas Providers et Modèles

**Objectif :** Exposer les quotas des providers (tokens/min, tokens/jour) et le modèle actif par sub-agent.

**Tâches :**
1. **`app/api/quotas/route.ts`** — GET : lit les données de quotas produites par le worker `quota_tracker_worker.py` (Z3) ou par un fichier de config. Retourne la liste des providers avec leurs compteurs.
2. **`app/api/models/route.ts`** — GET : liste des modèles IA disponibles avec leur couleur, leur provider, et les sub-agents qui les utilisent.
3. **Intégration avec le worker Z3** : le worker quota_tracker lit bridge.jsonl et incrémente les compteurs par provider.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/quotas/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/models/route.ts` (nouveau)
- `/root/hermes-kore-fusion/config/quotas.json` (nouveau — config initiale des quotas)

**Configuration initiale des quotas :**
```json
{
  "providers": [
    { "id": "nvidia", "nom": "NVIDIA NIM", "couleur": "#76b900", "limite_min": 60, "limite_jour": 50000 },
    { "id": "deepseek", "nom": "DeepSeek", "couleur": "#ff6b35", "limite_min": 100, "limite_jour": 100000 }
  ]
}
```

**Cas limites :**
- Quota à 0 : affichage "Quota non configuré".
- Provider inconnu : ignoré.

**Preuves attendues :**
- GET /api/quotas retourne la liste des providers avec leurs limites et utilisations.
- Chaque provider a une couleur associée pour l'affichage UI.

---

### PHASE Z2.6 — Instructions et Statut

**Objectif :** Gérer les instructions données par l'utilisateur, leur statut, et leur association aux lanes.

**Tâches :**
1. **`app/api/instructions/route.ts`** — GET (lister toutes les instructions, filtre optionnel par lane_id ou statut), POST (créer une instruction).
2. **`app/api/instructions/[id]/route.ts`** — GET (détail avec messages de la Lane associée), PUT (modifier statut, worker_assigné, dernière_maj), DELETE.
3. **Liaison instruction → lane** : chaque instruction appartient à une lane, et les derniers messages de cette lane sont inclus dans le détail.
4. **Statuts autorisés** : `en_cours`, `terminé`, `échec`, `en_attente`.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/instructions/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/instructions/[id]/route.ts` (nouveau)
- `/root/hermes-kore-fusion/data/instructions/` (nouveau — répertoire de stockage)

**Cas limites :**
- Instruction avec lane_id inexistant : création refusée.
- Statut invalide : rejet avec liste des statuts autorisés.

**Preuves attendues :**
- Créer une instruction avec statut "en_cours" et la voir dans la liste.
- Changer le statut en "terminé" et voir la mise à jour reflétée.

---

### PHASE Z2.7 — Tâches de Fond Automatiques (Déclenchement)

**Objectif :** Endpoints pour activer/désactiver les tâches de fond et consulter leur historique.

**Tâches :**
1. **`app/api/background-tasks/route.ts`** — GET (lister les tâches de fond avec statut), POST (activer/désactiver une tâche).
2. **`app/api/background-tasks/:id/run/route.ts`** — POST (forcer l'exécution immédiate d'une tâche de fond).
3. **Intégration avec Z3** : le worker `background_tasks_worker.py` lit la configuration et exécute les tâches selon leur fréquence.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/background-tasks/route.ts` (nouveau)
- `/root/Kore-OS_WPA-next/app/api/background-tasks/[id]/run/route.ts` (nouveau)
- `/root/hermes-kore-fusion/config/background-tasks.json` (nouveau — config des tâches de fond)

**Tâches de fond par défaut :**
- `rotation-logs` — toutes les 10 minutes
- `verification-sante-kore` — toutes les 5 minutes
- `backup-bridge-jsonl` — toutes les 30 minutes
- `surveillance-swap` — toutes les 2 minutes

**Cas limites :**
- Tâche déjà en cours : exécution forcée ignorée avec message "Tâche déjà en cours".
- Tâche désactivée : ne s'exécute pas même si l'heure est venue.

**Preuves attendues :**
- GET /api/background-tasks retourne la liste avec statut actif/inactif.
- POST /api/background-tasks/:id/run déclenche l'exécution et log dans bridge.jsonl.

---

## 5. CONTRATS D'INTERFACE (avec Z1, Z3, Z4, Z5, Z6)

### Avec Z1 (Frontend)
Tous les endpoints ci-dessus sont consommés par Z1 via `lib/api.ts`.

### Avec Z3 (Workers de fond)
| Worker | Fichier produit | Lu par Z2 |
|--------|----------------|-----------|
| vps_monitor_worker.py | `/root/hermes-kore-fusion/data/vps_stats.json` | `/api/vps/stats` |
| quota_tracker_worker.py | `/root/hermes-kore-fusion/data/quotas.json` | `/api/quotas` |
| background_tasks_worker.py | `/root/hermes-kore-fusion/data/background-tasks-history.json` | `/api/background-tasks` |

### Avec Z4 (Config/Skills)
| Fichier | Lu par Z2 |
|---------|-----------|
| `/root/hermes-kore-fusion/skills/*.json` | `/api/skills` |
| `/root/hermes-kore-fusion/config/quotas.json` | `/api/quotas` |
| `/root/hermes-kore-fusion/config/background-tasks.json` | `/api/background-tasks` |

### Avec Z5 (Logs)
Chaque mutation (POST, PUT, DELETE) sur n'importe quel endpoint doit écrire une entrée dans `/root/.hermes-kore/logs/bridge.jsonl` avec :
- `trace_id` unique
- `timestamp`
- `direction` : "system_to_worker" ou "worker_to_system"
- `type` : "api_call", "data_change", "error"
- `source` : nom de l'endpoint
- `raw` : résumé de l'opération

### Avec Z6 (Sessions/Lanes/Workers)
Les données sessions, lanes, workers, instructions sont stockées dans les répertoires Z6 et lus par Z2.

---

## 6. DÉCISIONS VERROUILLÉES

- Pas de base de données externe : tout est stocké en fichiers JSON sur le VPS.
- Authentification simplifiée : tout token non vide est accepté (pas d'appel verifyToken vers Kore).
- Header `X-Kore-Core-Token` injecté automatiquement pour les appels vers Kore.
- Traçabilité obligatoire : chaque opération API génère une entrée bridge.jsonl.
- Rôles de sub-agents figés : admin, superviseur, worker, cron_jobber, renseigneur.
- Statuts d'instruction figés : en_cours, terminé, échec, en_attente.

---

## 7. POINTS EN SUSPENS

Aucun — toutes les exigences de Z2 sont couvertes par les 12 points de l'utilisateur et les zones dépendantes.

---

**Prochaine zone :** Z3 (Workers de fond) — voir `/root/hermes-kore-fusion/zones/Z3-WORKERS-FOND.md`
