#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

"""
Worker de surveillance système stateless — exécuté par cron.
Vérifie RAM, CPU, swap, ports une fois, écrit dans bridge.jsonl, met à jour .progress, puis quitte.
"""
import json, os, re, subprocess, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
PROGRESS_FILE = f'{KORE_ROOT}/data/workers/system_monitor.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': f'w_sys_{datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")}',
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

def get_system_stats():
    try:
        mem = subprocess.run(['free', '-m'], capture_output=True, text=True, timeout=5).stdout
        swap = subprocess.run(['swapon', '--show', '--bytes'], capture_output=True, text=True, timeout=5).stdout
        ports = subprocess.run(['ss', '-tlnp'], capture_output=True, text=True, timeout=5).stdout
        load = subprocess.run(['uptime'], capture_output=True, text=True, timeout=5).stdout.strip()
        add_entry('system_to_worker', 'system_stats', 'system_monitor',
                  f'{load} | RAM: {mem.splitlines()[1] if len(mem.splitlines())>1 else ""} | SWAP: {swap.splitlines()[1] if len(swap.splitlines())>1 else ""} | PORTS: {len([l for l in ports.splitlines() if "LISTEN" in l])} écoutes', 'success')
    except Exception as e:
        add_entry('system_to_worker', 'system_stats_error', 'system_monitor', str(e), 'error')

def check_ports():
    ports_to_check = ['8081', '8082', '3003']
    try:
        # Un seul appel, sans shell : le filtrage du port se fait en Python.
        listening = subprocess.run(['ss', '-tHln'], capture_output=True, text=True, timeout=5).stdout
    except Exception as e:
        add_entry('system_to_worker', 'port_check_error', 'ss', str(e), 'error')
        return
    for port in ports_to_check:
        try:
            # Un port est actif s'il apparaît comme ":<port>" dans la colonne Locale d'une ligne d'écoute.
            active = any(re.search(rf':{int(port)}\b', line.split()[3]) for line in listening.splitlines() if len(line.split()) > 3)
            add_entry('system_to_worker', 'port_check', f'port_{port}', f'Port {port}: {"ACTIF" if active else "INACTIF"}', 'success' if active else 'warning')
        except Exception as e:
            add_entry('system_to_worker', 'port_check_error', f'port_{port}', str(e), 'error')

def main():
    add_entry('system_to_worker', 'worker_start', 'system_monitor', 'Worker de surveillance système démarré', 'success')
    get_system_stats()
    check_ports()
    # Mettre à jour le fichier .progress
    with open(PROGRESS_FILE, 'w') as f:
        f.write(datetime.datetime.now(datetime.timezone.utc).isoformat())
    add_entry('system_to_worker', 'worker_complete', 'system_monitor', 'Worker terminé avec succès', 'success')

if __name__ == '__main__':
    main()