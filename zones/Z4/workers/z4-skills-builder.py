#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z4 Worker 1 — Skills Builder (Heavy)
Crée les fichiers skill.json dans le répertoire dédié.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z4'
WORKER_ID = 'z4-skills-builder'
WORKER_TYPE = 'Heavy'

def add_entry(direction, msg_type, source, raw, status='info', extra=None):
    entry = {
        'trace_id': f'w_{WORKER_ID}_{datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")}',
        'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    if extra:
        entry.update(extra)
    send_log(entry)


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z4-skills-builder.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z4-skills-builder', 'zone': '4', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

SKILLS = [
    {'id': 'skill-cron', 'nom': 'Cron Job Supervisor', 'type': 'cron_job', 'couleur': '#3b82f6', 'role_assigne': 'cron_jobber', 'description': 'Supervise les tâches planifiées toutes les 10 minutes'},
    {'id': 'skill-deploiement', 'nom': 'Déploiement', 'type': 'deploiement', 'couleur': '#10b981', 'role_assigne': 'worker', 'description': 'Déploie des applications et services sur le VPS'},
    {'id': 'skill-monitoring', 'nom': 'Monitoring', 'type': 'monitoring', 'couleur': '#f59e0b', 'role_assigne': 'superviseur', 'description': 'Surveille la santé du système et des services'},
    {'id': 'skill-telemetry', 'nom': 'Telemetry', 'type': 'telemetry', 'couleur': '#8b5cf6', 'role_assigne': 'renseigneur', 'description': 'Collecte et diffuse les métriques système'},
    {'id': 'skill-config', 'nom': 'Configuration', 'type': 'config', 'couleur': '#ef4444', 'role_assigne': 'admin', 'description': 'Gère la configuration système et des skills'},
    {'id': 'skill-instruction', 'nom': 'Instruction', 'type': 'instruction', 'couleur': '#06b6d4', 'role_assigne': 'worker', 'description': 'Traite les instructions utilisateur et les missions'},
]

def build():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, f'Z4 Skills Builder démarré — {len(SKILLS)} skills à créer', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    skills_dir = f'{KORE_ROOT}/skills'
    for i, skill in enumerate(SKILLS, 1):
        skill_dir = os.path.join(skills_dir, skill['id'])
        try:
            os.makedirs(skill_dir, exist_ok=True)
            skill_path = os.path.join(skill_dir, 'skill.json')
            with open(skill_path, 'w') as f:
                json.dump(skill, f, ensure_ascii=False, indent=2)
            add_entry('system_to_worker', 'file_create', WORKER_ID, f"Skill {skill['nom']} créée dans {skill_dir}/skill.json", 'success', {'zone': ZONE, 'skill_id': skill['id']})
            pct = int((i / len(SKILLS)) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z4 Skills: {pct}% — {skill["nom"]}', 'info')
            time.sleep(0.3)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur création skill {skill["id"]}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z4 Skills Builder terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z4-skills-builder terminé — 100%')


if __name__ == '__main__':
    build()
