# ARCHITECTURE HERMES × KORE — Fusion option A

**Statut :** document de référence de la fusion option (A) « Hermes shell + Kore cerveau via MCP ».
**Date :** 2026-10-25.
**Base :** étude `/root/tmp/hermes-kore-study/` (VERDICT, sections 1-3), livre blanc Kore-OS (§4 moteur d'orchestration, §7 Control Center PWA, §9 perspectives).

**Verdict source :**
- L'option (A) est la seule architecture que les faits soutiennent — les forces des deux systèmes sont réelles mais orthogonales.
- Hermes : harness d'interface et d'orchestration éprouvé en production (gateway 75 h, pool 52 rotations, multi-surfaces) — mais ni sandbox dur, ni missions multi-jours, ni traits, ni git-state.
- Kore : exactement ces quatre actifs (WP1-WP5, conformes au recalcul WP9) — mais une seule surface PWA, zéro test e2e du runtime, pool mono-fournisseur.
- Le MCP rend l'union quasi gratuite : les outils Kore existent côté serveur, Hermes consomme déjà du MCP nativement — rien à réécrire, seulement à brancher.
- Complexité : faible. Risque : faible (aucune des deux bases n'est modifiée ; l'échec n'isole rien). Délai : jours.

---

## 1. Le schéma cible — Hermes shell + Kore cerveau

**Principe directeur :** aucune fusion de code.
- Hermes reste le shell opérateur : interfaces, skills, chaîne LLM.
- Kore reste le moteur de missions : boucle multi-jours, traits, sandbox, git-state, vault, Kaizen.
- Le seul pont est le protocole MCP, natif des deux côtés.
- Le serveur MCP de Kore tourne déjà avec 4 outils : `git_state_checkpoint`, `sandbox_exile`, `patch`, `vault_put/get`.
- Hermes a un client MCP intégré qui découvre les outils au démarrage et les injecte dans tous les toolsets.

```
┌─────────────────────────────── OPÉRATEUR ───────────────────────────────┐
│                                                                        │
│   Telegram ◄────► CLI ◄────► Desktop          PWA Control Center (Kore)│
│      ▲              surfaces Hermes           ▲  thinking feed WS      │
└──────┼─────────────────────────────────────────┼──────────────────────┘
       │ messages / alertes push                  │ /api/v1/stream/cognition
       │                                         │ push VAPID (SUSPENDED/FAILED)
┌──────▼─────────────────────────────────────────┴──────────────────────┐
│                        HERMES — LE SHELL (harnais d'interface)         │
│                                                                         │
│  · Surfaces natives : Telegram, CLI, desktop, web dashboard             │
│  · Skills (23 rép. procédures, hot-reload, auto-apprentissage)          │
│  · Chaîne LLM éprouvée : credential pool 2 clés NIM + cooldown HTTP     │
│    par statut + fallback openrouter (52 rotations, 0 échec 429 observé) │
│  · Workers de délégation, gateway longue durée, prompt caching          │
│  · Skill `kore-missions` : heuristique de routage                       │
│        (>2 h ou besoin de persistance → Kore ; sinon → Hermes direct)   │
│                                                                         │
│        Client MCP natif : discover_mcp_tools() au boot,                  │
│        préfixe mcp_kore_*, injection dans TOUS les toolsets               │
└──────────────────────────────┬──────────────────────────────────────────┘
                               │  MCP transport STDIO (subprocess)
                               │  bloc `mcp_servers: kore:` dans config.yaml
                               │  secrets via `env:` explicite, jamais hérités
┌──────────────────────────────▼──────────────────────────────────────────┐
│                     KORE — LE CERVEAU (moteur de missions)               │
│                                                                         │
│  · Boucle de missions multi-jours : checkpoints toutes les 5 itérations, │
│    snapshot FULL .tar.gz sur suspension, réhydratation au resume,        │
│    crash recovery au boot                                               │
│  · Traits Registry : CONCEPTION / REALIZATION / EVALUATION               │
│    (TRAIT_ACTION_MAP, 16 ToolAction typées)                             │
│  · Sandbox : namespaces/cgroups, kill de groupe, watchdog 10 s, purge    │
│  · Git-state /etc/elo-state : commit/rollback SHA, journal forensique    │
│  · Vault AES-256-GCM (IV frais par écriture, authTag strict)             │
│  · Journal SQLite double (decisions / processes), Thinking Feed IPC      │
│  · Kaizen/ : rapports de mission, rétrospectives, métriques modèles      │
│  · Fastify REST + WS, BullMQ, push VAPID, escrow Human-in-the-Loop      │
└─────────────────────────────────────────────────────────────────────────┘
```

### 1.1 Pourquoi stdio et pas HTTP

- Le transport stdio lance le process MCP Kore comme subprocess d'Hermes.
- Aucun port à ouvrir sur le VPS : les 4 FAIL hardening WP12 restent hors d'atteinte, la gateway Kore n'est pas exposée à Internet.
- Reconnexion automatique avec backoff (5 retries, max 60 s).
- Découverte idempotente au démarrage : `discover_mcp_tools()` appelle `list_tools()` et enregistre chaque outil sous `mcp_kore_{outil}`.
- Échec d'un serveur MCP isolé des autres serveurs MCP éventuels.

```yaml
# ~/.hermes/config.yaml — bloc unique à ajouter (FK1)
mcp_servers:
  kore:
    command: <process MCP Kore>        # transport stdio
    args: [...]
    env:                                # secrets explicites, env filtré
      KORE_VAULT_MASTER_KEY: "..."      # jamais l'env hérité
```

**Prérequis unique :** le paquet Python `mcp` installé côté Hermes (`pip install mcp`), sinon MCP silencieusement désactivé — premier point de contrôle de FK1.

### 1.2 Les vagues d'exposition des outils MCP Kore

- **Vague 0 (déjà là)** : `git_state_checkpoint` (commit|rollback|status), `sandbox_exile`, `patch`, `vault_put/get` — utilisables immédiatement : checkpoint d'état avant mission, exil de process, application contrôlée de patch LLM, secrets.
- **Vague 1 (le cœur du pilotage, FK1)** : les actions de mission du dispatcher — start/pause/resume/cancel + budget + priorité + statut/snapshot, le pendant des routes Fastify `server.ts:438-533` exposées en MCP. C'est ce qui transforme Hermes en télécommande de missions multi-jours (`mcp_kore_executeTask` et ses actions).
- **Vague 2 (lecture seule)** : `GET /api/v1/state/log` (forensique), stats summary, thinking feed historisé — pour qu'Hermes *rapporte* l'état d'une mission sans poller le gateway.
- **Ce qui reste interne** : les ToolAction d'exécution de la boucle Kore — le moteur les utilise lui-même ; les exposer n'apporte rien à Hermes et gonflerait l'index d'outils (le diagnostic §2.1 a mesuré ce que chaque token du prompt système coûte à CHAQUE tour).

### 1.3 Sécurité du pont

- Env filtré côté client MCP Hermes : les secrets Kore passent explicitement via `env:`, jamais par l'environnement hérité.
- Redaction des credentials dans les messages d'erreur (native-mcp.md:162-190) — cohérent avec le vault AES-256-GCM de Kore.
- La clé maître du vault transite par la config Hermes, jamais dans un dépôt.

---

## 2. Le flux d'une mission déléguée de bout en bout

Scénario nominal : l'opérateur écrit sur Telegram « lance une mission de refactor sur X, préviens-moi quand c'est suspendu ».

1. **Telegram → Hermes.** Le message entre par une surface Hermes. Le skill `kore-missions` s'applique : l'heuristique tranche la délégation (durée > 2 h, ou besoin de persistance/checkpoint → Kore ; interaction directe → Hermes). La chaîne LLM Hermes (pool de clés + fallback) interprète l'intention.
2. **Hermes → `mcp_kore_executeTask`.** Hermes traduit l'intention en appels d'outils MCP Kore. L'action start démarre la mission avec un objectif et un budget. Avant l'action à risque, `mcp_kore_git_state_checkpoint` (action commit) enregistre le point de restauration dans `/etc/elo-state`.
3. **Mission Kore.** La boucle Kore prend le relais sur des heures ou des jours :
   - alternance de traits — CONCEPTION décompose sans écrire, REALIZATION implémente via patch chirurgical dans le sandbox, EVALUATION valide et décide TASK_COMPLETE ;
   - cycle itératif test-et-patch borné : seuil 10 échecs consécutifs → suspension ;
   - checkpoints toutes les 5 itérations dans le journal SQLite double (table `decisions` : UUID, contexte, thinking process brut ; table `processes` : stdout/stderr/exit code/PID).
4. **Thinking feed IPC.** Chaque jeton de pensée, changement d'objectif et validation diffuse sur la salle WebSocket `/api/v1/stream/cognition` (IPC Zod admin↔gateway) vers la PWA Control Center — l'opérateur suit la cognition en direct, capacité que Telegram n'a pas.
5. **Suspension (escrow).** Au seuil (ambiguïté critique, 10 cycles d'échec, saturation ressources ≥ 85 % RAM), le moteur bascule RUNNING → `SUSPENDED_FOR_HUMAN_DECISION` : état partiel mis sous séquestre (snapshot FULL `.tar.gz`), `human_escrow_webhook` émet l'alerte prioritaire.
6. **Alerte push + Telegram.** L'événement part sur DEUX canaux avec un **id de mission commun** :
   - push VAPID vers la PWA (déclencheurs seuils critiques + SUSPENDED/FAILED) ;
   - message Telegram via le pont FK3 — la mission déléguée notifie déjà par construction.
   L'opérateur peut répondre depuis l'un ou l'autre.
7. **Reprise depuis le téléphone.** L'opérateur émet une directive de réconciliation : `POST /api/v1/escrow/reconcile` depuis la PWA, ou message Telegram (« reprends avec la directive Y ») qu'Hermes traduit en action resume. La mission se réhydrate depuis le snapshot et reprend.
8. **Survie aux pannes.**
   - Si le process Hermes meurt ou redémarre : la mission Kore continue (le subprocess MCP est réattaché au boot via découverte idempotente).
   - Si le process Kore meurt : le crash recovery réévalue la table des tâches au démarrage OpenRC et réordonnance par priorité.
   - Le travail n'est jamais perdu — c'est LE manque le plus coûteux d'Hermes qui disparaît (mortalité worker 20 % mesurée le 25/10, mort par le transport LLM).
9. **Rapport Kaizen.** À l'achèvement, `writeMissionReport` (collector.ts:131, étendu FK4 aux missions déléguées) compile le rapport exhaustif — décisions, actions correctives, résultats — versionné dans le dépôt Git d'archivage et vivant dans `kaizen/missions/`, avec la **provenance Hermes** marquée. Les métriques du pool réel (taux 429, rotations, latences NIM) alimentent `kaizen/models-metrics.md`.
10. **Boucle d'apprentissage croisée.** Les leçons de la mission deviennent : rétrospective `kaizen/retrospectives/` côté Kore, skill éventuel côté Hermes — les deux mécanismes symétriques se nourrissent (FK4).

**Critère exécutable FK1 (le flux doit le prouver sur UNE mission réelle de plusieurs heures) :**
- la mission survit à un redémarrage du process Hermes (checkpoint + snapshot réhydratés au resume) ;
- le rapport vit dans `kaizen/missions/` ;
- l'opérateur reçoit la notification Telegram de suspension.

---

## 3. Frontières de responsabilité — ce que chaque système garde

**Règle :** le MCP est le SEUL pont. Aucun des deux dépôts n'est modifié dans son cœur.

- Hermes ne lit jamais la SQLite de Kore ; Kore ne touche jamais Telegram.
- La PWA n'est pas une concurrente de Telegram : la PWA reste LA console de pilotage détaillé (thinking feed, forensique, daemons), Telegram devient le canal d'alerte.
- Les deux se rejoignent sur l'id de mission commun (critère FK3).

| Domaine | HERMES garde (le shell) | KORE garde (le cerveau) |
|---|---|---|
| Interfaces | Telegram, CLI, desktop, web dashboard — toutes les surfaces parlées à l'humain | PWA Control Center — console de pilotage DÉTAILLÉE, pas un canal d'alerte |
| Procédures | Skills markdown, hot-reload, auto-apprentissage (23 rép.) | — (l'habillage des missions vient des skills Hermes) |
| Chaîne LLM | Credential pool (rotation inter-clés, cooldown par statut HTTP, fallback cross-provider openrouter), choix des modèles, prompt caching | api_guard en aval — MAIS (FK2) soit consomme le LLM à travers Hermes en mission déléguée, soit porte le schéma de pool dans `api_guard_middleware.ts` en gardant le chargement chiffré vault |
| Missions longues | Heuristique de délégation (skill `kore-missions`) ; rien de multi-jours en interne | Boucle multi-jours ENTIÈRE : checkpoints, snapshots, réhydratation, crash recovery, file BullMQ, priorités |
| Exécution risquée | Appels d'outils à travers le pont uniquement | Sandbox (namespaces/cgroups, kill de groupe, watchdog, purge), `security_guard`/`command_validator` (path jail, filtrage AST des commandes) |
| État | Ses propres états (state.db, mémoire, config profils) — point aveugle : mutation silencieuse, greffe 5 en backlog | Git-state `/etc/elo-state` (commit/rollback SHA, journal `state_commit`), journal SQLite double, snapshots |
| Secrets | `.env` (faiblesse documentée : clair) — le vault Kore devient la référence via `vault_put/get` MCP | Vault AES-256-GCM — source de vérité des secrets, clé maître via `env:` du pont |
| Qualité / apprentissage | Skills (leçons côté Hermes) | `kaizen/` : rapports de mission, rétrospectives, métriques modèles |
| Arbitrage humain | Le relais Telegram de l'alerte | Le protocole escrow (séquestre d'état, directive de réconciliation) |
| Traits | — (le hot-reload des skills est préservé ; greffe 6 en backlog pour les seuls outils critiques) | Registry CONCEPTION/REALIZATION/EVALUATION appliqué à toute tâche déléguée |

**Ce que personne ne fusionne :**
- Le noyau Python d'Hermes (~2,5 Mo, multi-plateforme) et le cœur TypeScript Kore (Zod, conteneurs read-only) restent deux bases stables.
- Option (C) — fusion profonde module-par-module : ÉCARTÉE par le VERDICT. Programme de réécriture au trimestre+, risque de casser les deux invariants (prompt caching Hermes vs jetabilité totale Kore), bénéfice (« un seul dépôt ») sans besoin exprimé.
- Option (B) — Kore OS hôte, Hermes embarqué dans son runtime : REPORTÉE jusqu'à un e2e vert du runtime Kore sur machine Docker. Trois faits l'affaiblissent : le runtime complet n'a jamais été testé bout en bout (pas de Docker sur le VPS, seccomp non audité) ; l'IPC Zod est conçu pour admin↔gateway, pas pour héberger un process Python ; la PWA vanilla n'égale pas Telegram.

---

## 4. Les 7 greffes de l'étude mappées aux FK1-FK4 + backlog

La section 2 de l'étude (table de complémentarité : **Kore 4 – Hermes 3**) a dérivé 7 greffes classées gain/coût. Le plan FK les exécute par délégation MCP plutôt que par transplantation de code quand c'est le moins cher — les deux axes où Kore domine le plus fort (orchestration longue durée, secrets chiffrés) sont exactement les deux où Hermes a prouvé sa faiblesse ce jour-là (workers morts sans filet, `.env` en clair).

| # | Greffe (brique verdict) | Où elle vit dans le plan | Statut |
|---|---|---|---|
| 1 | **Checkpoint/snapshot workers** (brique 1, Kore) | **FK1** — résolue par DÉLÉGATION : la persistance n'est pas greffée sur les workers Hermes, c'est la mission qui part vivre dans le moteur Kore (checkpoints 5 it., snapshot FULL sur suspension, restore budgeté). La mortalité de 20 % devient du travail repris au lieu de travail perdu. | Vague 1 |
| 2 | **Pool chiffré AES-256-GCM** (brique 6, Kore) | **FK2** — le vault Kore devient la référence secrets via `vault_put/get` MCP ; la voie (b) de FK2 porte le schéma de pool Hermes dans `api_guard_middleware.ts` EN GARDANT le chargement chiffré vault (format « clair dégradé » admis si clé maître absente, pour ne pas bloquer le boot). | Vague 1 |
| 3 | **Bascule cross-provider Kore** (brique 7, Hermes) | **FK2** — rotation inter-clés + cooldown par statut + fallback openrouter (`config.yaml:5-7`) : le scénario `all exhausted` du jour (12:14, 12:40) doit devenir impossible. La mécanique de rotation existe déjà (`api_guard_middleware.ts:275`), il manque l'étage fournisseur suivant (zhipu→gemini existe côté LLM core, à généraliser au pool). | Vague 1 |
| 4 | **Thinking feed WS + intervention mid-run** (brique 4, Hermes) | **FK3** — exposées comme canal SECONDAIRE derrière l'interface Hermes (`server.ts:1020,1035`) : la PWA reste la console détaillée, Telegram devient le canal d'alerte, id de mission commun. SANS exposer la gateway tant que les 4 FAIL WP12 ne sont pas remédiés. | Vague 2 |
| — | **Documentation Kaizen partagée** (transverse) | **FK4** — rapport de mission avec provenance Hermes, rétrospective dédiée intégration, skill `kore-missions`, `models-metrics.md` alimenté par le pool réel (métriques du jour : 52 rotations, 2 épuisements). | Vague 3 |
| 5 | **Git-state sur les états Hermes** (brique 3, Kore) | **BACKLOG** — les états mutés en silence (cron, kanban, config profils) passent sous rollback SHA + journal `state_commit`. | v3 |
| 6 | **Traits sur les outils critiques seulement** (brique 5, Hermes) | **BACKLOG** — cloisonnement `TRAIT_ACTION_MAP` réservé aux ToolAction dangereuses, sans figer le hot-reload des skills (compromis entre les deux trade-offs documentés). | v3 |
| 7 | **Sandbox conteneur** (brique 2, Kore*) | **BACKLOG, gelé volontairement** — le composant le plus abouti sur le papier mais jamais exécuté (pas de Docker sur le VPS, §A.3.1) ; débloqué par le run e2e manquant. À court terme, FK1 donne l'accès à `sandbox_exile` via MCP. | v3 |

### 4.1 Pourquoi cet ordre

- **FK1 d'abord** parce qu'il est gratuit en développement (tout existe des deux côtés) et qu'il valide ou invalide l'architecture entière en une semaine.
- **FK2 suit** car il attaque le seul risque de production observé du jour (20 % de mortalité worker par le transport LLM, dont le scénario `all exhausted` des clés NIM).
- **FK3** n'a de sens qu'une fois les missions déléguées réelles (il faut un flux d'alertes réel à router).
- **FK4 capitalise** : on documente des faits observés, pas des intentions.
- Si FK1 échoue, les leçons alimentent quand même Kaizen — le plan est sans impasse.

### 4.2 Contrainte transversale héritée du 25/10

- Toute greffe côté Hermes doit respecter le protocole « sections courtes, écriture précoce » (`0-pannes-observees.md:34`) tant que la greffe #1 n'est pas livrée.
- C'est elle qui supprime la dépendance à ce protocole : une fois les missions checkpointées par Kore, la mortalité transport n'impose plus d'écrire tôt par précaution.

### 4.3 Le point d'attention pour la suite

- Le front non couvert des deux côtés : le **stale NIM** (8 des 12 morts du jour) — un timeout de réponse, pas un statut HTTP ; ni l'api_guard Kore ni le credential_pool Hermes ne l'attrapent.
- La vraie greffe LLM restante est un **détecteur de stale + checkpoint**, pas plus de rotation — candidat greffe 8, détaillé dans `BACKLOG-GreffES.md` avec les greffes 5-7.

Le détail des greffes 5-7 (objectif, complexité, critère exécutable) vit dans `BACKLOG-GreffES.md` — c'est le plan v3 en germe.

---

## 5. Ce que l'architecture apporte à chacun

**À Hermes (via le pont) :**
- Un sandbox dur : aujourd'hui `terminal` s'exécute sur l'hôte VPS direct ; via `sandbox_exile`/`TmpWorkspace` de Kore (kill de groupe + watchdog 10 s + purge garantie), l'exécution risquée devient jetable. Limite honnête : memory/nproc ADVISORY seulement (§A.3.2).
- Des missions persistantes multi-jours : LE manque le plus coûteux — la boucle Kore offre la persistance que la gateway n'a pas pour le travail long.
- Les traits : CONCEPTION/REALIZATION/EVALUATION appliqués à toute tâche déléguée (garde dispatcher + bascules journalisées).
- Le git-state : point de restauration `/etc/elo-state` avant toute action à risque, rollback forensique via table `state_commit`.

**À Kore (via le pont) :**
- L'interface Telegram existante d'Hermes : la faiblesse n°1 de Kore en surface (une seule PWA vanilla inachevée) disparaît — Telegram, CLI, desktop, web dashboard deviennent des consoles de mission.
- Les skills : 23 répertoires de procédures éprouvées — les missions Kore sont lancées et habillées par des procédures métier.
- Le credential pool pour l'`api_guard` : le point dur mesuré du jour (`all exhausted` à 12:14 et 12:40) — le pool Hermes fait la rotation inter-clés avec cooldown par statut HTTP, et le fallback openrouter est configuré. Complémentarité exacte : la faiblesse A.3.3 de Kore est la force B.1 d'Hermes.

---

*Sources : `VERDICT.md`, `3-fusion.md` (§3.1-3.3), `2-complementarite.md` (table de verdict + greffes prioritaires), `1-cartographie.md` (A.1, A.3), `0-pannes-observees.md` (métriques du jour), livre blanc Kore-OS §4.1-4.4, §7.1-7.4, §8-9, annexe A.*
