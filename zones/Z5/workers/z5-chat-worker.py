#!/usr/bin/env python3
"""
Worker de chat Z5 stateless — exécuté par cron.
Génère messages réflexion/réponse/instruction une fois, écrit dans bridge.jsonl et chat data, puis quitte.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
, os, time, uuid
from datetime import datetime

BRIDGE_LOG = "/root/.hermes-kore/logs/bridge.jsonl"
CHAT_DATA_DIR = "/root/hermes-kore-fusion/data/chat"

SKILLS = [
    {"id": "cron-supervisor", "nom": "Superviseur cron", "couleur": "#3b82f6"},
    {"id": "spec-architect", "nom": "Architecte de spécifications", "couleur": "#8b5cf6"},
    {"id": "vps-orchestrator", "nom": "Orchestrateur VPS", "couleur": "#ef4444"},
    {"id": "agent-initiation", "nom": "Initialisation d'agent", "couleur": "#6b7280"},
]

TYPES = ["reflection", "response", "instruction"]

REFLECTION_TEMPLATES = [
    "Analyse de la demande utilisateur : l'utilisateur demande {action}. Je dois identifier les etapes necessaires.",
    "Verification des prerequis : vérifier que les credentials sont valides et que le service cible est accessible.",
    "Evaluation des risques : cette action pourrait impacter {zone}. Il faut proceder avec precaution.",
    "Decomposition du tache : diviser l'objectif en sous-tâches exécutables par les workers de la lane {lane}.",
]

RESPONSE_TEMPLATES = [
    "Action terminee : {action} a été exécuté avec succès sur {cible}.",
    "Résultat : le worker {worker} a traité la demande dans la lane {lane}. Statut : {statut}.",
    "Confirmation : {action} est maintenant opérationnel. Vous pouvez visualiser l'état dans l'onglet Fleet.",
    "Tâche complétée : {description}. La finalité est de permettre à l'utilisateur de {finalite}.",
]

INSTRUCTION_TEMPLATES = [
    "Instruction : exécuter {action} sur {cible} avec priorité {priorite}.",
    "Instruction : surveiller {ressource} et alerter si le seuil {seuil} est dépassé.",
    "Instruction : déployer {composant} dans l'environnement {env}.",
]


def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)


def write_trace_entry(direction, msg_type, source, raw, status="success", extra=None):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    if extra:
        entry.update(extra)
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)
    return entry["trace_id"]


def generate_message(session_id, lane_id, msg_type, skill_id=None):
    from random import choice
    skill = choice(SKILLS) if skill_id is None else next((s for s in SKILLS if s["id"] == skill_id), SKILLS[0])

    if msg_type == "reflection":
        content = choice(REFLECTION_TEMPLATES).format(
            action="analyser la demande",
            zone="Z2 Backend API",
            lane=lane_id or "lane-winter",
        )
    elif msg_type == "response":
        content = choice(RESPONSE_TEMPLATES).format(
            action="déploiement du worker",
            cible="Kore sur 8082",
            worker="z3-vps-monitor",
            lane=lane_id or "lane-winter",
            statut="terminé",
            description="collecte de métriques VPS",
            finalite="voir l'état du système en temps réel",
        )
    else:
        content = choice(INSTRUCTION_TEMPLATES).format(
            action="collecte de métriques",
            cible="VPS 206.72.195.234",
            priorite="élevée",
            ressource="RAM et SWAP",
            seuil="80%",
            composant="z3-vps-monitor-collector",
            env="production",
        )

    message = {
        "id": str(uuid.uuid4()),
        "session_id": session_id,
        "lane_id": lane_id,
        "type": msg_type,
        "content": content,
        "skill_id": skill["id"],
        "skill_nom": skill["nom"],
        "skill_couleur": skill["couleur"],
        "timestamp": datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }

    os.makedirs(CHAT_DATA_DIR, exist_ok=True)
    chat_file = os.path.join(CHAT_DATA_DIR, "%s.json" % session_id)
    messages = []
    if os.path.exists(chat_file):
        with open(chat_file, "r") as f:
            messages = json.load(f)
    messages.append(message)
    messages = messages[-100:]
    with open(chat_file, "w") as f:
        json.dump(messages, f, indent=2, ensure_ascii=False)

    write_trace_entry(
        "worker_to_system",
        "chat_message",
        "z5-chat-worker",
        "[%s] %s" % (msg_type.upper(), content),
        "success",
        {"session_id": session_id, "lane_id": lane_id, "skill_id": skill["id"], "message_id": message["id"]},
    )

    return message


def main():
    add_entry("system_to_worker", "worker_start", "z5-chat-worker", "Worker de chat Z5 demarre - generation de messages")

    # Exemple: générer des messages pour les sessions existantes
    sessions_dir = "/root/hermes-kore-fusion/data/sessions"
    if os.path.exists(sessions_dir):
        import glob
        session_files = glob.glob(os.path.join(sessions_dir, "*.json"))
        for sf in session_files:
            with open(sf, "r") as f:
                session = json.load(f)
            sid = session.get("id", "default")
            lid = session.get("lane_id")
            for msg_type in ["reflection", "response", "instruction"]:
                generate_message(sid, lid, msg_type)

    # Mettre à jour .progress
    PROGRESS_FILE = "/root/hermes-kore-fusion/cron/monitoring/z5-chat-worker.progress"
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z5-chat-worker', 'zone': '5', 'progress_pct': 100, 'detail': 'Termine', 'updated_at': datetime.utcnow().isoformat() + 'Z'}, f)

    add_entry("system_to_worker", "worker_complete", "z5-chat-worker", "Worker termine avec succs")


if __name__ == '__main__':
    main()