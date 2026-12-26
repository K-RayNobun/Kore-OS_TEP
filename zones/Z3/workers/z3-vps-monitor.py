#!/usr/bin/env python3
"""
Z3 Worker 1 — VPS Monitor (Heavy)
Collecte les stats temps réel du VPS (CPU, RAM, SWAP, disque) sans appel IA.
Utilise maintenant le système de logging haute performance via socket Unix -> Daemon -> SQLite.
"""
import json, os, time, datetime, subprocess
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z3'
WORKER_ID = 'z3-vps-monitor'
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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z3-vps-monitor.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z3-vps-monitor', 'zone': '3', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

def get_stats():
    stats = {}
    try:
        mem = subprocess.run(['free', '-m'], capture_output=True, text=True, timeout=5).stdout
        lines = mem.strip().split('\n')
        if len(lines) > 1:
            parts = lines[1].split()
            stats['ram_used_mb'] = int(parts[2])
            stats['ram_total_mb'] = int(parts[1])
            stats['ram_pct'] = round((stats['ram_used_mb'] / stats['ram_total_mb']) * 100, 1)
    except:
        stats['ram_pct'] = -1
    try:
        swap = subprocess.run(['swapon', '--show', '--bytes'], capture_output=True, text=True, timeout=5).stdout
        lines = swap.strip().split('\n')
        if len(lines) > 1:
            parts = lines[1].split()
            stats['swap_used_mb'] = int(int(parts[3]) / 1024 / 1024)
            stats['swap_total_mb'] = int(int(parts[4]) / 1024 / 1024)
            stats['swap_pct'] = round((stats['swap_used_mb'] / stats['swap_total_mb']) * 100, 1) if stats['swap_total_mb'] > 0 else -1
    except:
        stats['swap_pct'] = -1
    try:
        disk = subprocess.run(['df', '-h', '/'], capture_output=True, text=True, timeout=5).stdout
        lines = disk.strip().split('\n')
        if len(lines) > 1:
            parts = lines[1].split()
            stats['disk_pct'] = int(parts[4].replace('%', ''))
    except:
        stats['disk_pct'] = -1
    try:
        load = subprocess.run(['uptime'], capture_output=True, text=True, timeout=5).stdout.strip()
        stats['load_avg'] = load
    except:
        stats['load_avg'] = 'N/A'
    stats['timestamp'] = datetime.datetime.utcnow().isoformat() + 'Z'
    return stats

def monitor():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z3 VPS Monitor démarré — collecte stats temps réel sans IA', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    output_file = '/root/hermes-kore-fusion/data/vps_stats.json'
    for cycle in range(6):  # 6 cycles puis arrêt (le worker peut être relancé par cron)
        stats = get_stats()
        try:
            tmp = output_file + '.tmp'
            with open(tmp, 'w') as f:
                json.dump(stats, f, ensure_ascii=False)
            os.replace(tmp, output_file)
            add_entry('system_to_worker', 'vps_stats', WORKER_ID, json.dumps(stats), 'success', {'zone': ZONE, 'cycle': cycle + 1})
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur écriture vps_stats: {str(e)}', 'error')
        time.sleep(5)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z3 VPS Monitor terminé — 6 cycles effectués', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z3-vps-monitor terminé — 100%')


if __name__ == '__main__':
    monitor()
