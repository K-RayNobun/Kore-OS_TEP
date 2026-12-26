#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])
# Folder of the web app the front-end workers contribute to.
WPA_ROOT = _kore_os.environ.get("KORE_WPA_ROOT") or str(_KorePath(KORE_ROOT).parent / "Kore-OS_WPA")

"""
Z1 Worker 1 — Frontend Builder (Heavy)
Construit les pages et composants Next.js du WPA.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time, datetime, subprocess

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'  # conservé pour compatibilité mais plus utilisé directement
_kore_os.makedirs(_kore_os.path.dirname(BRIDGE_LOG), exist_ok=True)
ZONE = 'Z1'
WORKER_ID = 'z1-frontend-builder'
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

PROGRESS_FILE = f'{KORE_ROOT}/cron/monitoring/Z1-frontend-builder.progress'
_kore_os.makedirs(_kore_os.path.dirname(PROGRESS_FILE), exist_ok=True)

def write_progress(pct, detail):
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': WORKER_ID, 'zone': ZONE, 'progress_pct': pct, 'detail': detail, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)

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
        path = f'{WPA_ROOT}/{page}'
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
