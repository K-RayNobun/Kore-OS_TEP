# ZONE Z3 — Workers de Fond (Scripts Python Indépendants)

**Fichier :** `/root/hermes-kore-fusion/zones/Z3-WORKERS-FOND.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Z2 (API qui lit les fichiers produits), Z4 (config), Z5 (logs bridge.jsonl)  
**Statut :** 3 workers déjà existants (traceability, system_monitor, mcp_bridge_monitor), 4 nouveaux à créer

---

## 1. VUE D'ENSEMBLE

Les workers de fond sont des scripts Python indépendants qui tournent en continu sur le VPS, sans appel IA, pour fournir des données temps réel au frontend et exécuter des tâches de fond automatiques.

**Responsabilités de Z3 :**
- Surveiller le VPS (CPU, RAM, SWAP, disque) et écrire les stats dans un fichier JSON
- Suivre les quotas des providers (tokens/min, tokens/jour) à partir de bridge.jsonl
- Exécuter les tâches de fond automatiques (rotation logs, backup, santé Kore, surveillance swap)
- Surveiller l'activité du pont MCP (Hermes 2 ↔ Kore)
- Tous les workers écrivent dans bridge.jsonl pour traçabilité 100%

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Zone | Nature |
|------------|------|--------|
| Fichier `/root/.hermes-kore/logs/bridge.jsonl` | Z5 | Source des logs MCP pour quota_tracker et mcp_bridge_monitor |
| Répertoire `/root/hermes-kore-fusion/data/` | Z2/Z6 | Destination des fichiers JSON produits |
| Config quotas `/root/hermes-kore-fusion/config/quotas.json` | Z4 | Limites des providers |
| Config tâches de fond `/root/hermes-kore-fusion/config/background-tasks.json` | Z4 | Définition des tâches automatiques |
| Serveur Kore (port 8082) | — | Cible des vérifications de santé |
| Python 3.14+ | — | Interpréteur des workers |

---

## 3. WORKERS EXISTANTS (déjà lancés)

### 3.1 Traceability Worker (`traceability_worker.py`)
- **Fréquence :** Toutes les 10 secondes
- **Action :** Vérifie la santé de Kore (POST /api/v1/auth/verify), récupère la telemetry, écrit dans bridge.jsonl
- **Statut :** Actif (PID 4128581)

### 3.2 System Monitor Worker (`system_monitor_worker.py`)
- **Fréquence :** Toutes les 30 secondes
- **Action :** Vérifie RAM, swap, ports écoutants, écrit dans bridge.jsonl
- **Statut :** Actif (PID 4128582)

### 3.3 MCP Bridge Monitor (`mcp_bridge_monitor.py`)
- **Fréquence :** Toutes les 60 secondes
- **Action :** Vérifie l'activité récente dans bridge.jsonl, alerte si plus d'activité depuis 5 min
- **Statut :** Actif (PID 4128583)

---

## 4. NOUVEAUX WORKERS À CRÉER

### 4.1 VPS Monitor Worker (`vps_monitor_worker.py`)

**Objectif :** Fournir les données temps réel du VPS (CPU, RAM, SWAP, disque) sans appel IA.

**Fréquence :** Toutes les 5 secondes

**Fichier produit :** `/root/hermes-kore-fusion/data/vps_stats.json`

**Contenu du fichier :**
```json
{
  "timestamp": "2026-11-02T08:30:00Z",
  "cpu_pct": 32.5,
  "ram_used_mb": 5430,
  "ram_total_mb": 7424,
  "ram_pct": 73.1,
  "swap_used_mb": 1023,
  "swap_total_mb": 1023,
  "swap_pct": 100.0,
  "disk_used_pct": 43,
  "load_1m": 0.62,
  "load_5m": 0.89
}
```

**Implémentation :**
- Lire `/proc/meminfo` pour RAM et swap
- Lire `/proc/stat` pour CPU
- Lire `df -h /` pour disque
- Lire `uptime` pour la charge
- Écrire dans vps_stats.json de manière atomique (write temporaire + rename)

**Traçabilité :** Chaque écriture génère une entrée dans bridge.jsonl avec `type: "vps_stats"`.

**Cas limites :**
- `/proc/meminfo` illisible : utiliser des valeurs par défaut et logger l'erreur.
- Disque non monté : disk_pct = -1.

---

### 4.2 Quota Tracker Worker (`quota_tracker_worker.py`)

**Objectif :** Suivre l'utilisation des quotas des providers (tokens/min, tokens/jour) à partir des logs MCP.

**Fréquence :** Toutes les 60 secondes (agrégation minute par minute)

**Fichier produit :** `/root/hermes-kore-fusion/data/quotas.json`

**Contenu du fichier :**
```json
{
  "timestamp": "2026-11-02T08:30:00Z",
  "providers": [
    {
      "id": "nvidia",
      "nom": "NVIDIA NIM",
      "tokens_utilises_min": 45,
      "tokens_utilises_jour": 12500,
      "limite_min": 60,
      "limite_jour": 50000,
      "pourcentage_min": 75.0,
      "pourcentage_jour": 25.0,
      "alerte": false
    },
    {
      "id": "deepseek",
      "nom": "DeepSeek",
      "tokens_utilises_min": 12,
      "tokens_utilises_jour": 3400,
      "limite_min": 100,
      "limite_jour": 100000,
      "pourcentage_min": 12.0,
      "pourcentage_jour": 3.4,
      "alerte": false
    }
  ]
}
```

**Implémentation :**
- Lire les dernières entrées de bridge.jsonl (fenêtre glissante de 1 minute et de 24 heures)
- Compter les tokens par provider (extraits des champs `inputTokens`, `outputTokens` dans les réponses Kore)
- Comparer avec les limites définies dans `/root/hermes-kore-fusion/config/quotas.json`
- Mettre `alerte: true` si pourcentage > 90%

**Traçabilité :** Génère une entrée bridge.jsonl avec `type: "quota_update"` et `status: "alert"` si seuil dépassé.

**Cas limites :**
- bridge.jsonl vide : tous les compteurs à 0.
- Provider inconnu dans les logs : ignoré.

---

### 4.3 Background Tasks Worker (`background_tasks_worker.py`)

**Objectif :** Exécuter les tâches de fond automatiques, pré-établies, sans demande de reprise utilisateur.

**Fréquence :** Vérification toutes les 30 secondes, exécution selon la fréquence de chaque tâche

**Fichier produit :** `/root/hermes-kore-fusion/data/background-tasks-history.json`

**Tâches de fond par défaut :**
| Tâche | Fréquence | Action |
|-------|-----------|--------|
| rotation-logs | 10 min | Compresse et archive les anciens logs bridge.jsonl |
| verification-sante-kore | 5 min | Vérifie que Kore répond sur 8082, redémarre si nécessaire |
| backup-bridge-jsonl | 30 min | Copie de bridge.jsonl vers un fichier d'archive horodaté |
| surveillance-swap | 2 min | Vérifie le taux d'utilisation du swap, alerte si > 90% |

**Contenu du fichier history :**
```json
{
  "tâches": [
    {
      "id": "rotation-logs",
      "nom": "Rotation des logs",
      "frequence_min": 10,
      "statut": "auto",
      "derniere_execution": "2026-11-02T08:20:00Z",
      "prochaine_execution": "2026-11-02T08:30:00Z",
      "resultat_dernier": "succès",
      "derniere_erreur": null
    }
  ]
}
```

**Implémentation :**
- Lire la config depuis `/root/hermes-kore-fusion/config/background-tasks.json`
- Pour chaque tâche activée, vérifier si l'heure d'exécution est venue
- Exécuter la tâche (commande shell ou fonction Python)
- Mettre à jour l'historique avec le résultat et l'horodatage
- Écrire dans bridge.jsonl pour chaque exécution

**Traçabilité :** Chaque exécution de tâche génère une entrée bridge.jsonl avec `type: "background_task"` et le résultat.

**Cas limites :**
- Tâche en cours d'exécution : nouvelle tentative ignorée jusqu'à completion.
- Commande shell échoue : statut "échec" avec message d'erreur dans l'historique.

---

### 4.4 Kore Health Worker (`kore_health_worker.py`)

**Objectif :** Surveiller en continu la disponibilité du serveur Kore sur le port 8082 et tenter un redémarrage automatique si indisponible.

**Fréquence :** Toutes les 10 secondes

**Fichier produit :** Aucun fichier dédié (écrit directement dans bridge.jsonl et peut mettre à jour un fichier de statut)

**Implémentation :**
- POST `http://206.72.195.234:8082/api/v1/auth/verify` avec header `X-Kore-Core-Token: $KORE_CORE_TOKEN`
- Si 200 OK : tout va bien, log "kore_health: ok"
- Si échec (connexion refusée, timeout, non-200) : tenter `pkill -f "tsx src/server.ts"` puis relancer Kore avec `KORE_GATEWAY_PORT=8082 npx tsx src/server.ts`
- Log de chaque tentative de redémarrage dans bridge.jsonl

**Cas limites :**
- Kore déjà en cours de redémarrage : ne pas lancer un deuxième redémarrage simultané.
- Port 8082 occupé par un autre processus : alerter dans bridge.jsonl.

---

## 5. PHASES D'IMPLÉMENTATION

### PHASE Z3.1 — Créer les 4 nouveaux workers
Créer les fichiers Python dans `/root/hermes-kore-fusion/workers/` :
- `vps_monitor_worker.py`
- `quota_tracker_worker.py`
- `background_tasks_worker.py`
- `kore_health_worker.py`

### PHASE Z3.2 — Configurer les fichiers de config
- `/root/hermes-kore-fusion/config/quotas.json` — limites des providers
- `/root/hermes-kore-fusion/config/background-tasks.json` — définition des tâches de fond

### PHASE Z3.3 — Lancer les workers en arrière-plan
Lancer chaque worker avec `nohup python3 workers/XXX_worker.py > /var/log/caddy/XXX.log 2>&1 &`

### PHASE Z3.4 — Vérifier la production des fichiers JSON
Confirmer que `vps_stats.json`, `quotas.json`, `background-tasks-history.json` sont produits et lisibles par Z2.

---

## 6. CONTRATS D'INTERFACE (avec Z2, Z4, Z5)

### Avec Z2 (Backend API)
| Worker | Fichier produit | Endpoint Z2 qui lit |
|--------|----------------|---------------------|
| vps_monitor_worker.py | `/root/hermes-kore-fusion/data/vps_stats.json` | `/api/vps/stats` |
| quota_tracker_worker.py | `/root/hermes-kore-fusion/data/quotas.json` | `/api/quotas` |
| background_tasks_worker.py | `/root/hermes-kore-fusion/data/background-tasks-history.json` | `/api/background-tasks` |
| kore_health_worker.py | (aucun fichier) | (aucun, agit directement sur Kore) |

### Avec Z4 (Config)
| Fichier de config | Lu par |
|-------------------|--------|
| `/root/hermes-kore-fusion/config/quotas.json` | quota_tracker_worker.py |
| `/root/hermes-kore-fusion/config/background-tasks.json` | background_tasks_worker.py |

### Avec Z5 (Logs)
Tous les workers écrivent dans `/root/.hermes-kore/logs/bridge.jsonl` avec :
- `trace_id` unique (préfixé par le nom du worker, ex: `w_vps_20261102_...`)
- `direction` : "system_to_worker"
- `type` : selon le worker (vps_stats, quota_update, background_task, mcp_activity, kore_health)
- `source` : nom du worker
- `raw` : données produites

---

## 7. DÉCISIONS VERROUILLÉES

- Tous les workers tournent en arrière-plan avec `nohup` et logs dans `/var/log/caddy/`.
- Écriture atomique des fichiers JSON (write temporaire + rename) pour éviter la corruption.
- Pas d'appel IA dans aucun worker : uniquement des lectures de fichiers système et des appels HTTP vers Kore.
- Tâches de fond s'exécutent automatiquement sans intervention utilisateur.
- Redémarrage automatique de Kore si indisponible (kore_health_worker).

---

## 8. POINTS EN SUSPENS

Aucun — tous les workers sont spécifiés par les exigences utilisateur et les zones dépendantes.

---

**Prochaine zone :** Z4 (Configuration & Skills) — voir `/root/hermes-kore-fusion/zones/Z4-CONFIG-SKILLS.md`
