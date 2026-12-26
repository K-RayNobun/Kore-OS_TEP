import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

import json
import socket
import os
import sys
import time

SOCKET_PATH = '/tmp/hermes_log.sock'

def send_log(entry):
    """
    Envoie une entrée de log au daemon via socket Unix.
    Si le daemon n'est pas disponible, écrit en fallback local.
    """
    try:
        # Essayer de se connecter au socket
        if not os.path.exists(SOCKET_PATH):
            # Fallback: écriture locale si daemon non dispo (pour transition)
            with open(f'{KORE_ROOT}/data/queue/log_fallback.jsonl', 'a') as f:
                f.write(json.dumps(entry, ensure_ascii=False) + '\n')
            # On pourrait aussi y ajouter une logique de retry plus tard
            # print(f"[LogClient] Daemon non disponible, fallback écriture locale")
            return

        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect(SOCKET_PATH)
        
        # Préparer le message JSON + newline
        message = json.dumps(entry, ensure_ascii=False) + '\n'
        sock.sendall(message.encode('utf-8'))
        
        # Petite attente pour s'assurer que le daemon traite (optionnel)
        # Ou on peut attendre une réponse ACK, mais pour l'instant on envoie et on oublie
        # sock.settimeout(0.5)
        # try:
        #     data = sock.recv(1024)
        # except:
        #     pass
        
        sock.close()
        
    except Exception as e:
        # En cas d'erreur critique, fallback local
        try:
            with open(f'{KORE_ROOT}/data/queue/log_fallback.jsonl', 'a') as f:
                f.write(json.dumps(entry, ensure_ascii=False) + '\n')
        except:
            pass
        # print(f"[LogClient] Erreur envoi log: {e}")

# Fonction utilitaire pour que les workers n'aient pas à modifier leur logique complexe
# Remplace l'ancienne fonction add_entry
def new_add_entry(direction, msg_type, source, raw, status='info', extra=None):
    """
    Version new-style: prépare l'entrée et l'envoie via le client socket.
    Equivalent de l'ancienne add_entry mais utilise le daemon.
    """
    entry = {
        'trace_id': f'w_{source}_{int(time.time()*1000)}',
        'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    if extra:
        entry.update(extra)
    
    send_log(entry)
    return entry['trace_id']

# Pour compatibilité immédiate avec les anciens workers qui importent add_entry
# On peut patcher le nom ou juste fournir cette fonction comme alternative
# Dans un premier temps, on suppose que les workers seront mis à jour pour utiliser new_add_entry

if __name__ == '__main__':
    # Test simple
    test_entry = {
        'trace_id': 'test-123',
        'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'direction': 'test',
        'type': 'unit_test',
        'source': 'test_script',
        'raw': 'Ceci est un test de log',
        'status': 'success',
    }
    send_log(test_entry)
    print("Test log envoye")