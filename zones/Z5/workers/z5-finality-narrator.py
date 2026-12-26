#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Worker de narration de finalite Z5 stateless — exécuté par cron.
Met à jour narration_finalite des workers une fois, puis quitte.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time
from datetime import datetime, timezone
BRIDGE_LOG = f"{KORE_ROOT}/data/logs/bridge.jsonl"
WORKERS_DIR = f"{KORE_ROOT}/data/workers"
SKILLS_INDEX = f"{KORE_ROOT}/data/skills/skills_index.json"
ROLES_CONFIG = f"{KORE_ROOT}/data/skills/roles_config.json"


def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)


def load_json(path, default=None):
    if os.path.exists(path):
        with open(path, "r") as f:
            return json.load(f)
    return default


NARRATION_TEMPLATES = {
    "admin": "Ce worker supervise l'ensemble du système fusion Hermes+Kore. Il prend les décisions finales sur l'allocation des ressources, le déploiement des workers et la résolution des blocages. L'utilisateur peut suivre l'état global du tableau de bord sans intervention manuelle.",
    "superviseur": "Ce worker coordonne les activités des workers de la lane. Il suit la progression des tâches, valide les livrables et remonte les blocages. L'utilisateur sait exactement qui fait quoi et où en est chaque mission.",
    "worker": "Ce worker implémente les changements demandés : écriture de code, modification de fichiers, build et déploiement. L'utilisateur voit les modifications concrètes appliquées sur le système sans avoir à exécuter lui-même les commandes.",
    "cron_jobber": "Ce worker exécute les tâches de fond récurrentes : surveillance système, rotation des logs, sauvegarde du bridge.jsonl. L'utilisateur n'a jamais à demander s'il faut reprendre une tâche de fond : elle tourne automatiquement à 100%.",
    "renseigneur": "Ce worker collecte des informations, effectue de la recherche et de la veille. Il alimente le système en données externes et produit des rapports d'analyse. L'utilisateur dispose d'informations à jour pour prendre des décisions.",
}

SKILL_NARRATION_SUFFIX = {
    "agent-initiation": " Chaque nouveau worker passe par cette skill au démarrage pour déclarer son rôle et s'enregistrer dans le système.",
    "cron-supervisor": " Cette skill supervise la rotation des workers toutes les 10 minutes et génère les rapports de progression.",
    "spec-architect": " Cette skill rédige les plans d'implémentation par phases avec zones indépendantes pour le développement parallèle.",
    "vps-orchestrator": " Cette skill orchestre les travailleurs sur le VPS, gère les classes Fast/Heavy/Monitor/Writer et les déploiements.",
    "hermes-agent": " Cette skill configure, thème, étend et orchestre Hermes Agent avec le pont MCP vers Kore.",
    "kore-os": " Cette skill gère le projet Kore-OS (TEP, WPA, upgrade) et son intégration avec Hermes.",
}


def write_trace_entry(direction, msg_type, source, raw, status="success", extra=None):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    if extra:
        entry.update(extra)
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)
    return entry["trace_id"]


def process_workers():
    skills_index = load_json(SKILLS_INDEX, {"skills": []})
    roles_config = load_json(ROLES_CONFIG, {"roles": []})

    skill_colors = {}
    for s in skills_index.get("skills", []):
        skill_colors[s["id"]] = s.get("couleur_bordure", "#6b7280")

    role_colors = {}
    for r in roles_config.get("roles", []):
        role_colors[r["id"]] = r.get("couleur", "#6b7280")

    updated = []

    if not os.path.exists(WORKERS_DIR):
        return updated

    for fname in os.listdir(WORKERS_DIR):
        if not fname.endswith(".json"):
            continue
        fpath = os.path.join(WORKERS_DIR, fname)
        with open(fpath, "r") as f:
            worker = json.load(f)

        old_narration = worker.get("narration_finalite", "")
        new_narration = generate_narration(worker)

        if old_narration != new_narration:
            worker["narration_finalite"] = new_narration
            worker["derniere_maj"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")

            with open(fpath, "w") as f:
                json.dump(worker, f, indent=2, ensure_ascii=False)

            trace_id = write_trace_entry(
                "system_to_worker",
                "narration_updated",
                "z5-finality-narrator",
                "Narration de finalité mise à jour pour worker %s (rôle: %s)" % (worker.get("id", fname), worker.get("role")),
                "success",
                {
                    "worker_id": worker.get("id", fname),
                    "role": worker.get("role"),
                    "lane_id": worker.get("lane_id"),
                    "narration_length": len(new_narration),
                },
            )
            updated.append({
                "worker_id": worker.get("id", fname),
                "trace_id": trace_id,
                "role": worker.get("role"),
            })

    return updated


def generate_narration(worker):
    role = worker.get("role", "worker")
    lane_id = worker.get("lane_id", "non assignée")
    skills_utilisees = worker.get("skills_utilisees", [])

    base = NARRATION_TEMPLATES.get(role, NARRATION_TEMPLATES["worker"])

    details = "\n\nContexte : Lane %s. Modèle actif : %s. Statut : %s." % (lane_id, worker.get('model_actif', 'N/A'), worker.get('statut', 'IDLE'))

    skill_suffixes = ""
    for skill_id in skills_utilisees:
        suffix = SKILL_NARRATION_SUFFIX.get(skill_id, "")
        if suffix:
            skill_suffixes += suffix

    narration = base + details + skill_suffixes
    return narration


def main():
    add_entry("system_to_worker", "worker_start", "z5-finality-narrator", "Worker de narration de finalité Z5 demarre")
    updated = process_workers()
    if updated:
        add_entry("system_to_worker", "narrations_updated", "z5-finality-narrator", "%d narration(s) de finalité mise(s) à jour" % len(updated), "success")
    else:
        add_entry("system_to_worker", "narrations_updated", "z5-finality-narrator", "Aucune narration mise à jour", "info")

    PROGRESS_FILE = f"{KORE_ROOT}/cron/monitoring/z5-finality-narrator.progress"
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z5-finality-narrator', 'zone': '5', 'progress_pct': 100, 'detail': 'Termine', 'updated_at': datetime.now(timezone.utc).isoformat()}, f)

    add_entry("system_to_worker", "worker_complete", "z5-finality-narrator", "Worker termine avec succs")


if __name__ == '__main__':
    main()