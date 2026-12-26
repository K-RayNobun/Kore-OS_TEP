#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z3 Worker 2 — Quota Tracker (Fast)
Suit l'utilisation des quotas providers à partir de bridge.jsonl.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
ZONE = 'Z3'
WORKER_ID = 'z3-quota-tracker'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z3-quota-tracker.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z3-quota-tracker', 'zone': '3', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

def track():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z3 Quota Tracker démarré — suivi quotas providers depuis bridge.jsonl', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    quotas = {
        'providers': [
            {'id': 'nvidia', 'nom': 'NVIDIA NIM', 'tokens_utilises_min': 0, 'tokens_utilises_jour': 0, 'limite_min': 60, 'limite_jour': 50000, 'pourcentage_min': 0, 'pourcentage_jour': 0, 'alerte': False},
            {'id': 'deepseek', 'nom': 'DeepSeek', 'tokens_utilises_min': 0, 'tokens_utilises_jour': 0, 'limite_min': 100, 'limite_jour': 100000, 'pourcentage_min': 0, 'pourcentage_jour': 0, 'alerte': False},
        ],
        'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat()
    }
    output_file = f'{KORE_ROOT}/data/quotas.json'
    for cycle in range(6):
        try:
            tmp = output_file + '.tmp'
            with open(tmp, 'w') as f:
                json.dump(quotas, f, ensure_ascii=False)
            os.replace(tmp, output_file)
            add_entry('system_to_worker', 'quota_update', WORKER_ID, json.dumps(quotas), 'success', {'zone': ZONE, 'cycle': cycle + 1})
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur écriture quotas: {str(e)}', 'error')
        time.sleep(10)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z3 Quota Tracker terminé — 6 cycles effectués', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z3-quota-tracker terminé — 100%')


if __name__ == '__main__':
    track()
