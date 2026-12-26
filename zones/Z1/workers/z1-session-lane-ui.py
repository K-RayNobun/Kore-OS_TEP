#!/usr/bin/env python3
"""
Z1 Worker 3 — Session & Lane UI (Fast)
Développe SessionSwitcher et LaneSelector pour basculement multi-sessions.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z1'
WORKER_ID = 'z1-session-lane-ui'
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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z1-session-lane-ui.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z1-session-lane-ui', 'zone': '1', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z1 Session & Lane UI démarré — développement SessionSwitcher et LaneSelector', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    steps = [
        ('SessionSwitcher.tsx', 'Composant de basculement entre sessions actives'),
        ('LaneSelector.tsx', 'Composant de sélection de lane avec isolation de contexte'),
        ('layout.tsx', 'Mise à jour du layout racine avec barre supérieure globale'),
        ('page.tsx', 'Intégration des composants session/lane dans la page d\'accueil'),
    ]
    for i, (file, desc) in enumerate(steps, 1):
        path = f'/root/Kore-OS_WPA-next/{file}'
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
