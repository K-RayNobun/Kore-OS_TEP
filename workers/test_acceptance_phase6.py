#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Test d'acceptation Phase 6 — KORE-OS bout-en-bout.

Scénario : l'utilisateur demande « Produis une vidéo de lancement de 2 minutes
pour le produit Client X. » Le flux complet doit se dérouler :
clarification → plan → approbation → délégation → skills de contexte →
exécution → contrôle qualité → notification de l'utilisateur.

Le test s'exécute dans un bac à sable isolé (répertoire temporaire) avec son
propre registre de classes : il ne touche jamais aux données de production et
ne dépend d'aucun état préexistant. Chaque étape est vérifiée par des
assertions ; le code de sortie est non nul en cas d'échec, donc le script peut
servir de vérification automatisée (CI ou acceptance manuelle).

Usage : python3 workers/test_acceptance_phase6.py
"""

import shutil
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


class AcceptanceError(AssertionError):
    """Raised when an acceptance step does not match the expected behaviour."""


def check(condition: bool, label: str, detail: str = "") -> None:
    """Print the step result and raise on failure, so the exit code is meaningful."""
    status = "OK " if condition else "FAIL"
    suffix = f" — {detail}" if detail else ""
    print(f"   [{status}] {label}{suffix}")
    if not condition:
        raise AcceptanceError(label)


def build_sandbox() -> Path:
    """Create an isolated data tree with a minimal, self-contained registry."""
    sandbox = Path(tempfile.mkdtemp(prefix="kore-acceptance-"))
    data = sandbox / "data"
    classes = data / "worker_classes"
    classes.mkdir(parents=True)

    # A minimal registry: the classes the engine is expected to pick from.
    classes.mkdir(parents=True, exist_ok=True)
    (classes / "registry.json").write_text(
        """
        {
          "version": "1.0",
          "classes": [
            {"id": "worker_class_motion_design", "fichier": "motion_design.json", "nom": "Motion Design", "actif": true},
            {"id": "worker_class_coding", "fichier": "coding.json", "nom": "Coding", "actif": true}
          ]
        }
        """,
        encoding="utf-8",
    )
    (classes / "motion_design.json").write_text(
        """
        {
          "id": "worker_class_motion_design",
          "nom": "Motion Design",
          "description": "Vidéo et animation motion design",
          "system_prompt": "Tu es un motion designer. {style}",
          "placeholders": [{"nom": "style"}],
          "skills": ["after_effects", "storyboard"],
          "modele_ia_defaut": "glm-4.6"
        }
        """,
        encoding="utf-8",
    )
    (classes / "coding.json").write_text(
        """
        {
          "id": "worker_class_coding",
          "nom": "Coding",
          "description": "Développement logiciel",
          "system_prompt": "Tu es un développeur.",
          "placeholders": [],
          "skills": ["typescript", "python"],
          "modele_ia_defaut": "glm-4.6"
        }
        """,
        encoding="utf-8",
    )
    return sandbox


def main() -> int:
    print("=" * 70)
    print("KORE-OS — TEST D'ACCEPTATION PHASE 6 (BOUT-EN-BOUT, ISOLÉ)")
    print("=" * 70)

    sandbox = build_sandbox()
    # The engine and the manager read KORE_ROOT at import time.
    sys.path.insert(0, str(REPO_ROOT / "workers"))
    import os
    os.environ["KORE_ROOT"] = str(sandbox)
    try:
        from task_flow_engine import TaskFlowEngine
        from worker_class_manager import WorkerClassManager

        engine = TaskFlowEngine()
        mgr = WorkerClassManager()

        # ------------------------------------------------------------------
        # 1. Objectif utilisateur
        # ------------------------------------------------------------------
        print("\n[1/8] Création de la tâche (objectif utilisateur)")
        objectif = "Produis une vidéo de lancement de 2 minutes pour le produit Client X."
        t = engine.create_task(objectif, lane_id="lane_marketing", priorite="haute")
        check(bool(t["id"]), "une tâche est créée", t["id"])
        check(t["statut"] == "en_attente", "statut initial en attente de clarification", t["statut"])

        # ------------------------------------------------------------------
        # 2. Clarification
        # ------------------------------------------------------------------
        print("\n[2/8] Clarification — questions posées au commanditaire")
        engine.ajouter_questions_clarification(t["id"], [
            "Quel style d'animation souhaitez-vous ?",
            "Quelle est la charte graphique de Client X ?",
            "Quel est le public cible ?",
        ])
        engine.repondre_clarification(t["id"], "Quel style d'animation souhaitez-vous ?",
                                      "Motion design épuré, style After Effects")
        engine.repondre_clarification(t["id"], "Quelle est la charte graphique de Client X ?",
                                      "Couleurs bleue et blanche, ton professionnel")
        engine.repondre_clarification(t["id"], "Quel est le public cible ?",
                                      "Clients entreprises B2B")
        t = engine.get_task(t["id"])
        check(t["statut"] == "en_attente" or t["statut"] == "en_cours",
              "statut cohérent après réponses", t["statut"])

        # ------------------------------------------------------------------
        # 3. Plan
        # ------------------------------------------------------------------
        print("\n[3/8] Génération du plan")
        engine.generer_plan(t["id"])
        t = engine.get_task(t["id"])
        plan = t.get("plan") or {}
        check(bool(plan.get("etapes")), "le plan contient des étapes",
              f"{len(plan.get('etapes') or [])} étape(s)")
        check(not t.get("plan_approuve"), "le plan attend l'approbation")

        # ------------------------------------------------------------------
        # 4. Approbation
        # ------------------------------------------------------------------
        print("\n[4/8] Approbation du plan par le commanditaire")
        engine.approuver_plan(t["id"], True)
        t = engine.get_task(t["id"])
        check(bool(t.get("plan_approuve")), "le plan est approuvé")

        # ------------------------------------------------------------------
        # 5. Délégation
        # ------------------------------------------------------------------
        print("\n[5/8] Délégation au worker")
        engine.deleguer_tache(t["id"])
        t = engine.get_task(t["id"])
        check(bool(t.get("worker_id")), "un worker est assigné", t.get("worker_assigne", ""))
        w = mgr.get_instance(t["worker_id"])
        check(w is not None, "l'instance du worker existe dans le registre")
        check(bool(w.get("modele_ia")), "le worker a un modèle IA", str(w.get("modele_ia")))

        # ------------------------------------------------------------------
        # 6. Skills de contexte
        # ------------------------------------------------------------------
        print("\n[6/8] Assignation des skills de contexte")
        cs = mgr.create_context_skill(
            nom="Client X — guide de marque",
            description="Charte graphique : couleurs bleue et blanche, ton professionnel, pas de superlatifs.",
            projet_id="projet_client_x",
            appris_par="systeme",
            applicable_quand="Production de tout support visuel Client X",
        )
        mgr.assign_context_skill_to_worker(t["worker_id"], cs["id"], "admin")
        w = mgr.get_instance(t["worker_id"])
        check(cs["id"] in (w.get("skills_de_contexte") or []) or
              any(s.get("id") == cs["id"] for s in (w.get("skills_de_contexte") or [])),
              "le skill de contexte est assigné au worker")

        # ------------------------------------------------------------------
        # 7. Exécution puis contrôle qualité
        # ------------------------------------------------------------------
        print("\n[7/8] Exécution de la tâche puis contrôle qualité")
        resultat = ("Vidéo de lancement rendue : 2 minutes, motion design épuré After Effects, "
                    "couleurs bleue et blanche de Client X, ton professionnel B2B.")
        engine.executer_tache(t["id"], resultat)
        t = engine.get_task(t["id"])
        check(t["statut"] in ("en_cours", "bloque"), "tâche en cours de contrôle qualité", t["statut"])
        engine.controler_qualite(t["id"], True)
        t = engine.get_task(t["id"])
        check(t["statut"] == "termine", "tâche terminée après approbation qualité", t["statut"])
        check(bool(t.get("date_completion")), "date de complétion renseignée")

        # ------------------------------------------------------------------
        # 8. Notification de l'utilisateur
        # ------------------------------------------------------------------
        print("\n[8/8] Chaîne de notification")
        notifs = engine.list_notifications(destinataire="utilisateur", non_lues_seulement=True)
        check(len(notifs) > 0, "l'utilisateur est notifié de la complétion",
              f"{len(notifs)} notification(s)")
        types = {n.get("type") for n in notifs}
        check("completion" in types, "une notification de type complétion est présente", str(types))

        print("\n" + "=" * 70)
        print("TEST D'ACCEPTATION PHASE 6 : RÉUSSI")
        print("Flux vérifié : clarification → plan → approbation → délégation")
        print("→ skills de contexte → exécution → contrôle qualité → notification.")
        print("=" * 70)
        return 0
    except AcceptanceError as exc:
        print(f"\nTEST D'ACCEPTATION PHASE 6 : ÉCHOUÉ — {exc}", file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(sandbox, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
