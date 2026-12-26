# BACKLOG — Greffes non exécutées (le plan v3 en germe)

**Statut :** les 7 greffes dérivées de la table de complémentarité (Kore 4 – Hermes 3) ont été mappées au plan d'intégration FK1-FK4 dans `ARCHITECTURE-HERMES-KORE.md`. Les greffes 1-4 vivent dans FK1-FK3 (vagues 1-2) : elles sont exécutées par délégation MCP, pas par transplantation de code. Ce document détaille ce qui RESTE — les greffes non exécutées, dans l'ordre où le plan v3 devra les prendre.

**Règle héritée du plan v2 qui a fonctionné :** chaque WP est borné, a UN critère exécutable vérifiable, produit un livrable écrit AVANT l'analyse fine, aucune dépendance circulaire entre vagues.

---

## Greffe 5 — Git-state sur les états Hermes (auditabilité, pas juste continuité)

- **Brique verdict :** 3 (Persistance — KORE dominant).
- **Problème.** Hermes mute des états en silence : cron, kanban, config des profils. La cartographie le dit noir sur blanc — Hermes n'a que de la *continuité* (state.db/mémoire/skills), elle est *muette en forensique* : impossible d'auditer l'état exact à un instant t ou de revenir en arrière proprement après une mutation erronée d'un agent.
- **Objectif.** Appliquer le rollback SHA + journal `state_commit` (`git_state.ts:11` ; `server.ts:609-612`) aux états qu'Hermes mute silencieusement. Chaque modification d'état Hermes devient un objet versionné avec historique immuable — audit a posteriori et retour arrière déterministe, à l'identique du `/etc/elo-state` de Kore.
- **Complexité estimée :** moyenne. Le composant Kore existe et est prouvé ; le travail est l'intégration — dériver les mutations d'état Hermes (cron, kanban, profils) en deltas déclaratifs commités, sans casser le prompt caching ni le hot-reload. Pas de réécriture du cœur, mais un inventaire exhaustif des points de mutation à faire d'abord (c'est l'inconnu principal).
- **Critère exécutable.** Un test où un agent Hermes modifie la config d'un profil (ou une entrée cron), puis un rollback SHA restaure l'état antérieur bit-à-bit, ET le journal `state_commit` montre la chaîne causale complète (qui/quoi/quand/quand annulé). En production : après une mutation erronée réelle, `git log` + `state_commit` suffisent à l'audit sans fouiller state.db.

## Greffe 6 — Traits sur les outils critiques seulement (compromis extensibilité/sécurité)

- **Brique verdict :** 5 (Extensibilité — HERMES dominant).
- **Problème.** Trade-off documenté des deux côtés : les garde-fous Hermes sont MOUS (invariants en prose dans le hub skill, parce que le système est extensible à chaud) ; les garde-fous Kore sont DURS en code (16 ToolAction typées, registre+build+tests) mais l'extension coûte cher. L'étude a chiffré le coin : greffer tout le cloisonnement par traits sur le dispatcher Hermes casserait la promesse d'extensibilité (refactor majeur) ; ne rien greffer laisse les ToolAction dangereuses sans garde dure.
- **Objectif.** Réserver le cloisonnement `TRAIT_ACTION_MAP` (`trait_registry.ts:17`, 24 tests) aux ToolAction **dangereuses uniquement** — sans figer le hot-reload des skills ni imposer le registre typé aux 30+ outils natifs. Un trait CONCEPTION qui s'interdit l'écriture système directe, un REALIZATION borné à l'implémentation, un EVALUATION qui décide TASK_COMPLETE — appliqués au seul sous-ensemble à risque.
- **Complexité estimée :** moyenne-haute. Le composant est prêt et testé côté Kore ; le coût est la sélection (inventaire des outils Hermes réellement dangereux — estimable vite) et le proxy de garde sans casser l'injection dynamique des toolsets (le point délicat). L'étude note que la greffe la moins chère Kore→Hermes est précisément celle-ci, mais qu'elle doit éviter l'impôt de registre sur les outils bénins.
- **Critère exécutable.** Un test où un toolset étendu à chaud (nouveau skill) fonctionne SANS enregistrement préalable (extensibilité intacte), ET où un appel d'outil classé dangereux en phase CONCEPTION est rejeté et journalisé comme infraction (garde dure active). En production : une session Hermes fraîche ne peut pas déclencher une action destructive hors trait REALIZATION.

## Greffe 7 — Sandbox conteneur (gelé volontairement, condition préalable documentée)

- **Brique verdict :** 2 (Sandbox/exécution — KORE dominant, ASTÉRISQUE).
- **Problème.** Le composant Kore est le plus abouti sur le papier — seccomp 115 + cap_drop ALL + kill de groupe (`docker-compose.yml:11-17` ; `sandbox_runner.ts:235`) — mais le **moins prouvé** : jamais exécuté en conditions réelles (pas de Docker sur le VPS, §A.3.1 ; seccomp non audité contre Playwright). Pendant ce temps, Hermes exécute `terminal` sur l'hôte VPS direct (le diagnostic a capturé un `cd` cassé, 4 tours gaspillés). Greffer un sandbox non éprouvé transformerait la confiance en un acte de foi.
- **Objectif.** Une fois le run e2e manquant obtenu : l'exécution risquée d'Hermes devient jetable via `sandbox_exile`/`TmpWorkspace` (kill de groupe `process.kill(-pid)` + watchdog 10 s + purge garantie). À court terme, FK1 donne déjà l'accès MCP à `sandbox_exile` — la greffe 7 est la généralisation conteneurisée.
- **Complexité estimée :** haute — MAIS la greffe elle-même est conditionnée par un prérequis, pas par son propre coût : le run e2e du runtime Kore complet sur machine Docker. C'est une **condition préalable documentée, pas un refus** : débloquée = la greffe devient mécanique (le composant existe).
- **Critère exécutable (double).** PRÉREQUIS : un run e2e vert du runtime Kore complet sur machine Docker (seccomp audité, notamment contre Playwright). PUIS : un test où un script hostile (fuite mémoire volontaire > seuil 85 %, boucle CPU infinie) lancé via `sandbox_exile` est tué par le kill de groupe sous watchdog 10 s ET purgé sans trace — sans compromettre l'hôte. Limite honnête documentée : memory/nproc ADVISORY seulement (§A.3.2).

## Point d'attention transversal pour le plan v3

- **Le détecteur de stale.** Front non couvert par les DEUX systèmes : le stale NIM (8 des 12 morts du 25/10) est un timeout de réponse, pas un statut HTTP — ni l'api_guard Kore ni le credential_pool Hermes ne l'attrapent. L'étude referme la boucle : « la vraie greffe LLM est un détecteur de stale + checkpoint, pas plus de rotation ». Candidat greffe 8 du v3, adossée à la greffe 1 (le watchdog/watchflow de la brique 1 est le seul à pouvoir l'attraper).
- **Le protocole du 25/10.** Toute greffe côté Hermes doit respecter « sections courtes, écriture précoce » (`0-pannes-observees.md:34`) tant que la greffe #1 n'est pas livrée — c'est elle qui supprime la dépendance.
- **Ordre de prise recommandé.** 5 → 6 → 7 : la greffe 5 est la plus mécanique (composant prouvé, intégration bornée), la 6 exige le soin du compromis extensibilité, la 7 attend son prérequis externe. Le détecteur de stale peut s'insérer en parallèle dès que la greffe 1 est livrée.

---

*Sources : `2-complementarite.md` (table de verdict, greffes prioritaires §252-264), `1-cartographie.md` (A.3.1, A.3.2, A.3.7), `0-pannes-observees.md`, `3-fusion.md` (mapping FK), livre blanc Kore-OS §3.3, §5, annexe A.*
