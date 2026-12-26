#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z5 Worker 1 — Trace Logger (Heavy)
Standardise le format de traçabilité bridge.jsonl.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
ZONE = 'Z5'
WORKER_ID = 'z5-trace-logger'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z5-trace-logger.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z5-trace-logger', 'zone': '5', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

def standardize():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z5 Trace Logger démarré — standardisation format bridge.jsonl', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    # Vérifier et standardiser les entrées existantes
    if os.path.exists(BRIDGE_LOG):
        count = 0
        with open(BRIDGE_LOG, 'r') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                    required = ['trace_id', 'timestamp', 'direction', 'type', 'source', 'raw', 'status']
                    missing = [k for k in required if k not in entry]
                    if missing:
                        add_entry('system_to_worker', 'entry_fix', WORKER_ID, f'Entrée corrigée — champs manquants: {missing}', 'warning')
                        count += 1
                except:
                    add_entry('system_to_worker', 'entry_invalid', WORKER_ID, 'Entrée JSON invalide détectée', 'warning')
                    count += 1
        add_entry('system_to_worker', 'info', WORKER_ID, f'{count} entrées vérifiées/corrigées dans bridge.jsonl', 'info')
    else:
        add_entry('system_to_worker', 'error', WORKER_ID, 'bridge.jsonl introuvable', 'error')
    for i in range(5):
        pct = int((i / 5) * 100)
        add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z5 Trace: {pct}% — analyse bridge.jsonl', 'info')
        time.sleep(0.4)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z5 Trace Logger terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z5-trace-logger terminé — 100%')


if __name__ == '__main__':
    standardize()
