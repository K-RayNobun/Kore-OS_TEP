#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[2])

"""
Cron Monitoring Script — Résumé de progression par zone et par worker.
Exécuté toutes les 10 minutes.
Groupes : Z1-Z3 (premier passage), puis Z4-Z6 (deuxième passage), puis répétition.
"""
import json, os, time, datetime, glob

BRIDGE_LOG = f'{KORE_ROOT}/data/logs/bridge.jsonl'
MONITORING_DIR = f'{KORE_ROOT}/cron/monitoring'
REPORT_FILE = f'{KORE_ROOT}/cron/monitoring/cron-report.json'
LOG_FILE = f'{KORE_ROOT}/logs/cron-monitor.log'
_kore_os.makedirs(_kore_os.path.dirname(LOG_FILE), exist_ok=True)

ZONES_GROUP1 = ['Z1', 'Z2', 'Z3']
ZONES_GROUP2 = ['Z4', 'Z5', 'Z6']

WORKERS_BY_ZONE = {
    'Z1': ['z1-frontend-builder', 'z1-ui-component-dev', 'z1-session-lane-ui'],
    'Z2': ['z2-api-session-dev', 'z2-api-worker-dev', 'z2-api-quota-dev'],
    'Z3': ['z3-vps-monitor', 'z3-quota-tracker', 'z3-background-tasks'],
    'Z4': ['z4-skills-builder', 'z4-roles-config', 'z4-quotas-config'],
    'Z5': ['z5-trace-logger', 'z5-mcp-monitor', 'z5-log-viewer-dev'],
    'Z6': ['z6-session-dev', 'z6-lane-dev', 'z6-instruction-dev'],
}

def log(msg):
    ts = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with open(LOG_FILE, 'a') as f:
        f.write(f'[{ts}] {msg}\n')

def read_progress(worker_id):
    """Lit le fichier de progression d'un worker"""
    path = os.path.join(MONITORING_DIR, f'{worker_id}.progress')
    if not os.path.exists(path):
        return None
    try:
        with open(path, 'r') as f:
            return json.load(f)
    except:
        return None

def get_worker_status(worker_id):
    """Détermine si un worker est encore en cours d'exécution"""
    path = os.path.join(MONITORING_DIR, f'{worker_id}.progress')
    if not os.path.exists(path):
        return 'non_démarré'
    try:
        with open(path, 'r') as f:
            data = json.load(f)
        pct = data.get('progress_pct', 0)
        if pct >= 100:
            return 'terminé'
        return 'en_cours'
    except:
        return 'inconnu'

def get_bridge_entries_for_worker(worker_id, since_minutes=10):
    """Compte les entrées bridge.jsonl pour un worker sur la période donnée"""
    if not os.path.exists(BRIDGE_LOG):
        return 0
    count = 0
    cutoff = time.time() - (since_minutes * 60)
    try:
        with open(BRIDGE_LOG, 'r') as f:
            for line in f:
                try:
                    entry = json.loads(line.strip())
                    if entry.get('source') == worker_id:
                        ts = entry.get('timestamp', '')
                        if ts:
                            try:
                                entry_time = datetime.datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp()
                                if entry_time > cutoff:
                                    count += 1
                            except:
                                count += 1
                except:
                    pass
    except:
        pass
    return count

def generate_report(group_zones):
    """Génère un rapport pour un groupe de zones"""
    report = {
        'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'group': ','.join(group_zones),
        'zones': {},
        'global_progress': 0,
    }
    total_pct = 0
    total_workers = 0
    
    for zone in group_zones:
        zone_report = {
            'workers': {},
            'zone_progress': 0,
        }
        zone_pct = 0
        zone_worker_count = 0
        
        for worker_id in WORKERS_BY_ZONE.get(zone, []):
            progress = read_progress(worker_id)
            status = get_worker_status(worker_id)
            bridge_count = get_bridge_entries_for_worker(worker_id)
            
            worker_report = {
                'status': status,
                'progress_pct': progress.get('progress_pct', 0) if progress else 0,
                'detail': progress.get('detail', 'Aucune donnée') if progress else 'Non démarré',
                'bridge_entries_10min': bridge_count,
                'worker_type': worker_id.split('-')[1] if '-' in worker_id else 'inconnu',
            }
            zone_report['workers'][worker_id] = worker_report
            
            if progress:
                zone_pct += progress.get('progress_pct', 0)
                zone_worker_count += 1
                total_pct += progress.get('progress_pct', 0)
                total_workers += 1
        
        if zone_worker_count > 0:
            zone_report['zone_progress'] = round(zone_pct / zone_worker_count, 1)
        
        report['zones'][zone] = zone_report
    
    if total_workers > 0:
        report['global_progress'] = round(total_pct / total_workers, 1)
    
    return report

def main():
    log('=== Démarrage du monitoring cron ===')
    
    # Déterminer quel groupe traiter selon l'heure (alternance toutes les 10 min)
    now = datetime.datetime.now(datetime.timezone.utc)
    minute = now.minute
    # Groupe 1 aux minutes pairs (0, 20, 40), Groupe 2 aux minutes impaires (10, 30, 50)
    if (minute // 10) % 2 == 0:
        active_group = ZONES_GROUP1
        log(f'Groupe actif: Z1-Z3 (minute {minute})')
    else:
        active_group = ZONES_GROUP2
        log(f'Groupe actif: Z4-Z6 (minute {minute})')
    
    report = generate_report(active_group)
    
    # Sauvegarder le rapport
    os.makedirs(MONITORING_DIR, exist_ok=True)
    with open(REPORT_FILE, 'w') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    
    # Affichage console
    print(f"=== RAPPORT CRON — {report['timestamp']} ===")
    print(f"Groupe: {report['group']}")
    print(f"Progression globale: {report['global_progress']}%")
    print()
    for zone, zdata in report['zones'].items():
        print(f"Zone {zone} — Progression: {zdata['zone_progress']}%")
        for wid, wdata in zdata['workers'].items():
            status_icon = '✅' if wdata['status'] == 'terminé' else ('🔄' if wdata['status'] == 'en_cours' else '⏸️')
            print(f"  {status_icon} {wid}: {wdata['progress_pct']}% — {wdata['detail'][:60]}")
    print()
    
    log(f"Rapport sauvegardé: {REPORT_FILE}")
    log(f"Progression globale: {report['global_progress']}%")
    log('=== Fin du monitoring cron ===')

if __name__ == '__main__':
    main()
