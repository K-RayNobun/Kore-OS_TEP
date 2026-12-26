# ZONE Z5 — Traçabilité & Logs (bridge.jsonl, trace_id, surveillance MCP)

**Fichier :** `/root/hermes-kore-fusion/zones/Z5-TRACEABILITY-LOGS.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Z4 (config), Z3 (workers qui écrivent les logs), Z2 (API qui écrit les logs), Z1 (affichage des logs)  
**Statut :** Partiellement implémenté (bridge.jsonl existe avec 1365+ entrées, proxy MCP actif)

---

## 1. VUE D'ENSEMBLE

La zone Z5 garantit une traçabilité 100% de tout ce qui tourne sur le système fusion Hermes+Kore. Chaque processus, chaque appel API, chaque exécution de tâche de fond, chaque changement de données doit laisser une trace dans le journal unifié `bridge.jsonl` avec un `trace_id` unique. Cela permet de suivre tout processus (succès ou erreur) et de détecter les anomalies.

**Responsabilités de Z5 :**
- Maintenir le fichier `/root/.hermes-kore/logs/bridge.jsonl` comme journal unique de traçabilité
- Garantir que chaque composant (Z1, Z2, Z3, Z4) écrit dans ce journal avec un `trace_id`
- Fournir le proxy MCP traçant qui intercepte les échanges Hermes 2 ↔ Kore
- Permettre l'affichage des logs dans l'UI (Z1)
- Permettre la surveillance de l'activité du pont MCP (Z3 mcp_bridge_monitor)

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Nature |
|------------|--------|
| Fichier `/root/.hermes-kore/logs/bridge.jsonl` | Existe déjà, 1365+ entrées |
| Fichier `/root/.hermes-kore/logs/mcp_proxy.py` | Existe déjà, proxy MCP traçant |
| Fichier `/root/.hermes-kore/logs/mcp_proxy_wrapper.sh` | Existe déjà, wrapper exécutable |
| Répertoire `/root/.hermes-kore/logs/` | Contient proxy.log, bridge.jsonl |
| Serveur Kore sur 8082 | Cible du proxy MCP |
| Hermes 2 sur pont MCP | Source des requêtes MCP |

---

## 3. FORMAT DU JOURNAL bridge.jsonl

Chaque entrée est une ligne JSON avec les champs obligatoires suivants :

```json
{
  "trace_id": "w_trace_20261102_083000_abc123",
  "timestamp": "2026-11-02T08:30:00.123456Z",
  "direction": "system_to_worker | worker_to_system | kore_to_hermes | hermes_to_kore",
  "type": "api_call | data_change | health_check | telemetry | quota_update | background_task | mcp_request | mcp_response | stderr | system",
  "source": "kore_server | hermes_gateway | traceability_worker | api_sessions | ...",
  "raw": "contenu brut de l'événement (tronqué à 5000 caractères)",
  "status": "success | warning | error | info",
  "_logged_at": "2026-11-02T08:30:00.123456Z"
}
```

**Règle d'or :** Chaque composant qui exécute une action significative DOIT écrire une entrée dans bridge.jsonl avant de retourner le résultat à l'appelant.

---

## 4. PROXY MCP TRACANT (existant)

**Fichier :** `/root/.hermes-kore/logs/mcp_proxy.py`

**Fonctionnement :**
- Intercepte toutes les requêtes JSON-RPC entre Hermes 2 et le serveur Kore
- Attribue un `trace_id` à chaque échange
- Écrit dans bridge.jsonl avec `direction: "hermes_to_kore"` (requête) et `direction: "kore_to_hermes"` (réponse)
- Log visuel rapide dans `/root/.hermes-kore/logs/proxy.log`

**Entrées existantes dans bridge.jsonl :**
- Exemple : `h2k_20261101_202124_f70e2fb6` — hermes_to_kore, mcp_request, method: tools/list
- Exemple : `h2k_20261101_202124_ed512d23` — kore_to_hermes, mcp_response, result: {tools: [...]}

---

## 5. PHASES D'IMPLÉMENTATION

### PHASE Z5.1 — Standardiser le format de traçabilité

**Objectif :** S'assurer que tous les composants utilisent le même format bridge.jsonl avec les mêmes champs obligatoires.

**Tâches :**
1. Créer un utilitaire Python `write_trace_entry()` dans un module partagé (ex: `/root/hermes-kore-fusion/lib/trace_logger.py`)
2. Cette fonction génère le `trace_id`, le `timestamp`, et écrit la ligne JSON dans bridge.jsonl
3. S'assurer que le module est importable par tous les workers Z3 et utilisable par Z2 (via un appel système ou import direct)

**Fichiers créés :**
- `/root/hermes-kore-fusion/lib/trace_logger.py` (nouveau)

**Fonction signature :**
```python
def write_trace_entry(direction, msg_type, source, raw, status='info', extra=None):
    # Génère trace_id, timestamp, écrit dans bridge.jsonl
```

**Cas limites :**
- bridge.jsonl verrouillé par un autre processus : réessayer jusqu'à 3 fois avec attente de 100ms.
- Disque plein : écrire dans `/tmp/bridge-overflow.jsonl` en fallback et logger l'erreur.

---

### PHASE Z5.2 — Instrumenter Z2 (Backend API)

**Objectif :** Chaque endpoint API écrit dans bridge.jsonl avant de retourner le résultat.

**Tâches :**
1. Dans chaque route `route.ts` de Z2, après traitement de la requête, appeler `write_trace_entry` avec :
   - `direction: "system_to_worker"` (Z2 → système)
   - `type: "api_call"`
   - `source: "api_<nom_endpoint>"`
   - `raw: résumé de l'opération (ex: "POST /api/sessions — création session sess-001")`
   - `status: "success"` ou `"error"` selon le résultat
2. Pour les erreurs (400, 404, 500), écrire une entrée avec `status: "error"` avant de retourner la réponse d'erreur.

**Fichiers modifiés :**
- Toutes les routes `route.ts` de Z2 (ajout d'appels à trace_logger)

---

### PHASE Z5.3 — Instrumenter Z3 (Workers de fond)

**Objectif :** Chaque worker Z3 écrit dans bridge.jsonl à chaque exécution.

**Tâches :**
1. `vps_monitor_worker.py` : entrée `type: "vps_stats"` à chaque lecture des stats VPS.
2. `quota_tracker_worker.py` : entrée `type: "quota_update"` à chaque agrégation de quotas.
3. `background_tasks_worker.py` : entrée `type: "background_task"` à chaque exécution de tâche.
4. `kore_health_worker.py` : entrée `type: "kore_health"` à chaque vérification de santé Kore.

**Fichiers modifiés :**
- Tous les workers Python dans `/root/hermes-kore-fusion/workers/`

---

### PHASE Z5.4 — Interface d'affichage des logs (Z1)

**Objectif :** Afficher les entrées de bridge.jsonl dans l'interface Next.js.

**Tâches :**
1. **`app/api/logs/route.ts`** (Z2) — GET : lit les dernières N lignes de bridge.jsonl (filtre optionnel par type, source, status, période).
2. **`components/LogViewer.tsx`** (Z1) — Affiche les logs avec :
   - Coloration selon le statut (vert = success, rouge = error, orange = warning, gris = info)
   - Filtre par type d'événement
   - Recherche par trace_id
   - Affichage du `raw` tronqué ou complet au clic
3. **Intégration dans l'onglet Monitor** (Z1) : ajouter un panneau "Journal de Traçabilité" dans le monitor VPS.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/api/logs/route.ts` (nouveau, Z2)
- `/root/Kore-OS_WPA-next/components/LogViewer.tsx` (nouveau, Z1)

**Cas limites :**
- bridge.jsonl très grand (> 100 000 lignes) : ne lire que les 500 dernières lignes par défaut, avec pagination.
- Fichier absent : afficher "Aucun log disponible".

**Preuves attendues :**
- Chaque action dans l'UI génère une entrée visible dans le journal.
- Filtre par type fonctionne correctement.
- Recherche par trace_id retrouve l'entrée correspondante.

---

### PHASE Z5.5 — Surveillance du pont MCP

**Objectif :** Surveiller en continu que le pont MCP Hermes 2 ↔ Kore est actif et échange des messages.

**Tâches :**
1. Le worker `mcp_bridge_monitor.py` (Z3, déjà existant) vérifie toutes les 60 secondes qu'il y a des entrées récentes (< 5 min) dans bridge.jsonl avec `direction: "hermes_to_kore"` ou `"kore_to_hermes"`.
2. Si aucune activité depuis 5 min : écrire une entrée d'alerte `status: "warning"` dans bridge.jsonl.
3. Afficher l'état du pont MCP dans l'UI Z1 (indicateur vert/rouge dans le dashboard).

**Fichiers existants :**
- `/root/.hermes-kore/logs/mcp_proxy.py` (déjà actif)
- `/root/hermes-kore-fusion/workers/mcp_bridge_monitor.py` (déjà actif)

---

## 6. CONTRATS D'INTERFACE (avec Z1, Z2, Z3, Z4)

### Avec Z1 (Frontend)
| Donnée | Utilisé par |
|--------|-------------|
| Entrées bridge.jsonl (dernières N) | LogViewer, tableau de bord Monitor |
| Filtres par type, source, status | LogViewer |
| Recherche par trace_id | LogViewer |

### Avec Z2 (Backend)
| Action | Écrit dans bridge.jsonl |
|--------|-------------------------|
| CRUD sessions, lanes, workers, skills, quotas, instructions | type: "api_call", source: "api_<endpoint>" |
| Erreurs 400/404/500 | type: "api_call", status: "error" |

### Avec Z3 (Workers)
| Worker | Type d'entrée | Fréquence |
|--------|---------------|-----------|
| traceability_worker.py | type: "health_check", "telemetry" | 10s |
| system_monitor_worker.py | type: "system_stats" | 30s |
| mcp_bridge_monitor.py | type: "mcp_activity_check" | 60s |
| vps_monitor_worker.py | type: "vps_stats" | 5s |
| quota_tracker_worker.py | type: "quota_update" | 60s |
| background_tasks_worker.py | type: "background_task" | selon tâche |
| kore_health_worker.py | type: "kore_health" | 10s |

### Avec Z4 (Config)
Aucune écriture dans bridge.jsonl depuis Z4 (Z4 est en lecture seule pour les fichiers de config).

---

## 7. DÉCISIONS VERROUILLÉES

- bridge.jsonl est le journal unique de traçabilité (pas de fichiers de logs séparés par composant).
- Chaque entrée a un `trace_id` unique permettant de suivre un flux complet.
- Tous les composants (Z1, Z2, Z3) doivent écrire dans bridge.jsonl.
- Le format JSONL (une ligne JSON par entrée) permet l'ajout sans verrouillage complexe.
- Le proxy MCP existant est conservé et instrumenté.
- Seuil d'alerte d'inactivité MCP : 5 minutes sans échange.

---

## 8. POINTS EN SUSPENS

Aucun — la traçabilité est spécifiée par les exigences utilisateur ("système maximum traceability/logger", "100% de tout ce qui tourne").

---

**Prochaine zone :** Z6 (Sessions & Lanes) — voir `/root/hermes-kore-fusion/zones/Z6-SESSIONS-LANES.md`
