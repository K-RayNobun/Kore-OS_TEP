#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z5 Worker 2 — MCP Monitor (Fast)
Surveille l'activité du pont MCP Hermes 2 ↔ Kore.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
ZONE = 'Z5'
WORKER_ID = 'z5-mcp-monitor'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z5-mcp-monitor.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z5-mcp-monitor', 'zone': '5', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

def monitor():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z5 MCP Monitor démarré — surveillance pont Hermes 2 ↔ Kore', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    for cycle in range(6):
        mcp_entries = 0
        try:
            if os.path.exists(BRIDGE_LOG):
                with open(BRIDGE_LOG, 'r') as f:
                    lines = f.readlines()
                for line in lines[-100:]:  # Dernières 100 entrées
                    try:
                        entry = json.loads(line.strip())
                        if entry.get('direction') in ('hermes_to_kore', 'kore_to_hermes'):
                            mcp_entries += 1
                    except:
                        pass
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur lecture bridge.jsonl: {str(e)}', 'error')
        status = 'success' if mcp_entries > 0 else 'warning'
        add_entry('system_to_worker', 'mcp_activity_check', WORKER_ID, f'{mcp_entries} entrées MCP détectées (cycle {cycle + 1})', status, {'zone': ZONE, 'mcp_entries': mcp_entries})
        time.sleep(5)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z5 MCP Monitor terminé — 6 cycles effectués', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z5-mcp-monitor terminé — 100%')


if __name__ == '__main__':
    monitor()
