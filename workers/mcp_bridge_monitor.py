#!/usr/bin/env python3
"""
Worker de pont MCP stateless — exécuté par cron ou inotify.
Surveille l'activité du fichier bridge.jsonl une fois, met à jour .progress, puis quitte.
"""
import json, os, datetime

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'
PROGRESS_FILE = '/root/hermes-kore-fusion/data/workers/mcp_bridge_monitor.progress'

def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': f'w_mcp_{datetime.datetime.utcnow().strftime("%Y%m%d_%H%M%S_%f")}',
        'timestamp': datetime.datetime.utcnow().isoformat() + 'Z',
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.datetime.utcnow().isoformat() + 'Z',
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
        now = datetime.datetime.utcnow()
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
        f.write(datetime.datetime.utcnow().isoformat() + 'Z')
    add_entry('system_to_worker', 'worker_complete', 'mcp_bridge_monitor', 'Worker terminé avec succès', 'success')

if __name__ == '__main__':
    main()