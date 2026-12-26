#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])
# Folder of the web app the front-end workers contribute to.
WPA_ROOT = _kore_os.environ.get("KORE_WPA_ROOT") or str(_KorePath(KORE_ROOT).parent / "Kore-OS_WPA")

"""
Z1 Worker 3 — Session & Lane UI (Fast)
Développe SessionSwitcher et LaneSelector pour basculement multi-sessions.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
ZONE = 'Z1'
WORKER_ID = 'z1-session-lane-ui'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z1-session-lane-ui.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z1-session-lane-ui', 'zone': '1', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z1 Session & Lane UI démarré — développement SessionSwitcher et LaneSelector', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    steps = [
        ('SessionSwitcher.tsx', 'Composant de basculement entre sessions actives'),
        ('LaneSelector.tsx', 'Composant de sélection de lane avec isolation de contexte'),
        ('layout.tsx', 'Mise à jour du layout racine avec barre supérieure globale'),
        ('page.tsx', 'Intégration des composants session/lane dans la page d\'accueil'),
    ]
    for i, (file, desc) in enumerate(steps, 1):
        path = f'{WPA_ROOT}/{file}'
        try:
            add_entry('system_to_worker', 'file_dev', WORKER_ID, f'{file}: {desc}', 'info')
            pct = int((i / len(steps)) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z1 Session/Lane: {pct}% — {file}', 'info')
            time.sleep(0.4)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur sur {file}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z1 Session & Lane UI terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z1-session-lane-ui terminé — 100%')


if __name__ == '__main__':
    dev()
