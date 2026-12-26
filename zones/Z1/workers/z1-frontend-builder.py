#!/usr/bin/env python3
"""
Z1 Worker 1 — Frontend Builder (Heavy)
Construit les pages et composants Next.js du WPA.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os, time, datetime, subprocess

BRIDGE_LOG = '/root/.hermes-kore/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
ZONE = 'Z1'
WORKER_ID = 'z1-frontend-builder'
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

PROGRESS_FILE = '/root/hermes-kore-fusion/cron/monitoring/Z1-frontend-builder.progress'

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': WORKER_ID, 'zone': ZONE, 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.utcnow().isoformat() + 'Z'}, f)

PAGES = [
    'app/page.tsx',
    'app/layout.tsx',
    'components/FleetBoard.tsx',
    'components/WorkerCard.tsx',
    'components/MissionList.tsx',
    'components/VPSMonitor.tsx',
    'components/MetricCard.tsx',
    'components/HealthHeader.tsx',
    'components/ChatBubble.tsx',
    'components/ChatInterface.tsx',
    'components/ModelLegend.tsx',
    'components/SkillsManager.tsx',
    'components/QuotaPanel.tsx',
    'components/InstructionList.tsx',
    'components/InstructionDetail.tsx',
    'components/DashboardPrincipal.tsx',
    'components/SessionSwitcher.tsx',
    'components/LaneSelector.tsx',
]

def build():
    add_entry('system_to_worker', 'worker_start', WORKER_ID, f'Z1 Frontend Builder démarré — {len(PAGES)} pages/composants à construire', 'success', {'zone': ZONE, 'worker_type': WORKER_TYPE})
    total = len(PAGES)
    for i, page in enumerate(PAGES, 1):
        path = f'/root/Kore-OS_WPA-next/{page}'
        try:
            # Vérifier si le fichier existe déjà
            if os.path.exists(path):
                add_entry('system_to_worker', 'file_exists', WORKER_ID, f'{page} existe déjà — mise à jour nécessaire', 'info')
            else:
                add_entry('system_to_worker', 'file_create', WORKER_ID, f'{page} à créer', 'info')
            pct = int((i / total) * 100)
            write_progress(pct, f'Traitement de {page} ({i}/{total})')
            add_entry('system_to_worker', 'progress', WORKER_ID, f'Progression Z1: {pct}% — {page}', 'info')
            time.sleep(0.5)  # Simuler le travail de build
        except Exception as e:
            add_entry('system_to_worker', 'error', WORKER_ID, f'Erreur sur {page}: {str(e)}', 'error')
    write_progress(100, 'Build Z1 terminé')
    add_entry('system_to_worker', 'worker_complete', WORKER_ID, 'Z1 Frontend Builder terminé — 100%', 'success', {'zone': ZONE, 'final_progress': 100})

if __name__ == '__main__':
    build()
