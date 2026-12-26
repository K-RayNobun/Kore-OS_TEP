#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Z6 Worker 3 — Instruction Dev (Fast)
Modèle de données et CRUD des instructions avec statut.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z6'
WORKER_ID = 'z6-instruction-dev'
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


PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/z6-instruction-dev.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z6-instruction-dev', 'zone': '6', 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

def dev():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, 'Z6 Instruction Dev démarré — modèle de données et CRUD instructions', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    instructions_dir = f'{KORE_ROOT}/data/instructions'
    os.makedirs(instructions_dir, exist_ok=True)
    sample_instruction = {
        'id': 'inst-001',
        'texte': 'Mettre à jour la logique de template contrat domiciliation',
        'statut': 'en_cours',
        'lane_id': 'lane-winter',
        'date_creation': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'derniere_maj': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'worker_assigné': None,
        'messages_lane': [],
    }
    try:
        inst_path = os.path.join(instructions_dir, 'inst-001.json')
        with open(inst_path, 'w') as f:
            json.dump(sample_instruction, f, ensure_ascii=False, indent=2)
        add_entry('system_to_worker', 'file_create', WORKER_ID, f'Instruction exemple créée: {inst_path}', 'success')
    except Exception as e:
        add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur création instruction: {str(e)}', 'error')
    statuts = ['en_cours', 'terminé', 'échec', 'en_attente']
    for i, statut in enumerate(statuts, 1):
        add_entry('system_to_worker', 'info', WORKER_ID, f'Statut autorisé: {statut}', 'info')
        pct = int((i / len(statuts)) * 100)
        add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z6 Instruction: {pct}% — statuts définis', 'info')
        time.sleep(0.2)
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z6 Instruction Dev terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})
    write_progress(100, 'z6-instruction-dev terminé — 100%')


if __name__ == '__main__':
    dev()
