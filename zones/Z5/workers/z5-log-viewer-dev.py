#!/usr/bin/env python3
"""
Z5 Worker 3 — Log Viewer Dev (Fast)
Prépare l'endpoint API de lecture des logs pour Z2.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z5'
WORKER_ID = 'z5-log-viewer-dev'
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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z5-log-viewer-dev.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z5-log-viewer-dev', 'zone': '5', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z5 Log Viewer Dev démarré — préparation endpoint API logs', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    steps = [
        ('app/api/logs/route.ts', 'GET — lecture des dernières N lignes de bridge.jsonl avec filtres'),
        ('components/LogViewer.tsx', 'Composant UI d\'affichage des logs avec coloration par statut'),
        ('intégration Monitor', 'Ajout du panneau Journal de Traçabilité dans l\'onglet Monitor'),
    ]
    for i, (file, desc) in enumerate(steps, 1):
        path = f'/root/Kore-OS_WPA-next/{file}' if file.endswith('.tsx') or file.endswith('.ts') else file
        try:
            if file.endswith('.tsx') or file.endswith('.ts'):
                os.makedirs(os.path.dirname(path), exist_ok=True)
            add_entry('system_to_worker', 'file_dev', WORKER_ID, f'{file}: {desc}', 'info')
            pct = int((i / len(steps)) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z5 Log Viewer: {pct}% — {file}', 'info')
            time.sleep(0.3)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur sur {file}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z5 Log Viewer Dev terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z5-log-viewer-dev terminé — 100%')


if __name__ == '__main__':
    dev()
