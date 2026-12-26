#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z6 Worker 2 — Lane Dev (Heavy)
Modèle de données et CRUD des lanes (pistes de travail parallèle).
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z6'
WORKER_ID = 'z6-lane-dev'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z6-lane-dev.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z6-lane-dev', 'zone': '6', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

LANES = [
    {'id': 'lane-winter', 'nom': 'Lane WINTER', 'couleur': '#ef4444', 'description': 'Travaux d\'hiver — traçabilité maximale et logger', 'workers': [], 'instructions': [], 'statut': 'active'},
    {'id': 'lane-summer', 'nom': 'Lane SUMMER', 'couleur': '#10b981', 'description': 'Travaux d\'été — modifications WPA, déploiement, interface Hermes', 'workers': [], 'instructions': [], 'statut': 'active'},
]

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, f'Z6 Lane Dev démarré — {len(LANES)} lanes à créer', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    lanes_dir = f'{KORE_ROOT}/data/lanes'
    os.makedirs(lanes_dir, exist_ok=True)
    for i, lane in enumerate(LANES, 1):
        try:
            lane_path = os.path.join(lanes_dir, f"{lane['id']}.json")
            with open(lane_path, 'w') as f:
                json.dump(lane, f, ensure_ascii=False, indent=2)
            add_entry('system_to_worker', 'file_create', WORKER_ID, f"Lane {lane['nom']} créée: {lane_path}", 'success', {'zone': ZONE, 'lane_id': lane['id']})
            pct = int((i / len(LANES)) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z6 Lane: {pct}% — {lane["nom"]}', 'info')
            time.sleep(0.3)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur création lane {lane["id"]}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z6 Lane Dev terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z6-lane-dev terminé — 100%')


if __name__ == '__main__':
    dev()
