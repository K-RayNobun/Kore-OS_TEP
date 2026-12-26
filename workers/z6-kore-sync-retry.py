#!/usr/bin/env python3
"""
Worker de retry automatique pour les POST vers Kore.

Parcourt le répertoire des POST en attente (KORE_PENDING_DIR), rejoue chaque
JSON vers la passerelle Kore, puis supprime le fichier en cas de succès.

Configuration (aucune valeur secrète en dur) :
  KORE_GATEWAY_URL   URL de la passerelle (défaut : config/kore-connection.json)
  KORE_CORE_TOKEN    jeton partagé (défaut : config/kore-connection.json)
  KORE_PENDING_DIR   répertoire des fichiers en attente
  KORE_MAX_ATTEMPTS  nombre d'essais par fichier avant mise en quarantaine (défaut 20)
  KORE_POLL_SECONDS  attente entre deux tournées (défaut 5)
"""

import json
import os
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PENDING_DIR = REPO_ROOT / "data" / "queue" / "pending_post"
STATUS_PATH = Path(os.environ.get("KORE_STATUS_PATH", REPO_ROOT / "data" / "system_status.json"))
# Seules ces ressources de l'API peuvent être rejouées : le nom vient d'un
# fichier sur disque et ne doit jamais devenir une URL arbitraire.
ALLOWED_ENTITIES = {"missions", "missions/start", "tags", "schedules", "decisions", "checkpoints"}


def load_connection():
    cfg_path = Path(os.environ.get("KORE_CONNECTION_PATH", REPO_ROOT / "config" / "kore-connection.json"))
    cfg = {}
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"[z6] config de connexion illisible ({e.__class__.__name__}), variables d'environnement uniquement.")
    base = os.environ.get("KORE_GATEWAY_URL") or cfg.get("gateway_url") or "http://127.0.0.1:3000"
    token = os.environ.get("KORE_CORE_TOKEN") or cfg.get("token") or ""
    return base.rstrip("/"), token


KORE_URL, KORE_TOKEN = load_connection()
PENDING_DIR = Path(os.environ.get("KORE_PENDING_DIR", DEFAULT_PENDING_DIR))
QUARANTINE_DIR = PENDING_DIR.parent / "failed_post"
MAX_ATTEMPTS = max(1, int(os.environ.get("KORE_MAX_ATTEMPTS", "20")))
POLL_SECONDS = max(1, float(os.environ.get("KORE_POLL_SECONDS", "5")))


def safe_entity(raw):
    """Valide la ressource cible lue dans le fichier (anti injection d'URL)."""
    entity = str(raw or "missions").strip("/")
    return entity if entity in ALLOWED_ENTITIES else None


def post_to_kore(entity: str, data: dict) -> bool:
    """Essaie de POSTer des données vers Kore. Retourne True si succès."""
    if not KORE_TOKEN:
        print("[z6] Aucun KORE_CORE_TOKEN configuré : POST impossible.")
        return False
    try:
        payload = json.dumps(data).encode("utf-8")
        req = urllib.request.Request(
            f"{KORE_URL}/api/v1/{urllib.parse.quote(entity, safe='/')}",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "X-Kore-Core-Token": KORE_TOKEN,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status in (200, 201, 202, 204)
    except urllib.error.HTTPError as e:
        # 4xx (autre que 429) : la charge est invalide, inutile de réessayer à l'infini.
        if 400 <= e.code < 500 and e.code != 429:
            print(f"[z6] POST {entity} rejeté définitivement (HTTP {e.code}).")
            raise
        print(f"[z6] POST {entity} échoué (HTTP {e.code}).")
        return False
    except Exception as e:
        print(f"[z6] POST vers Kore échoué pour {entity}: {e.__class__.__name__}")
        return False


def write_system_status(status: str):
    """Écrit l'état système (écriture atomique)."""
    tmp = STATUS_PATH.with_suffix(".tmp")
    STATUS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"state": status, "host": socket.gethostname(), "updated_at": time.time()}, f, indent=2)
    os.replace(tmp, STATUS_PATH)


def quarantine(fpath: Path, reason: str):
    QUARANTINE_DIR.mkdir(parents=True, exist_ok=True)
    target = QUARANTINE_DIR / f"{fpath.name}.{int(time.time())}.rejected.json"
    try:
        fpath.replace(target)
    except OSError:
        fpath.unlink(missing_ok=True)
    print(f"[z6] {fpath.name} mis en quarantaine ({reason})")


def health_check() -> bool:
    try:
        req = urllib.request.Request(f"{KORE_URL}/api/v1/health")
        with urllib.request.urlopen(req, timeout=5) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def process_file(fpath: Path) -> bool:
    """Traite un fichier en attente. Retourne True si la passerelle est joignable."""
    try:
        data = json.loads(fpath.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("payload non objet")
    except (OSError, ValueError) as e:
        print(f"[z6] {fpath.name} illisible ({e.__class__.__name__}).")
        quarantine(fpath, "illisible")
        return True

    entity = safe_entity(data.pop("entity", "missions"))
    if entity is None:
        quarantine(fpath, "ressource non autorisée")
        return True

    attempts = int(data.get("_retry_attempts", 0))
    try:
        success = post_to_kore(entity, data)
    except urllib.error.HTTPError:
        quarantine(fpath, "rejeté par la passerelle")
        return True

    if success:
        fpath.unlink(missing_ok=True)
        print(f"[z6] retry réussi pour {fpath.name}.")
        return True

    attempts += 1
    if attempts >= MAX_ATTEMPTS:
        quarantine(fpath, f"{attempts} échecs")
        return False
    data["entity"] = entity
    data["_retry_attempts"] = attempts
    try:
        fpath.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except OSError as e:
        print(f"[z6] impossible de mettre à jour {fpath.name}: {e.__class__.__name__}")
    return False


def main():
    print(f"[z6] Worker de retry POST vers Kore ({KORE_URL}) démarré.")
    offline = False
    while True:
        try:
            files = sorted(p for p in PENDING_DIR.iterdir() if p.suffix == ".json")
        except FileNotFoundError:
            files = []
        except OSError as e:
            print(f"[z6] Lecture de {PENDING_DIR} impossible : {e.__class__.__name__}")
            files = []

        if not files:
            now_offline = not health_check()
        else:
            reachable = True
            for fpath in files:
                if not process_file(fpath):
                    reachable = False
                time.sleep(0.2)  # ne pas saturer la passerelle
            now_offline = not reachable and not health_check()

        if now_offline != offline:
            write_system_status("SYSTEM_OFFLINE" if now_offline else "SYSTEM_ONLINE")
            offline = now_offline

        # Backoff simple : plus attentif quand des fichiers sont en attente.
        time.sleep(min(1, POLL_SECONDS) if files else POLL_SECONDS)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
