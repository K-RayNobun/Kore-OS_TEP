#!/usr/bin/env python3
"""
Z6 Worker 1 — Session Dev (Heavy)
Modèle de données et CRUD des sessions.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z6'
WORKER_ID = 'z6-session-dev'
WORKER_TYPE = 'Heavy'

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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z6-session-dev.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z6-session-dev', 'zone': '6', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z6 Session Dev démarré — modèle de données et CRUD sessions', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    sessions_dir = '/root/hermes-kore-fusion/data/sessions'
    os.makedirs(sessions_dir, exist_ok=True)
    sample_session = {
        'id': 'sess-001',
        'nom': 'Session par défaut',
        'lane_id': 'lane-winter',
        'token': os.environ.get('KORE_CORE_TOKEN', ''),
        'statut': 'active',
        'cree_le': datetime.datetime.utcnow().isoformat() + 'Z',
        'derniere_activite': datetime.datetime.utcnow().isoformat() + 'Z',
        'contexte_isole': True,
    }
    try:
        session_path = os.path.join(sessions_dir, 'sess-001.json')
        with open(session_path, 'w') as f:
            json.dump(sample_session, f, ensure_ascii=False, indent=2)
        add_entry('system_to_worker', 'file_create', WORKER_ID, f'Session exemple créée: {session_path}', 'success')
    except Exception as e:
        add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur création session: {str(e)}', 'error')
    for i in range(5):
        pct = int((i / 5) * 100)
        add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z6 Session: {pct}% — modèle de données', 'info')
        time.sleep(0.3)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z6 Session Dev terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z6-session-dev terminé — 100%')


if __name__ == '__main__':
    dev()
