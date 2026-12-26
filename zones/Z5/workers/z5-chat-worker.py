#!/usr/bin/env python3
"""
Worker de chat Z5 stateless — exécuté par cron ou appelé directement.

Rôle : persister un message de chat *réel* (fourni en entrée) dans l'historique
de la session et le tracer dans le journal, puis quitter. Le worker ne fabrique
plus de messages artificiels : sans message en entrée, il ne fait rien.

Entrée acceptée :
  z5-chat-worker.py '{"session_id": "...", "lane_id": "...", "type": "response", "content": "..."}'
  ou le même JSON sur stdin.

Chemins configurables : KORE_DATA_DIR (défaut <repo>/data), KORE_LOG_DIR.
"""
import json
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("KORE_DATA_DIR", REPO_ROOT / "data"))
CHAT_DATA_DIR = DATA_DIR / "chat"
PROGRESS_FILE = Path(os.environ.get("KORE_PROGRESS_FILE", REPO_ROOT / "cron" / "monitoring" / "z5-chat-worker.progress"))
MAX_MESSAGES_PER_SESSION = 100
MAX_CONTENT_CHARS = 5000

try:  # le daemon de journal est optionnel
    sys.path.insert(0, str(REPO_ROOT))
    from bin.log_client import send_log  # type: ignore
except Exception:  # pragma: no cover - dépend du dépôt hôte
    def send_log(entry):
        return None

SKILLS = {
    "cron-supervisor": {"nom": "Superviseur cron", "couleur": "#3b82f6"},
    "spec-architect": {"nom": "Architecte de spécifications", "couleur": "#8b5cf6"},
    "vps-orchestrator": {"nom": "Orchestrateur VPS", "couleur": "#ef4444"},
    "agent-initiation": {"nom": "Initialisation d'agent", "couleur": "#6b7280"},
}
TYPES = ("reflection", "response", "instruction")


def _now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _trace_id(source):
    return "w_%s_%d_%s" % (source, int(datetime.now(timezone.utc).timestamp() * 1000), uuid.uuid4().hex[:6])


def trace(direction, msg_type, source, raw, status="info", extra=None):
    entry = {
        "trace_id": _trace_id(source),
        "timestamp": _now_iso(),
        "direction": direction,
        "type": msg_type,
        "source": source,
        "raw": str(raw)[:MAX_CONTENT_CHARS],
        "status": status,
    }
    if extra:
        entry.update(extra)
    try:
        send_log(entry)
    except Exception as e:  # le journal ne doit jamais faire échouer le message
        print("[z5] journal indisponible : %s" % e.__class__.__name__, file=sys.stderr)


def read_input(argv):
    """Lit le message depuis argv[1] ou stdin ; retourne None si absent/invalide."""
    raw = argv[1] if len(argv) > 1 else (sys.stdin.read() if not sys.stdin.isatty() else "")
    if not raw.strip():
        return None
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("le message doit être un objet JSON")
    return data


def store_message(msg):
    """Écrit le message dans l'historique de la session (écriture atomique)."""
    session_file = CHAT_DATA_DIR / ("%s.json" % msg["session_id"])
    messages = []
    if session_file.exists():
        try:
            loaded = json.loads(session_file.read_text(encoding="utf-8"))
            messages = loaded if isinstance(loaded, list) else []
        except ValueError:
            messages = []
    messages.append(msg)
    messages = messages[-MAX_MESSAGES_PER_SESSION:]
    CHAT_DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = session_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(messages, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, session_file)


def main(argv):
    trace("system_to_worker", "worker_start", "z5-chat-worker", "Worker de chat Z5 démarré")
    try:
        data = read_input(argv)
    except ValueError as e:
        trace("worker_to_system", "chat_error", "z5-chat-worker", str(e), "error")
        print("[z5] entrée invalide : %s" % e, file=sys.stderr)
        return 1

    if data is None:
        trace("worker_to_system", "worker_idle", "z5-chat-worker", "Aucun message en entrée, rien à écrire")
        return 0

    session_id = str(data.get("session_id") or "").strip()
    if not session_id or "/" in session_id or session_id in (".", ".."):
        trace("worker_to_system", "chat_error", "z5-chat-worker", "session_id manquant ou invalide", "error")
        print("[z5] session_id manquant ou invalide", file=sys.stderr)
        return 1

    msg_type = data.get("type") if data.get("type") in TYPES else "response"
    content = str(data.get("content") or "").strip()[:MAX_CONTENT_CHARS]
    skill_id = data.get("skill_id") if data.get("skill_id") in SKILLS else "agent-initiation"
    skill = SKILLS[skill_id]

    message = {
        "id": str(uuid.uuid4()),
        "session_id": session_id,
        "lane_id": data.get("lane_id"),
        "type": msg_type,
        "content": content,
        "skill_id": skill_id,
        "skill_nom": skill["nom"],
        "skill_couleur": skill["couleur"],
        "timestamp": _now_iso(),
        "origin": data.get("origin", "z5-chat-worker"),
    }
    store_message(message)
    trace(
        "worker_to_system",
        "chat_message",
        "z5-chat-worker",
        "[%s] %s" % (msg_type.upper(), content),
        "success",
        {"session_id": session_id, "lane_id": message["lane_id"], "message_id": message["id"]},
    )

    PROGRESS_FILE.parent.mkdir(parents=True, exist_ok=True)
    PROGRESS_FILE.write_text(
        json.dumps({"worker": "z5-chat-worker", "zone": "5", "progress_pct": 100, "detail": "Terminé", "updated_at": _now_iso()}),
        encoding="utf-8",
    )
    trace("system_to_worker", "worker_complete", "z5-chat-worker", "Message de chat persisté")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
