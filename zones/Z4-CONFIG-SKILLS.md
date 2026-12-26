# ZONE Z4 — Configuration & Skills (Répertoire dédié, Modèles, Rôles)

**Fichier :** `/root/hermes-kore-fusion/zones/Z4-CONFIG-SKILLS.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Aucune (zone source de configuration pour Z1, Z2, Z3)  
**Statut :** À implémenter

---

## 1. VUE D'ENSEMBLE

La zone Z4 centralise toute la configuration statique et dynamique du système fusion Hermes+Kore : le répertoire de skills dédié, les fichiers de configuration des quotas, des tâches de fond, des modèles IA, et la définition des rôles de sub-agents.

**Responsabilités de Z4 :**
- Créer et maintenir le répertoire `/root/hermes-kore-fusion/skills/` avec un fichier skill.json par skill
- Définir les compétences par défaut (cron_job, deploiement, monitoring, telemetry, config, instruction)
- Configurer les quotas des providers (tokens/min, tokens/jour, couleurs par modèle)
- Définir les rôles de sub-agents (admin, superviseur, worker, cron_jobber, renseigneur)
- Configurer les tâches de fond automatiques
- Stocker le token Kore (`$KORE_CORE_TOKEN`) et les paramètres de connexion
- Fournir les données de référence pour Z1 (affichage skills, légendes modèles) et Z2 (endpoints skills/quotas/models)

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Nature |
|------------|--------|
| Répertoire `/root/hermes-kore-fusion/` | Racine du projet fusion |
| Répertoire `/root/.hermes-kore/` | Config Hermes 2 existante |
| Token `$KORE_CORE_TOKEN` | Valeur de `KORE_CORE_TOKEN` dans `/root/Kore-OS_TEP/.env` |
| Serveur Kore sur 8082 | Cible des connexions |

---

## 3. MODÈLES DE DONNÉES

### Skill (fichier skill.json)
Stocké dans `/root/hermes-kore-fusion/skills/<skill-id>/skill.json` :

```json
{
  "id": "skill-cron",
  "nom": "Cron Job Supervisor",
  "type": "cron_job",
  "couleur": "#3b82f6",
  "role_assigne": "cron_jobber",
  "description": "Supervise les tâches planifiées toutes les 10 minutes",
  "derniere_utilisation": null,
  "actif": true,
  "date_creation": "2026-11-02T08:00:00Z"
}
```

Types de skills autorisés : `cron_job`, `deploiement`, `monitoring`, `telemetry`, `config`, `instruction`

### Config Quotas (`/root/hermes-kore-fusion/config/quotas.json`)

```json
{
  "providers": [
    {
      "id": "nvidia",
      "nom": "NVIDIA NIM",
      "couleur": "#76b900",
      "limite_min": 60,
      "limite_jour": 50000,
      "modeles": ["gpt-oss-120b", "nemotron-3.5-super-vl-120b-a12b"]
    },
    {
      "id": "deepseek",
      "nom": "DeepSeek",
      "couleur": "#ff6b35",
      "limite_min": 100,
      "limite_jour": 100000,
      "modeles": ["deepseek-v4.1-flash"]
    }
  ]
}
```

### Config Tâches de Fond (`/root/hermes-kore-fusion/config/background-tasks.json`)

```json
{
  "tâches": [
    {
      "id": "rotation-logs",
      "nom": "Rotation des logs bridge.jsonl",
      "frequence_min": 10,
      "actif": true,
      "commande": "rotate"
    },
    {
      "id": "verification-sante-kore",
      "nom": "Vérification santé Kore",
      "frequence_min": 5,
      "actif": true,
      "commande": "health_check"
    },
    {
      "id": "backup-bridge-jsonl",
      "nom": "Backup bridge.jsonl",
      "frequence_min": 30,
      "actif": true,
      "commande": "backup"
    },
    {
      "id": "surveillance-swap",
      "nom": "Surveillance swap",
      "frequence_min": 2,
      "actif": true,
      "commande": "check_swap"
    }
  ]
}
```

### Config Connexion Kore (`/root/hermes-kore-fusion/config/kore-connection.json`)

```json
{
  "gateway_url": "http://206.72.195.234:8082",
  "token": "$KORE_CORE_TOKEN",
  "port": 8082,
  "protocole": "http"
}
```

---

## 4. SKILLS PAR DÉFAUT À CRÉER

Chaque skill a son propre répertoire avec un fichier `skill.json` et éventuellement un fichier `description.md`.

| ID | Nom | Type | Couleur | Rôle assigné | Description |
|----|-----|------|---------|--------------|-------------|
| skill-cron | Cron Job Supervisor | cron_job | #3b82f6 | cron_jobber | Supervise les tâches planifiées toutes les 10 minutes |
| skill-deploiement | Déploiement | deploiement | #10b981 | worker | Déploie des applications et services sur le VPS |
| skill-monitoring | Monitoring | monitoring | #f59e0b | superviseur | Surveille la santé du système et des services |
| skill-telemetry | Telemetry | telemetry | #8b5cf6 | renseigneur | Collecte et diffuse les métriques système |
| skill-config | Configuration | config | #ef4444 | admin | Gère la configuration système et des skills |
| skill-instruction | Instruction | instruction | #06b6d4 | worker | Traite les instructions utilisateur et les missions |

---

## 5. RÔLES DE SUB-AGENTS

Les 5 rôles définis par l'utilisateur :

| Rôle | Description | Couleur suggérée |
|------|-------------|------------------|
| admin | Administrateur système, accès complet | #ef4444 (rouge) |
| superviseur | Supervise les workers et les lanes | #f59e0b (amber) |
| worker | Implémente les changements, exécute les tâches | #10b981 (emerald) |
| cron_jobber | Gère les tâches planifiées et récurrentes | #3b82f6 (blue) |
| renseigneur | Fournit des informations, recherches, synthèses | #8b5cf6 (violet) |

---

## 6. PHASES D'IMPLÉMENTATION

### PHASE Z4.1 — Créer la structure de répertoires

**Tâches :**
1. Créer `/root/hermes-kore-fusion/skills/`
2. Créer `/root/hermes-kore-fusion/skills/<skill-id>/` pour chacune des 6 skills par défaut
3. Créer `/root/hermes-kore-fusion/config/`
4. Créer `/root/hermes-kore-fusion/data/` (sous-répertoires sessions/, lanes/, workers/, instructions/)

**Fichiers créés :**
- `/root/hermes-kore-fusion/skills/skill-cron/skill.json`
- `/root/hermes-kore-fusion/skills/skill-deploiement/skill.json`
- `/root/hermes-kore-fusion/skills/skill-monitoring/skill.json`
- `/root/hermes-kore-fusion/skills/skill-telemetry/skill.json`
- `/root/hermes-kore-fusion/skills/skill-config/skill.json`
- `/root/hermes-kore-fusion/skills/skill-instruction/skill.json`
- `/root/hermes-kore-fusion/config/quotas.json`
- `/root/hermes-kore-fusion/config/background-tasks.json`
- `/root/hermes-kore-fusion/config/kore-connection.json`

---

### PHASE Z4.2 — Définir les rôles et couleurs

**Tâches :**
1. Documenter les 5 rôles de sub-agents dans un fichier de référence
2. Assigner une couleur à chaque rôle pour l'affichage UI (Z1)
3. Créer le mapping rôle → couleur dans un fichier de config partagé

**Fichier créé :**
- `/root/hermes-kore-fusion/config/roles.json`

```json
{
  "roles": [
    { "id": "admin", "nom": "Administrateur", "couleur": "#ef4444" },
    { "id": "superviseur", "nom": "Superviseur/Manager", "couleur": "#f59e0b" },
    { "id": "worker", "nom": "Worker/Implémenteur", "couleur": "#10b981" },
    { "id": "cron_jobber", "nom": "Cron Jobber", "couleur": "#3b82f6" },
    { "id": "renseigneur", "nom": "Renseigneur", "couleur": "#8b5cf6" }
  ]
}
```

---

### PHASE Z4.3 — Configurer les quotas et modèles

**Tâches :**
1. Définir les providers avec leurs limites (tokens/min, tokens/jour)
2. Assigner une couleur à chaque modèle IA pour l'affichage dans les bulles de chat
3. Lier chaque modèle à ses sub-agents utilisateurs

**Fichier créé/modifié :**
- `/root/hermes-kore-fusion/config/quotas.json` (voir section 3)

---

### PHASE Z4.4 — Configurer les tâches de fond

**Tâches :**
1. Définir les 4 tâches de fond par défaut avec leurs fréquences
2. Marquer toutes comme "actif" (exécution automatique)
3. Créer le fichier de config pour le worker background_tasks_worker.py (Z3)

**Fichier créé :**
- `/root/hermes-kore-fusion/config/background-tasks.json` (voir section 3)

---

### PHASE Z4.5 — Stocker la connexion Kore

**Tâches :**
1. Lire le token `$KORE_CORE_TOKEN` depuis `/root/Kore-OS_TEP/.env`
2. Créer le fichier de config de connexion Kore
3. S'assurer que Z2 et Z3 peuvent lire ce fichier

**Fichier créé :**
- `/root/hermes-kore-fusion/config/kore-connection.json` (voir section 3)

---

## 7. CONTRATS D'INTERFACE (avec Z1, Z2, Z3)

### Avec Z1 (Frontend)
| Donnée | Utilisé par |
|--------|-------------|
| Skills (liste, couleurs, rôles) | SkillsManager, ModelLegend, MessageWithSkill |
| Rôles (couleurs) | WorkerCard, FleetBoard (badge de rôle) |
| Modèles (couleurs, quotas) | ModelLegend, ChatBubble (bandeau de couleur) |

### Avec Z2 (Backend API)
| Fichier | Endpoint Z2 |
|---------|-------------|
| `/root/hermes-kore-fusion/skills/*.json` | `/api/skills` |
| `/root/hermes-kore-fusion/config/quotas.json` | `/api/quotas` |
| `/root/hermes-kore-fusion/config/background-tasks.json` | `/api/background-tasks` |
| `/root/hermes-kore-fusion/config/kore-connection.json` | (lecture interne Z2/Z3) |

### Avec Z3 (Workers)
| Fichier de config | Lu par worker |
|-------------------|---------------|
| `/root/hermes-kore-fusion/config/quotas.json` | quota_tracker_worker.py |
| `/root/hermes-kore-fusion/config/background-tasks.json` | background_tasks_worker.py |
| `/root/hermes-kore-fusion/config/kore-connection.json` | kore_health_worker.py |

---

## 8. DÉCISIONS VERROUILLÉES

- Répertoire de skills dédié : `/root/hermes-kore-fusion/skills/` avec un sous-répertoire par skill.
- 6 skills par défaut créées à l'installation.
- 5 rôles de sub-agents figés : admin, superviseur, worker, cron_jobber, renseigneur.
- Couleurs assignées par rôle et par modèle pour l'affichage UI.
- Tâches de fond pré-établies et actives par défaut.
- Token Kore `$KORE_CORE_TOKEN` stocké dans le fichier de config (lu depuis .env existant).

---

## 9. POINTS EN SUSPENS

Aucun — toute la configuration est spécifiée par les exigences utilisateur.

---

**Prochaine zone :** Z5 (Traçabilité & Logs) — voir `/root/hermes-kore-fusion/zones/Z5-TRACEABILITY-LOGS.md`
