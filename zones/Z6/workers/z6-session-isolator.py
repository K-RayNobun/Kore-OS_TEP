#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""
Worker d'isolation de session Z6 stateless — exécuté par cron.
Isolation des contexts de session une fois, puis quitte.
"""
import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log
import os, time
from datetime import datetime, timezone
BRIDGE_LOG = f"{KORE_ROOT}/data/logs/bridge.jsonl"
SESSIONS_DIR = f"{KORE_ROOT}/data/sessions"
LANES_DIR = f"{KORE_ROOT}/data/lanes"
CONTEXT_DIR = f"{KORE_ROOT}/data/session_contexts"


def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)


def ensure_session_context(session_id, lane_id=None):
    os.makedirs(CONTEXT_DIR, exist_ok=True)
    ctx_file = os.path.join(CONTEXT_DIR, "%s.json" % session_id)

    if os.path.exists(ctx_file):
        with open(ctx_file, "r") as f:
            return json.load(f)

    context = {
        "session_id": session_id,
        "lane_id": lane_id,
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        "last_accessed": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        "variables": {},
        "worker_assignments": [],
        "instruction_history": [],
        "isolated": True,
    }

    with open(ctx_file, "w") as f:
        json.dump(context, f, indent=2, ensure_ascii=False)

    add_entry(
        "system_to_system",
        "session_context_created",
        "z6-session-isolator",
        "Contexte isolé créé pour session %s, lane %s" % (session_id, lane_id),
        "success",
        {"session_id": session_id, "lane_id": lane_id},
    )

    return context


def update_session_context(session_id, key, value):
    ctx_file = os.path.join(CONTEXT_DIR, "%s.json" % session_id)
    if not os.path.exists(ctx_file):
        return False
    with open(ctx_file, "r") as f:
        context = json.load(f)
    context["variables"][key] = value
    context["last_accessed"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    with open(ctx_file, "w") as f:
        json.dump(context, f, indent=2, ensure_ascii=False)
    return True


def get_session_context(session_id):
    ctx_file = os.path.join(CONTEXT_DIR, "%s.json" % session_id)
    if not os.path.exists(ctx_file):
        return None
    with open(ctx_file, "r") as f:
        return json.load(f)


def assign_worker_to_session(session_id, worker_id, lane_id):
    ctx_file = os.path.join(CONTEXT_DIR, "%s.json" % session_id)
    if not os.path.exists(ctx_file):
        return False
    with open(ctx_file, "r") as f:
        context = json.load(f)
    if context.get("lane_id") and context["lane_id"] != lane_id:
        add_entry(
            "system_to_system",
            "session_lane_mismatch",
            "z6-session-isolator",
            "Tentative d'assignation worker %s (lane %s) à session %s (lane %s) - REJETEE" % (worker_id, lane_id, session_id, context.get("lane_id")),
            "error",
            {"session_id": session_id, "worker_id": worker_id, "session_lane": context.get("lane_id"), "requested_lane": lane_id},
        )
        return False
    assignment = {"worker_id": worker_id, "lane_id": lane_id, "assigned_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")}
    if assignment not in context["worker_assignments"]:
        context["worker_assignments"].append(assignment)
    context["last_accessed"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    with open(ctx_file, "w") as f:
        json.dump(context, f, indent=2, ensure_ascii=False)
    add_entry(
        "system_to_system",
        "worker_assigned",
        "z6-session-isolator",
        "Worker %s assigné à session %s dans lane %s" % (worker_id, session_id, lane_id),
        "success",
        {"session_id": session_id, "worker_id": worker_id, "lane_id": lane_id},
    )
    return True


def isolate_all_sessions():
    if not os.path.exists(SESSIONS_DIR):
        return 0
    count = 0
    for fname in os.listdir(SESSIONS_DIR):
        if not fname.endswith(".json"):
            continue
        fpath = os.path.join(SESSIONS_DIR, fname)
        with open(fpath, "r") as f:
            session = json.load(f)
        sid = session.get("id", fname.replace(".json", ""))
        lid = session.get("lane_id")
        ensure_session_context(sid, lid)
        count += 1
    return count


def main():
    add_entry("system_to_worker", "worker_start", "z6-session-isolator", "Worker d'isolation de session Z6 demarre")
    n = isolate_all_sessions()
    add_entry("system_to_worker", "sessions_isolated", "z6-session-isolator", "%d session(s) isolée(s)" % n, "success" if n > 0 else "info")

    PROGRESS_FILE = f"{KORE_ROOT}/cron/monitoring/z6-session-isolator.progress"
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z6-session-isolator', 'zone': '6', 'progress_pct': 100, 'detail': '%d sessions isolées' % n, 'updated_at': datetime.now(timezone.utc).isoformat()}, f)

    add_entry("system_to_worker", "worker_complete", "z6-session-isolator", "Worker termine avec succs")


if __name__ == '__main__':
    main()