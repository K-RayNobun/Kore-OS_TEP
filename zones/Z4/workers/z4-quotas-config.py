#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z4 Worker 3 — Quotas Config (Fast)
Configure les quotas providers et les modèles IA avec couleurs.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z4'
WORKER_ID = 'z4-quotas-config'
WORKER_TYPE = 'Fast'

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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z4-quotas-config.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z4-quotas-config', 'zone': '4', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

QUOTAS = {
    'providers': [
        {'id': 'nvidia', 'nom': 'NVIDIA NIM', 'couleur': '#76b900', 'limite_min': 60, 'limite_jour': 50000, 'modeles': ['gpt-oss-120b', 'nemotron-3.5-super-vl-120b-a12b']},
        {'id': 'deepseek', 'nom': 'DeepSeek', 'couleur': '#ff6b35', 'limite_min': 100, 'limite_jour': 100000, 'modeles': ['deepseek-v4.1-flash']},
    ]
}

KORE_CONN = {
    'gateway_url': 'http://206.72.195.234:8082',
    'token': os.environ.get('KORE_CORE_TOKEN', ''),
    'port': 8082,
    'protocole': 'http'
}

BACKGROUND_TASKS = {
    'tâches': [
        {'id': 'rotation-logs', 'nom': 'Rotation des logs bridge.jsonl', 'frequence_min': 10, 'actif': True},
        {'id': 'verification-sante-kore', 'nom': 'Vérification santé Kore', 'frequence_min': 5, 'actif': True},
        {'id': 'backup-bridge-jsonl', 'nom': 'Backup bridge.jsonl', 'frequence_min': 30, 'actif': True},
        {'id': 'surveillance-swap', 'nom': 'Surveillance swap', 'frequence_min': 2, 'actif': True},
    ]
}

def config():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z4 Quotas Config démarré — configuration quotas, modèles et connexion Kore', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    config_dir = f'{KORE_ROOT}/config'
    os.makedirs(config_dir, exist_ok=True)
    files = [
        (os.path.join(config_dir, 'quotas.json'), QUOTAS, 'quotas'),
        (os.path.join(config_dir, 'kore-connection.json'), KORE_CONN, 'connexion Kore'),
        (os.path.join(config_dir, 'background-tasks.json'), BACKGROUND_TASKS, 'tâches de fond'),
    ]
    for i, (path, data, label) in enumerate(files, 1):
        try:
            with open(path, 'w') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            add_entry('system_to_worker', 'file_create', WORKER_ID, f'{label} écrit dans {path}', 'success')
            pct = int((i / len(files)) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z4 Quotas: {pct}% — {label}', 'info')
            time.sleep(0.3)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur écriture {label}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z4 Quotas Config terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z4-quotas-config terminé — 100%')


if __name__ == '__main__':
    config()
