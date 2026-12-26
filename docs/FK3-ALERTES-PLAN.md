# FK3 — Plan alertes Telegram↔PWA (greffe n°3)

Objectif : le Control Center PWA reflète les alertes Telegram d'Hermes et le push Kore. Contrat commun : `schemas/alert-schema.json` (type, severity, mission_id, source, message, timestamp, + event_id/details/actions optionnels).

## État actuel (analyse)

**Flux d'alerte Kore (PWA)** : `agent_loop.ts` → `pushNotifier.notify({eventId,title,body})` (src/utils/push_notifier.ts, WP6) → Web Push VAPID → `sw.js` handler `push` → `showNotification("Kore OS TEP", {body})`. Abonnement : bouton « Activer les alertes » (index.html `#push-enable-btn`) → `app.js enablePush()` → `GET /api/v1/push/public-key` → `pushManager.subscribe` → `POST /api/v1/push/subscribe`. Le thinking feed arrive par WebSocket `/api/v1/stream/cognition` (frame JSON {intent, rationale}), l'IPC engine→gateway passe par la socket `/run/kore/kore-os.sock` (IpcPipe, frames Zod-validées).

**Format alerte Hermes (Telegram)** : les événements worker remontent par `completion_queue` → `gateway/run_notifications.py` → `_format_gateway_process_notification()` (gateway/run.py) → `format_process_notification()` (tools/process_registry_notifications.py) qui rend des blocs texte :
- `[ASYNC DELEGATION COMPLETE — <deleg_id>]` + Status/api_calls/Duration/RESULT (worker terminé)
- `[ASYNC DELEGATION BATCH COMPLETE — <deleg_id>]` + par-tâche `--- ✓/✗ TASK i/n (status=…) ---` (fan-out)
- `[ASYNC DELEGATION TASK FAILED — <deleg_id>, task i/n]` (échec précoce d'un enfant)
- `[IMPORTANT: Background process <sid> <status> (exit code N). Command: … Output: …]` (process completions, ✅/❌ en mode concise)
- `⚠️ …` pour les avertissements session/storage.

Le texte est injecté comme tour utilisateur dans la conversation Telegram — c'est du texte plat structuré par conventions de format, pas de JSON.

## A. Émettre depuis Kore push (Web Push)

1. **Étendre `PushEvent`** dans `src/utils/push_notifier.ts` : ajouter les champs du schéma (`type`, `severity`, `mission_id`, `source:"kore"`, `timestamp`) à côté de `eventId` ; `notify()` sérialise l'objet complet au lieu de `{title, body, eventId}`. `notifySuspended`/`notifyMissionFailed` peuplent déjà eventId/title/body — il suffit d'ajouter type+severity (`mission_suspended`/warning, `mission_failed`/critical).
2. **Adapter `sw.js`** (handler `push`) : parser `event.data.json()`, afficher `title`+`message` avec badge/urgence selon `severity`, et stocker l'alerte dans un cache (postMessage vers les clients ou IndexedDB) pour le feed Control Center.
3. **Valider avant envoi** : importer `schemas/alert-schema.json` côté TS (Zod ou ajv dans une CI qui check les exemples du schéma) ; garde existante `sentEventIds` inchangée — `event_id` du schéma = `eventId` actuel.

## B. Émettre depuis Hermes Telegram

1. **Sérialiser en JSON plutôt qu'en texte plat** : dans `tools/process_registry_notifications.py`, ajouter à côté de `format_process_notification()` une fonction `format_alert_json(evt)` qui produit l'objet du schéma (mapping : async_delegation→`delegation_complete`, task_failure_notice→`task_failure_notice`, batch avec erreurs→`delegation_failed`, exit≠0→`delegation_failed`, sinon `system_warning` ; `mission_id`=delegation_id/session_id, `severity` par icône/status, `event_id`=`deleg:<id>[:task:<idx>]`, `timestamp`=completed_at en ISO UTC).
2. **Router vers la PWA** : au point d'injection `_deliver_completion_notification()` (gateway/run_notifications.py), en plus de l'envoi Telegram existant, POSTer l'alerte JSON au Control Center (`POST /api/v1/alerts` côté Kore server, auth X-Kore-Core-Token) — canal HTTP simple, réutilise la même sortie que Telegram.
3. **Bot Telegram inchangé** : le rendu texte actuel continue d'être envoyé tel quel ; le JSON est un second canal parallèle, pas un remplacement — zéro risque de régression sur les tests gateway existants.

## C. Côté PWA (réception, hors périmètre des emetteurs)

- `app.js` : ajouter un panneau « Alertes » qui liste depuis `GET /api/v1/alerts` (ou le cache sw) les alertes des deux sources, badge `source` (Kore/Hermes) et couleur `severity` ; `sw.js` `notificationclick` → ouvrir l'onglet Missions concerné via `mission_id`.
