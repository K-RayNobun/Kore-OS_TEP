# ZONE Z1 — Frontend UI (WPA Next.js)

**Fichier :** `/root/hermes-kore-fusion/zones/Z1-FRONTEND-UI.md`  
**Projet :** Fusion Hermes + Kore — WPA Next.js sur `http://206.72.195.234:8081`  
**Dépendance :** Z2 (API endpoints), Z4 (skills/config), Z6 (sessions/lanes), Z5 (logs/traçabilité)  
**Statut :** À implémenter (coquille vide actuelle)

---

## 1. VUE D'ENSEMBLE

Le WPA (Workspace Application) Next.js est l'interface utilisateur principale du système fusion Hermes+Kore. Il remplace l'ancienne version statique (Python http.server) par une application dynamique, temps réel, avec gestion de sessions multiples, lanes, et traçabilité visuelle.

**Responsabilités de Z1 :**
- Pages et composants React/Next.js (App Router)
- Gestion de l'authentification simplifiée (champs remplis = connecté)
- Sessions multiples avec basculement à chaud
- Sélection de lane et isolation visuelle du contexte
- Affichage des workers actifs, missions, budgets, quotas
- Chat avec séparation réflexion vs réponse, couleurs par modèle et par skill
- Dashboard temps réel des ressources VPS (CPU, RAM, SWAP, disque)
- Instructions avec statut et vue Lane associée
- Légende des modèles (code couleur par modèle IA)
- Gestion des skills (ajout, modification, suppression)

---

## 2. PRÉREQUIS ET DÉPENDANCES

| Dépendance | Zone | Nature |
|------------|------|--------|
| Endpoints `/api/sessions`, `/api/lanes`, `/api/workers` | Z2 | Fournissent les données de session, lane, worker |
| Endpoints `/api/skills`, `/api/skills/:id` | Z2 | CRUD des skills |
| Endpoints `/api/telemetry`, `/api/vps/stats` | Z2/Z3 | Données temps réel VPS |
| Endpoints `/api/quotas`, `/api/models` | Z2/Z4 | Quotas providers, modèles actifs |
| Endpoints `/api/instructions`, `/api/instructions/:id` | Z2 | Gestion des instructions et statut |
| Répertoire `/root/hermes-kore-fusion/skills/` | Z4 | Fichiers skill.json pour affichage |
| Fichier `/root/.hermes-kore/logs/bridge.jsonl` | Z5 | Source des logs de traçabilité |
| Token `$KORE_CORE_TOKEN` (KORE_CORE_TOKEN) | Z4 | Authentification vers Kore |

---

## 3. PHASES D'IMPLÉMENTATION

### PHASE Z1.1 — Fondation : Authentification simplifiée, Sessions, Layout

**Objectif :** Remplacer l'écran de login générique par un écran acceptant tout champ rempli, gérer plusieurs sessions, poser le layout de base avec basculement session/lane.

**Tâches :**
1. **`app/page.tsx`** — Écran de connexion : deux champs (Endpoint, Token), bouton "Link Core". Si les deux champs sont non vides → connexion immédiate, stockage dans `localStorage` (`kore_token`, `kore_url`), redirection vers le dashboard. Pas d'appel `verifyToken` vers Kore.
2. **`app/layout.tsx`** — Layout racine avec barre supérieure globale (sélecteur de session, sélecteur de lane, statut de connexion, déconnexion).
3. **`components/SessionSwitcher.tsx`** — Dropdown/liste des sessions actives. Chaque session affiche son nom, sa lane, son statut. Clic sur une session bascule le contexte (recharge les données via Z2).
4. **`components/LaneSelector.tsx`** — Sélecteur de lane avec couleur d'identification. Changement de lane filtre les workers, missions et instructions affichés.
5. **`lib/api.ts`** — Client fetch centralisé avec injection automatique du header `X-Kore-Core-Token` et gestion des erreurs 401/404.
6. **`lib/store.ts`** — Store Zustand (ou React Context) pour l'état global : session active, lane active, utilisateur connecté, workers, missions, logs.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/app/page.tsx` (réécriture complète)
- `/root/Kore-OS_WPA-next/app/layout.tsx` (mise à jour)
- `/root/Kore-OS_WPA-next/components/SessionSwitcher.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/LaneSelector.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/lib/api.ts` (nouveau)
- `/root/Kore-OS_WPA-next/lib/store.ts` (nouveau)

**Cas limites :**
- Token invalide : l'erreur remonte de l'API Kore (401), affichage d'un message d'erreur sans bloquer l'interface.
- Session expirée : suppression du `localStorage`, retour à l'écran de connexion.

**Preuves attendues :**
- Connexion réussie avec n'importe quel token non vide.
- Basculement entre deux sessions sans perte de données.
- Changement de lane met à jour l'affichage des workers.

---

### PHASE Z1.2 — Dashboard Workers et Missions

**Objectif :** Afficher la flotte des workers actifs, leur rôle, leur lane, leur statut, et la mission courante avec narration de finalité.

**Tâches :**
1. **`components/FleetBoard.tsx`** — Tableau des workers avec colonnes : ID, Nom, Rôle (coloré), Lane (coloré), Statut (RUNNING/QUEUED/IDLE/PAUSED), Mission ID, Finalité (narration).
2. **`components/WorkerCard.tsx`** — Carte individuelle par worker avec badge de rôle, indicateur de statut (pulsant si RUNNING), et zone de narration de la finalité du travail.
3. **`components/MissionList.tsx`** — Liste des missions avec statut, worker assigné, progression.
4. **Intégration dans `page.tsx`** — Onglet "Fleet" affichant FleetBoard + WorkerCard + MissionList.
5. **Polling temps réel** — Appel toutes les 3 secondes à `/api/workers` et `/api/missions` via le client API de Z1.1.

**Fichiers créés/modifiés :**
- `/root/Kore-OS_WPA-next/components/FleetBoard.tsx` (réécriture)
- `/root/Kore-OS_WPA-next/components/WorkerCard.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/MissionList.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/app/page.tsx` (ajout onglet Fleet)

**Cas limites :**
- Aucun worker : affichage "Aucun worker — en attente de données Kore".
- Worker sans mission : affichage "—" dans la colonne Mission.

**Preuves attendues :**
- Tableau des workers se remplit avec données réelles de l'API.
- Statut RUNNING affiche un indicateur visuel pulsant.
- Narration de finalité lisible (ex: "Ce worker travaille pour rendre possible le remplissage de formulaire avec options X1, X2...").

---

### PHASE Z1.3 — Monitoring VPS Temps Réel

**Objectif :** Afficher CPU, RAM, SWAP, disque en temps réel, fournis par le worker Z3 (pas d'appel IA).

**Tâches :**
1. **`components/VPSMonitor.tsx`** — Jauges circulaires ou barres de progression pour CPU %, RAM %, SWAP %, Disque %. Mise à jour toutes les 5 secondes via polling `/api/vps/stats`.
2. **`components/MetricCard.tsx`** — Carte réutilisable pour chaque métrique avec titre, valeur, unité, couleur selon seuil (vert < 70%, orange 70-90%, rouge > 90%).
3. **`components/HealthHeader.tsx`** — Bandeau supérieur affichant les métriques clés en compact (CPU, RAM, SWAP).
4. **Intégration dans `page.tsx`** — Onglet "Monitor" affichant VPSMonitor + HealthHeader + Journal de traçabilité (Z5).

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/components/VPSMonitor.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/MetricCard.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/HealthHeader.tsx` (mise à jour)

**Cas limites :**
- Données non disponibles : affichage "—" et message "En attente de données VPS".
- Swap saturé : alerte visuelle rouge.

**Preuves attendues :**
- CPU, RAM, SWAP, Disque affichent des % réels du VPS.
- Rafraîchissement automatique sans rechargement de page.

---

### PHASE Z1.4 — Chat : Séparation Réflexion vs Réponse, Couleurs par Modèle et Skill

**Objectif :** Interface de chat où les messages de réflexion (interne) sont distingués des réponses d'instruction (externe), avec couleurs par modèle IA et bordures par skill.

**Tâches :**
1. **`components/ChatBubble.tsx`** — Composant de message avec :
   - `type` : 'reflection' (fond sombre, texte gris, petite bordure gauche discrète) | 'instruction' (fond clair, texte principal) | 'response' | 'system'
   - `model` : code couleur en bandeau supérieur de la bulle
   - `skill_id` : bordure colorée selon la skill, tooltip au survol indiquant le nom de la skill
   - `toggle` : bouton "Afficher/Masquer réflexions" global
2. **`components/ChatInterface.tsx`** — Zone de chat principale avec liste de bulles, input en bas, bouton d'envoi.
3. **`components/ModelLegend.tsx`** — Légende dans un coin du dashboard listant chaque modèle IA avec sa couleur et ses sub-agents concernés.
4. **Intégration dans `page.tsx`** — Onglet dédié "Chat" ou intégration dans les onglets existants.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/components/ChatBubble.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/ChatInterface.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/ModelLegend.tsx` (nouveau)

**Cas limites :**
- Skill inconnue : bordure grise, tooltip "Skill inconnue".
- Modèle inconnu : bandeau gris, tooltip "Modèle inconnu".

**Preuves attendues :**
- Bulle de réflexion visuellement distincte de la bulle de réponse.
- Survol d'une bulle affiche le nom de la skill via tooltip.
- Bandeau de couleur différent selon le modèle IA.

---

### PHASE Z1.5 — Skills Manager et Quotas

**Objectif :** Gérer les skills (ajouter, modifier, supprimer) et afficher les quotas providers avec légende des modèles.

**Tâches :**
1. **`components/SkillsManager.tsx`** — Liste des skills avec nom, type, couleur, rôle assigné, dernière utilisation. Boutons "Ajouter", "Modifier", "Supprimer". Formulaire modale pour add/edit.
2. **`components/QuotaPanel.tsx`** — Tableau des providers avec tokens utilisé/min, tokens utilisé/jour, limite min, limite jour, barre de progression, alerte rouge si > 90%.
3. **`components/ModelLegend.tsx`** (étendu) — Ajout des quotas par modèle et des sub-agents utilisant chaque modèle.
4. **Intégration dans `page.tsx`** — Onglet "Settings" intégrant SkillsManager + QuotaPanel + ModelLegend.

**Fichiers créés/modifiés :**
- `/root/Kore-OS_WPA-next/components/SkillsManager.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/QuotaPanel.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/ModelLegend.tsx` (extension)

**Cas limites :**
- Quota à 100% : blocage visuel + message "Quota épuisé".
- Skill sans dernière utilisation : affichage "Jamais utilisée".

**Preuves attendues :**
- CRUD skills fonctionnel depuis l'UI.
- Quotas affichent des % réels avec barre de progression.

---

### PHASE Z1.6 — Instructions et Vue Lane

**Objectif :** Voir toutes les instructions données, leur statut, et les derniers messages de la Lane associée.

**Tâches :**
1. **`components/InstructionList.tsx`** — Tableau de toutes les instructions avec : ID, Texte, Statut (en_cours/terminé/échec/en_attente, coloré), Lane, Date création, Dernière MAJ, Worker assigné.
2. **`components/InstructionDetail.tsx`** — Détail d'une instruction : cliquer sur une ligne pour ouvrir un panneau latéral ou une page dédiée montrant les derniers messages de la Lane, workers impliqués, skills utilisées.
3. **`components/DashboardPrincipal.tsx`** — Zone centrale du dashboard montrant les instructions actives et leurs lanes associées.
4. **Intégration dans `page.tsx`** — Onglet "Instructions" ou intégration dans le dashboard principal.

**Fichiers créés :**
- `/root/Kore-OS_WPA-next/components/InstructionList.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/InstructionDetail.tsx` (nouveau)
- `/root/Kore-OS_WPA-next/components/DashboardPrincipal.tsx` (nouveau)

**Cas limites :**
- Aucune instruction : affichage "Aucune instruction enregistrée".
- Instruction sans lane : affichage "Lane non assignée".

**Preuves attendues :**
- Liste des instructions avec statut coloré.
- Détail d'une instruction affiche les messages de sa Lane.

---

## 4. CONTRATS D'INTERFACE (avec Z2)

| Endpoint | Méthode | Données envoyées | Données reçues |
|----------|---------|------------------|----------------|
| `/api/sessions` | GET | — | Liste des sessions {id, nom, lane, statut, derniere_activite} |
| `/api/sessions` | POST | {nom, lane_id} | {id, nom, lane_id, statut, contexte_isole} |
| `/api/sessions/:id` | DELETE | — | {succès: true} |
| `/api/lanes` | GET | — | Liste des lanes {id, nom, couleur, workers[], instructions[]} |
| `/api/workers` | GET | — | Liste des workers {id, nom, role, lane_id, model_actif, statut, mission_id, narration_finalite} |
| `/api/missions` | GET | — | Liste des missions {id, titre, statut, worker_assigné, progression} |
| `/api/vps/stats` | GET | — | {cpu_pct, ram_used, ram_total, swap_pct, disk_pct} |
| `/api/skills` | GET | — | Liste des skills {id, nom, type, couleur, rôle_assigné, dernière_utilisation} |
| `/api/quotas` | GET | — | Liste des quotas {provider, tokens_min, tokens_jour, limite_min, limite_jour} |
| `/api/instructions` | GET | — | Liste des instructions {id, texte, statut, lane_id, date_creation, worker_assigné} |
| `/api/instructions/:id` | GET | — | Détail avec messages de la Lane |

---

## 5. DÉCISIONS VERROUILLÉES (basées sur les demandes utilisateur)

- Connexion simplifiée : tout champ rempli est accepté, pas de vérification de token côté serveur.
- Plusieurs sessions simultanées avec basculement à chaud.
- Lanes pour travail parallèle sans mélange de contexte.
- Couleurs par modèle IA + bordures par skill sur les messages chat.
- Données VPS temps réel sans appel IA.
- Tâches de fond 100% automatiques sans demande de reprise.

---

## 6. POINTS EN SUSPENS (questions éventuelles)

Aucun — toutes les exigences de Z1 sont couvertes par les 12 points de l'utilisateur.

---

**Prochaine zone :** Z2 (Backend API) — voir `/root/hermes-kore-fusion/zones/Z2-BACKEND-API.md`
