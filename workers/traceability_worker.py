#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

"""
Worker de traçabilité MCP stateless — exécuté par cron.
Vérifie la santé de Kore et récupère la télémétrie une fois, met à jour .progress, puis quitte.
"""
import json, os, subprocess, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
KORE_URL = os.environ.get('KORE_GATEWAY_URL', 'http://127.0.0.1:3000').rstrip('/')
KORE_TOKEN = os.environ.get('KORE_CORE_TOKEN', '')
PROGRESS_FILE = f'{KORE_ROOT}/data/workers/traceability_worker.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def add_entry(direction, msg_type, source, raw, status='info', extra=None):
    entry = {
        'trace_id': f'w_trace_{datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")}',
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
    with open(BRIDGE_LOG, 'a') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')

def check_kore_health():
    try:
        result = subprocess.run(
            ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}',
             '-X', 'POST', f'{KORE_URL}/api/v1/auth/verify',
             '-H', f'X-Kore-Core-Token: {KORE_TOKEN}'],
            capture_output=True, text=True, timeout=10
        )
        code = result.stdout.strip()
        add_entry('system_to_worker', 'health_check', 'kore_server', f'HTTP {code}', 'success' if code == '200' else 'error')
        return code == '200'
    except Exception as e:
        add_entry('system_to_worker', 'health_check_error', 'kore_server', str(e), 'error')
        return False

def log_telemetry():
    try:
        result = subprocess.run(
            ['curl', '-s', f'{KORE_URL}/api/v1/telemetry',
             '-H', f'X-Kore-Core-Token: {KORE_TOKEN}'],
            capture_output=True, text=True, timeout=10
        )
        data = result.stdout.strip()
        add_entry('kore_to_worker', 'telemetry', 'kore_server', data, 'success')
    except Exception as e:
        add_entry('system_to_worker', 'telemetry_error', 'kore_server', str(e), 'error')

def main():
    add_entry('system_to_worker', 'worker_start', 'traceability_worker', 'Worker de traçabilité MCP démarré', 'success')
    check_kore_health()
    log_telemetry()
    with open(PROGRESS_FILE, 'w') as f:
        f.write(datetime.datetime.now(datetime.timezone.utc).isoformat())
    add_entry('system_to_worker', 'worker_complete', 'traceability_worker', 'Worker terminé avec succès', 'success')

if __name__ == '__main__':
    main()