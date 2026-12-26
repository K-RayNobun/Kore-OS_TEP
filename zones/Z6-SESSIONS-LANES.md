# ZONE Z6 — Sessions & Lanes (Gestion multi-sessions, isolation contexte, lanes)

**Fichier :** `/root/hermes-kore-fusion/zones/Z6-SESSIONS-LANES.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Z4 (config rôles), Z2 (API CRUD), Z1 (affichage SessionSwitcher, LaneSelector)  
**Statut :** À implémenter

---

## 1. VUE D'ENSEMBLE

La zone Z6 gère le cœur de l'organisation du travail : plusieurs sessions simultanées, des lanes (pistes de travail parallèle) pour isoler les contextes, et l'assignation des workers aux lanes. C'est la zone qui permet à l'utilisateur de basculer entre différentes pistes de travail sans que leurs contextes ne se mélangent.

**Responsabilités de Z6 :**
- Gestion de plusieurs sessions simultanées avec basculement à chaud
- Création et gestion des lanes (pistes de travail parallèle)
- Isolation du contexte par lane (chaque lane a ses propres workers, missions, instructions)
- Assignation des workers (sub-agents) aux lanes
- Définition des rôles de sub-agents (admin, superviseur, worker, cron_jobber, renseigneur)
- Stockage des données sur fichiers JSON sur le VPS (pas de base de données externe)

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Zone | Nature |
|------------|------|--------|
| Répertoire `/root/hermes-kore-fusion/data/` | — | Stockage des sessions, lanes, workers, instructions |
| Fichier de config rôles `/root/hermes-kore-fusion/config/roles.json` | Z4 | Définition des 5 rôles autorisés |
| Fichier de config skills `/root/hermes-kore-fusion/skills/` | Z4 | Référence des skills pour les workers |
| API `/api/sessions`, `/api/lanes`, `/api/workers`, `/api/instructions` | Z2 | Endpoints consommés par Z1 |
| Composant UI `SessionSwitcher`, `LaneSelector` | Z1 | Affichage et basculement |

---

## 3. MODÈLES DE DONNÉES (stockés sur le VPS)

### Session
Fichier : `/root/hermes-kore-fusion/data/sessions/<session-id>.json`

```json
{
  "id": "sess-001",
  "nom": "Session Hiver 2026",
  "lane_id": "lane-winter",
  "token": "$KORE_CORE_TOKEN",
  "statut": "active",
  "cree_le": "2026-11-02T08:00:00Z",
  "derniere_activite": "2026-11-02T08:30:00Z",
  "contexte_isole": true,
  "preferences": {
    "theme": "dark",
    "langue": "fr",
    "afficher_reflexions": false
  }
}
```

### Lane
Fichier : `/root/hermes-kore-fusion/data/lanes/<lane-id>.json`

```json
{
  "id": "lane-winter",
  "nom": "Lane WINTER",
  "couleur": "#ef4444",
  "description": "Travaux d'hiver — traçabilité maximale et logger",
  "workers": ["w-001", "w-003"],
  "instructions": ["inst-001", "inst-005"],
  "statut": "active",
  "cree_le": "2026-11-02T08:00:00Z"
}
```

### Worker (Sub-agent)
Fichier : `/root/hermes-kore-fusion/data/workers/<worker-id>.json`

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
  "derniere_maj": "2026-11-02T08:30:00Z",
  "skills_utilisees": ["skill-config", "skill-monitoring"]
}
```

### Instruction
Fichier : `/root/hermes-kore-fusion/data/instructions/<instruction-id>.json`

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

## 4. RÔLES DE SUB-AGENTS

Les 5 rôles définis par l'utilisateur, avec leurs responsabilités :

| Rôle | Responsabilités | Couleur UI |
|------|-----------------|------------|
| **admin** | Accès complet, gestion configuration, création/suppression sessions et lanes | #ef4444 |
| **superviseur** | Supervision des workers, validation des missions, gestion des lanes | #f59e0b |
| **worker** | Implémente les changements, exécute les tâches concrètes, rapporte les erreurs | #10b981 |
| **cron_jobber** | Gère les tâches planifiées et récurrentes, surveillance automatique | #3b82f6 |
| **renseigneur** | Fournit des informations, recherches, synthèses, documentation | #8b5cf6 |

Chaque worker a exactement un rôle. Le rôle détermine les actions autorisées dans le système.

---

## 5. CONCEPT DE LANE

Une **Lane** est une piste de travail parallèle dédiée à l'exécution de plusieurs tâches sans que leurs contextes ne se mélangent ou ne se confondent.

**Règles des lanes :**
1. Chaque lane a un nom, une couleur d'identification, et une liste de workers assignés.
2. Un worker appartient à une seule lane à un moment donné.
3. Une instruction appartient à une seule lane.
4. Le contexte d'une lane (messages, workers, missions, instructions) est isolé des autres lanes.
5. L'utilisateur peut basculer entre les lanes à chaud depuis l'UI.
6. Une lane peut avoir plusieurs workers à son service.
7. Les messages de chat dans une lane ne sont pas visibles dans une autre lane (isolation de contexte).

**Lanes par défaut suggérées :**
| ID | Nom | Couleur | Usage |
|----|-----|---------|-------|
| lane-winter | Lane WINTER | #ef4444 | Travaux d'hiver — traçabilité, logger, contrat domiciliation |
| lane-summer | Lane SUMMER | #10b981 | Travaux d'été — modifications WPA, déploiement, interface Hermes |

---

## 6. PHASES D'IMPLÉMENTATION

### PHASE Z6.1 — Structure de répertoires et stockage

**Objectif :** Créer la structure de fichiers JSON pour sessions, lanes, workers, instructions.

**Tâches :**
1. Créer `/root/hermes-kore-fusion/data/sessions/`
2. Créer `/root/hermes-kore-fusion/data/lanes/`
3. Créer `/root/hermes-kore-fusion/data/workers/`
4. Créer `/root/hermes-kore-fusion/data/instructions/`
5. Créer les lanes par défaut : `lane-winter` et `lane-summer`
6. Créer les workers par défaut (au moins un par rôle) assignés aux lanes

**Fichiers créés :**
- `/root/hermes-kore-fusion/data/sessions/` (répertoire)
- `/root/hermes-kore-fusion/data/lanes/` (répertoire)
- `/root/hermes-kore-fusion/data/workers/` (répertoire)
- `/root/hermes-kore-fusion/data/instructions/` (répertoire)
- `/root/hermes-kore-fusion/data/lanes/lane-winter.json`
- `/root/hermes-kore-fusion/data/lanes/lane-summer.json`
- `/root/hermes-kore-fusion/data/workers/w-001.json` (admin, lane-winter)
- `/root/hermes-kore-fusion/data/workers/w-002.json` (worker, lane-winter)
- `/root/hermes-kore-fusion/data/workers/w-003.json` (cron_jobber, lane-summer)

**Cas limites :**
- Répertoire déjà existant : ne pas écraser, ajouter seulement.
- Fichier JSON corrompu : logger l'erreur dans bridge.jsonl et ignorer le fichier.

**Preuves attendues :**
- Les 2 lanes par défaut existent avec leurs couleurs.
- Au moins 3 workers existent avec des rôles différents.

---

### PHASE Z6.2 — API Sessions (Z2 implémente, Z6 définit les données)

**Objectif :** Définir le contrat de données pour les sessions et valider que Z2 implémente correctement.

**Tâches :**
1. Définir le schéma JSON de session (voir section 3).
2. Définir les règles de validation : nom obligatoire, lane_id doit exister, statut parmi {active, inactive, archived}.
3. Définir le comportement de basculement de session : changer `derniere_activite`, isoler le contexte.
4. Valider que Z2 expose les endpoints `/api/sessions` (GET, POST, DELETE) et `/api/sessions/:id` (GET, PUT, DELETE).

**Livrable :** Schéma de session documenté et validé contre l'implémentation Z2.

---

### PHASE Z6.3 — API Lanes (Z2 implémente, Z6 définit les données)

**Objectif :** Définir le contrat de données pour les lanes et valider que Z2 implémente correctement.

**Tâches :**
1. Définir le schéma JSON de lane (voir section 3).
2. Définir les règles de validation : nom obligatoire, couleur au format hexadécimal, workers et instructions sont des références d'IDs.
3. Définir le comportement de suppression : une lane avec workers actifs ne peut pas être supprimée sans les réassigner d'abord.
4. Valider que Z2 expose les endpoints `/api/lanes` (GET, POST) et `/api/lanes/:id` (GET, PUT, DELETE).

**Livrable :** Schéma de lane documenté et validé contre l'implémentation Z2.

---

### PHASE Z6.4 — API Workers et Rôles (Z2 implémente, Z6 définit les données)

**Objectif :** Définir le contrat de données pour les workers et les rôles.

**Tâches :**
1. Définir le schéma JSON de worker (voir section 3).
2. Définir les 5 rôles autorisés avec leurs couleurs (voir section 4).
3. Définir le statut autorisé parmi : RUNNING, QUEUED, IDLE, PAUSED.
4. Définir le champ `narration_finalite` : texte libre décrivant ce que le worker accomplit (ex: "Ce worker travaille pour rendre possible le remplissage de formulaire avec options X1, X2, ce qui va maintenant faire encore que l'utilisateur va agir exactement comme suit...").
5. Valider que Z2 expose les endpoints `/api/workers` (GET, POST) et `/api/workers/:id` (GET, PUT, DELETE).

**Livrable :** Schéma de worker documenté et validé contre l'implémentation Z2.

---

### PHASE Z6.5 — API Instructions et Statut (Z2 implémente, Z6 définit les données)

**Objectif :** Définir le contrat de données pour les instructions.

**Tâches :**
1. Définir le schéma JSON d'instruction (voir section 3).
2. Définir les statuts autorisés : en_cours, terminé, échec, en_attente.
3. Définir le lien instruction → lane (chaque instruction appartient à une lane).
4. Définir le champ `messages_lane` : liste des IDs de messages de chat de la lane associée.
5. Valider que Z2 expose les endpoints `/api/instructions` (GET, POST) et `/api/instructions/:id` (GET, PUT, DELETE).

**Livrable :** Schéma d'instruction documenté et validé contre l'implémentation Z2.

---

### PHASE Z6.6 — Isolation de contexte par lane

**Objectif :** S'assurer que le basculement de lane isole véritablement les contextes.

**Tâches :**
1. Définir la logique de filtrage : quand une lane est sélectionnée, seuls les workers, missions et instructions de cette lane sont affichés.
2. Définir le comportement de création d'instruction : l'instruction est créée dans la lane courante.
3. Définir le comportement de création de worker : le worker est assigné à la lane courante.
4. Valider que le composant `LaneSelector` (Z1) filtre correctement les données affichées.

**Cas limites :**
- Basculer vers une lane vide : affichage "Aucun worker dans cette lane".
- Créer un worker sans lane sélectionnée : erreur "Veuillez sélectionner une lane".

**Preuves attendues :**
- Basculer de lane-winter à lane-summer change la liste des workers affichés.
- Créer une instruction dans lane-winter ne l'affiche pas quand lane-summer est sélectionnée.

---

### PHASE Z6.7 — Dashboard Principal (instructions + lanes)

**Objectif :** Créer la vue centrale qui présente toutes les instructions avec leur statut et les derniers messages de leur Lane.

**Tâches :**
1. Définir la structure du dashboard principal :
   - Gauche : liste des instructions avec statut coloré (en_cours = bleu, terminé = vert, échec = rouge, en_attente = orange)
   - Centre : détails de l'instruction sélectionnée (texte, worker assigné, narration)
   - Droite : derniers messages de la Lane de l'instruction avec skills utilisées et couleurs par modèle
2. Définir le comportement de clic sur une instruction : ouvrir le panneau détail avec les messages de la Lane.
3. Valider que Z1 implémente ce dashboard dans `components/DashboardPrincipal.tsx`.

**Livrable :** Dashboard fonctionnel avec instructions, statuts, et vue Lane.

---

## 7. CONTRATS D'INTERFACE (avec Z1, Z2, Z4)

### Avec Z1 (Frontend)
| Donnée | Composant Z1 |
|--------|--------------|
| Liste des sessions | SessionSwitcher |
| Liste des lanes | LaneSelector |
| Liste des workers avec rôles | FleetBoard, WorkerCard |
| Liste des instructions avec statut | InstructionList, DashboardPrincipal |
| Détails d'instruction + messages de lane | InstructionDetail |

### Avec Z2 (Backend)
| Endpoint | Données Z6 |
|----------|------------|
| `/api/sessions` | CRUD sessions |
| `/api/lanes` | CRUD lanes |
| `/api/workers` | CRUD workers avec rôles |
| `/api/instructions` | CRUD instructions avec statut et lane |

### Avec Z4 (Config)
| Fichier | Données Z6 |
|---------|------------|
| `/root/hermes-kore-fusion/config/roles.json` | Définition des 5 rôles et couleurs |
| `/root/hermes-kore-fusion/data/workers/*.json` | Stockage des workers (assignés à des lanes) |

---

## 8. DÉCISIONS VERROUILLÉES

- Plusieurs sessions simultanées avec basculement à chaud.
- Lanes pour travail parallèle sans mélange de contexte.
- Un worker appartient à une seule lane à un moment donné.
- Une instruction appartient à une seule lane.
- 5 rôles figés : admin, superviseur, worker, cron_jobber, renseigneur.
- Stockage en fichiers JSON sur le VPS (pas de base de données externe).
- Isolation de contexte : messages, workers, missions, instructions d'une lane ne sont pas visibles dans une autre.

---

## 9. POINTS EN SUSPENS

Aucun — toutes les exigences de Z6 sont couvertes par les 12 points de l'utilisateur.

---

**Toutes les zones sont maintenant documentées :**
- Z1 : `/root/hermes-kore-fusion/zones/Z1-FRONTEND-UI.md`
- Z2 : `/root/hermes-kore-fusion/zones/Z2-BACKEND-API.md`
- Z3 : `/root/hermes-kore-fusion/zones/Z3-WORKERS-FOND.md`
- Z4 : `/root/hermes-kore-fusion/zones/Z4-CONFIG-SKILLS.md`
- Z5 : `/root/hermes-kore-fusion/zones/Z5-TRACEABILITY-LOGS.md`
- Z6 : `/root/hermes-kore-fusion/zones/Z6-SESSIONS-LANES.md`

**Plan global :** `/root/hermes-kore-fusion/PLAN-IMPLÉMENTATION.md` (et PDF)
