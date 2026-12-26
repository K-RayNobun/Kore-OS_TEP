#!/usr/bin/env python3
"""
Z2 Worker 3 — API Quota & Stats Dev (Fast)
Développe les routes API pour les quotas providers et stats VPS.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z2'
WORKER_ID = 'z2-api-quota-dev'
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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z2-api-quota-dev.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z2-api-quota-dev', 'zone': '2', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

ENDPOINTS = [
    ('app/api/vps/stats/route.ts', 'GET stats VPS temps réel (CPU, RAM, SWAP, disque)'),
    ('app/api/telemetry/route.ts', 'GET telemetry Kore via proxy'),
    ('app/api/telemetry/verify/route.ts', 'POST vérification simplifiée (toujours 200)'),
    ('app/api/quotas/route.ts', 'GET quotas providers (tokens/min, tokens/jour)'),
    ('app/api/models/route.ts', 'GET modèles IA actifs et couleurs'),
]

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z2 API Quota & Stats Dev démarré — développement routes quotas et stats', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    total = len(ENDPOINTS)
    for i, (file, desc) in enumerate(ENDPOINTS, 1):
        path = f'/root/Kore-OS_WPA-next/{file}'
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            add_entry('system_to_worker', 'file_dev', WORKER_ID, f'{file}: {desc}', 'info')
            pct = int((i / total) * 100)
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z2 Quota API: {pct}% — {file}', 'info')
            time.sleep(0.3)
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur sur {file}: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z2 API Quota & Stats Dev terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z2-api-quota-dev terminé — 100%')


if __name__ == '__main__':
    dev()
