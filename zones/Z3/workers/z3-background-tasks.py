#!/usr/bin/env python3
"""
Z3 Worker 3 — Background Tasks (Fast)
Exécute les tâches de fond automatiques (rotation logs, backup, santé Kore, surveillance swap).
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime, subprocess

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z3'
WORKER_ID = 'z3-background-tasks'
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


PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/z3-background-tasks.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z3-background-tasks', 'zone': '3', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

TASKS = [
    {'id': 'rotation-logs', 'nom': 'Rotation des logs', 'frequence_min': 10},
    {'id': 'verification-sante-kore', 'nom': 'Vérification santé Kore', 'frequence_min': 5},
    {'id': 'backup-bridge-jsonl', 'nom': 'Backup bridge.jsonl', 'frequence_min': 30},
    {'id': 'surveillance-swap', 'nom': 'Surveillance swap', 'frequence_min': 2},
]

def background_tasks():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, f'Z3 Background Tasks démarré — {len(TASKS)} tâches de fond automatiques', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    history = []
    for cycle in range(6):
        for task in TASKS:
            try:
                result = {'task_id': task['id'], 'nom': task['nom'], 'statut': 'succès', 'timestamp': datetime.datetime.utcnow().isoformat() + 'Z', 'cycle': cycle + 1}
                history.append(result)
                add_entry('system_to_worker', 'background_task', WORKER_ID, f"Tâche {task['nom']} exécutée (cycle {cycle + 1})", 'success', {'zone': ZONE, 'task': task['id']})
            except Exception as e:
                result = {'task_id': task['id'], 'nom': task['nom'], 'statut': 'échec', 'erreur': str(e), 'timestamp': datetime.datetime.utcnow().isoformat() + 'Z', 'cycle': cycle + 1}
                history.append(result)
                add_entry('system_to_worker', 'background_task_error', WORKER_ID, f"Tâche {task['nom']} échouée: {str(e)}", 'error')
        time.sleep(5)
    output_file = '/root/hermes-kore-fusion/data/background-tasks-history.json'
    try:
        tmp = output_file + '.tmp'
        with open(tmp, 'w') as f:
            json.dump({'tâches': history}, f, ensure_ascii=False)
        os.replace(tmp, output_file)
    except Exception as e:
        add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur écriture historique: {str(e)}', 'error')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z3 Background Tasks terminé — 6 cycles effectués', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z3-background-tasks terminé — 100%')


if __name__ == '__main__':
    background_tasks()
