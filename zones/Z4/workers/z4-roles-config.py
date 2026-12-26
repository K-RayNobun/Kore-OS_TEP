#!/usr/bin/env python3
"""
Z4 Worker 2 — Roles Config (Fast)
Configure les 5 rôles de sub-agents avec leurs couleurs.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z4'
WORKER_ID = 'z4-roles-config'
WORKER_TYPE = 'Fast'

def add_entry(direction, msg_type, source, raw, status='info', extra=None):
    entry = {
        'trace_id': f'w_{WORKER_ID}_{datetime.datetime.utcnow().strftime("%Y%m%d_%H%M%S_%f")}',
        'timestamp': datetime.datetime.utcnow().isoformat() + 'Z',
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.datetime.utcnow().isoformat() + 'Z',
    }
    if extra:
        entry.update(extra)
    send_log(entry)


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z4-roles-config.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z4-roles-config', 'zone': '4', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

ROLES = [
    {'id': 'admin', 'nom': 'Administrateur', 'couleur': '#ef4444', 'responsabilites': 'Accès complet, gestion configuration, création/suppression sessions et lanes'},
    {'id': 'superviseur', 'nom': 'Superviseur/Manager', 'couleur': '#f59e0b', 'responsabilites': 'Supervision des workers, validation des missions, gestion des lanes'},
    {'id': 'worker', 'nom': 'Worker/Implémenteur', 'couleur': '#10b981', 'responsabilites': 'Implémente les changements, exécute les tâches concrètes, rapporte les erreurs'},
    {'id': 'cron_jobber', 'nom': 'Cron Jobber', 'couleur': '#3b82f6', 'responsabilites': 'Gère les tâches planifiées et récurrentes, surveillance automatique'},
    {'id': 'renseigneur', 'nom': 'Renseigneur', 'couleur': '#8b5cf6', 'responsabilites': 'Fournit des informations, recherches, synthèses, documentation'},
]

def config():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, f'Z4 Roles Config démarré — {len(ROLES)} rôles à configurer', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    config_dir = '/root/hermes-kore-fusion/config'
    os.makedirs(config_dir, exist_ok=True)
    roles_path = os.path.join(config_dir, 'roles.json')
    try:
        with open(roles_path, 'w') as f:
            json.dump({'roles': ROLES}, f, ensure_ascii=False, indent=2)
        add_entry('system_to_worker', 'file_create', WORKER_ID, f'Roles config écrit dans {roles_path}', 'success')
    except Exception as e:
        add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur écriture roles.json: {str(e)}', 'error')
    for i, role in enumerate(ROLES, 1):
        pct = int((i / len(ROLES)) * 100)
        add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z4 Roles: {pct}% — {role["nom"]} ({role["couleur"]})', 'info')
        time.sleep(0.2)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z4 Roles Config terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z4-roles-config terminé — 100%')


if __name__ == '__main__':
    config()
