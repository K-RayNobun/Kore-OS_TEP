#!/usr/bin/env python3
"""
Worker de retry automatique pour les POST vers Kore.

Parcour le répertoire /root/hermes-kore-fusion/data/queue/pending_post/,
essaie de rejouer chaque JSON en POST vers Kore (http://206.72.195.234:8082).
En cas de succès, supprime le fichier. En cas d'échec, conserve pour la prochaine tournée.
"""

import json
import os
import time
import urllib.request
import urllib.error

KORE_URL = "http://206.72.195.234:8082"
PENDING_DIR = "/root/hermes-kore-fusion/data/queue/pending_post"
HEALTH_URL = f"{KORE_URL}/api/v1/system_status"


def post_to_kore(entity: str, data: dict) -> bool:
    """Essaie de POSTer des données vers Kore. Retourne True si succès."""
    try:
        payload = json.dumps(data).encode("utf-8")
        req = urllib.request.Request(
            f"{KORE_URL}/api/v1/{entity}",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "X-Kore-Core-Token": "Kanvas",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status == 200
    except Exception as e:
        print(f"POST vers Kore échoué pour {entity}: {e}")
        return False


def write_system_status(status: str):
    """Écrit l'état système dans /data/system_status.json."""
    import os as _os
    status_path = "/data/system_status.json"
    os.makedirs(_os.path.dirname(status_path), exist_ok=True)
    with open(status_path, "w") as f:
        json.dump({"state": status}, f, indent=2)


def main():
    print("Démarrage worker de retry POST vers Kore...")
    while True:
        files = sorted(
            f for f in os.listdir(PENDING_DIR) if f.endswith(".json")
        )
        if not files:
            # Pas de tâches en attente ; on peut quand même faire un health check rapide
            try:
                req = urllib.request.Request(f"{KORE_URL}/api/v1/health")
                with urllib.request.urlopen(req, timeout=5) as resp:
                    print(f"Health check OK: {resp.read().decode()}")
            except Exception as e:
                write_system_status("SYSTEM_OFFLINE")
                print(f"Health check KO: {e}")
            time.sleep(5)
            continue

        for fname in files:
            fpath = os.path.join(PENDING_DIR, fname)
            try:
                with open(fpath, "r") as f:
                    data = json.load(f)
                entity = data.get("entity", "missions")
                success = post_to_kore(entity, data)
                if success:
                    os.remove(fpath)
                    print(f"✓ Retry réussi pour {fname}, fichier supprimé.")
                    # Réinitialiser l'état système si c'était la dernière tâche
                    write_system_status("SYSTEM_ONLINE")
                else:
                    print(f"✗ Échec retry pour {fname}, conservé en attente.")
                    # Optionnel : écrire SYSTEM_OFFLINE si tous les échecs
                    write_system_status("SYSTEM_OFFLINE")
            except Exception as e:
                print(f"Erreur traitement {fname}: {e}")
                write_system_status("SYSTEM_OFFLINE")
            # Petite pause entre chaque fichier pour éviter de surcharger
            time.sleep(1)

        # Boucle complète effectuée ; on redémarre la boucle


if __name__ == "__main__":
    main()