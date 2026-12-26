#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

"""
Worker de pont MCP stateless — exécuté par cron ou inotify.
Surveille l'activité du fichier bridge.jsonl une fois, met à jour .progress, puis quitte.
"""
import json, os, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
PROGRESS_FILE = f'{KORE_ROOT}/data/workers/mcp_bridge_monitor.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': f'w_mcp_{datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")}',
        'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    with open(BRIDGE_LOG, 'a') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')

def check_mcp_activity():
    try:
        if not os.path.exists(BRIDGE_LOG):
            add_entry('system_to_worker', 'mcp_log_missing', 'mcp_bridge_monitor', 'bridge.jsonl introuvable', 'error')
            return
        with open(BRIDGE_LOG, 'r') as f:
            lines = f.readlines()
        if not lines:
            add_entry('system_to_worker', 'mcp_log_empty', 'mcp_bridge_monitor', 'bridge.jsonl vide', 'warning')
            return
        last_entries = [json.loads(l) for l in lines[-5:]]
        now = datetime.datetime.now(datetime.timezone.utc)
        recent = 0
        for e in last_entries:
            try:
                ts = datetime.datetime.fromisoformat(e['timestamp'].replace('Z', '+00:00')).replace(tzinfo=None)
                diff = (now - ts).total_seconds()
                if diff < 300:
                    recent += 1
            except:
                pass
        add_entry('system_to_worker', 'mcp_activity_check', 'mcp_bridge_monitor', f'{recent}/5 entrées récentes (< 5 min)', 'success' if recent > 0 else 'warning')
    except Exception as e:
        add_entry('system_to_worker', 'mcp_check_error', 'mcp_bridge_monitor', str(e), 'error')

def main():
    add_entry('system_to_worker', 'worker_start', 'mcp_bridge_monitor', 'Worker de surveillance du pont MCP démarré', 'success')
    check_mcp_activity()
    with open(PROGRESS_FILE, 'w') as f:
        f.write(datetime.datetime.now(datetime.timezone.utc).isoformat())
    add_entry('system_to_worker', 'worker_complete', 'mcp_bridge_monitor', 'Worker terminé avec succès', 'success')

if __name__ == '__main__':
    main()