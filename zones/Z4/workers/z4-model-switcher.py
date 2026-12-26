#!/usr/bin/env python3
"""
Worker de switching de modèles Z4 stateless — exécuté par cron.
Vérifie les quotas et bascule les modèles des workers une fois, met à jour .progress, puis quitte.
"""
import json
import sys
sys.path.insert(0, '/root/hermes-kore-fusion')
from bin.log_client import send_log
import os

BRIDGE_LOG = "/root/.hermes-kore/logs/bridge.jsonl"
WORKERS_DIR = "/root/hermes-kore-fusion/data/workers"
QUOTAS_FILE = "/root/hermes-kore-fusion/data/skills/quotas_config.json"

# Mapping modèle -> provider
MODEL_PROVIDER_MAP = {
    "z-ai/glm-5.3-flash": "gemini",
    "gpt-oss-120b": "nvidia",
    "nemotron-3.5-lightning-30b-a3b": "nvidia",
    "deepseek-v4.1-flash": "deepseek",
}

PROVIDER_MODELS = {
    "nvidia": ["gpt-oss-120b", "nemotron-3.5-lightning-30b-a3b"],
    "gemini": ["z-ai/glm-5.3-flash"],
    "deepseek": ["deepseek-v4.1-flash"],
}

PROGRESS_FILE = "/root/hermes-kore-fusion/cron/monitoring/z4-model-switcher.progress"


def add_entry(direction, msg_type, source, raw, status='info'):
    entry = {
        'trace_id': 'w_%s_%d_%s' % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        'timestamp': __import__('datetime').datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        'direction': direction,
        'type': msg_type,
        'source': source,
        'raw': str(raw)[:5000],
        'status': status,
        '_logged_at': __import__('datetime').datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)


def load_quotas():
    if os.path.exists(QUOTAS_FILE):
        with open(QUOTAS_FILE, "r") as f:
            return json.load(f)
    return {"providers": []}


def switch_model_for_worker(worker_id, worker_data, quotas):
    current_model = worker_data.get("model_actif", "gpt-oss-120b")
    current_provider = MODEL_PROVIDER_MAP.get(current_model, "nvidia")

    provider_info = None
    for p in quotas.get("providers", []):
        if p["id"] == current_provider:
            provider_info = p
            break

    if not provider_info:
        return None

    if provider_info.get("statut") == "quota_epuise":
        for alt_provider in quotas.get("providers", []):
            if alt_provider["id"] != current_provider and alt_provider.get("statut") == "actif":
                alt_models = PROVIDER_MODELS.get(alt_provider["id"], [])
                if alt_models:
                    new_model = alt_models[0]
                    return {
                        "old_model": current_model,
                        "new_model": new_model,
                        "old_provider": current_provider,
                        "new_provider": alt_provider["id"],
                        "reason": "Quota épuisé pour %s (erreur 429 simulée), basculement vers %s" % (current_provider, alt_provider["id"]),
                    }

    if current_provider == "gemini" and provider_info.get("statut") == "quota_epuise":
        for alt_provider in quotas.get("providers", []):
            if alt_provider["id"] == "deepseek" and alt_provider.get("statut") == "actif":
                alt_models = PROVIDER_MODELS.get(alt_provider["id"], [])
                if alt_models:
                    new_model = alt_models[0]
                    return {
                        "old_model": current_model,
                        "new_model": new_model,
                        "old_provider": current_provider,
                        "new_provider": alt_provider["id"],
                        "reason": "Erreur 429 Gemini → basculement automatique vers DeepSeek",
                    }
    return None


def write_trace_entry(direction, msg_type, source, raw, status="success", extra=None):
    entry = {
        "trace_id": "w_%s_%d_%s" % (source, int(time.time()*1000), __import__('uuid').uuid4().hex[:6]),
        "timestamp": __import__('datetime').datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        "direction": direction,
        "type": msg_type,
        "source": source,
        "raw": str(raw)[:5000],
        "status": status,
        "_logged_at": __import__('datetime').datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    if extra:
        entry.update(extra)
    os.makedirs(os.path.dirname(BRIDGE_LOG), exist_ok=True)
    send_log(entry)
    return entry["trace_id"]


def process_workers():
    quotas = load_quotas()
    changes = []

    if not os.path.exists(WORKERS_DIR):
        return changes

    for fname in os.listdir(WORKERS_DIR):
        if not fname.endswith(".json"):
            continue
        fpath = os.path.join(WORKERS_DIR, fname)
        with open(fpath, "r") as f:
            worker = json.load(f)

        switch = switch_model_for_worker(worker.get("id", fname), worker, quotas)
        if switch:
            worker["model_actif"] = switch["new_model"]
            worker["derniere_maj"] = __import__('datetime').datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.%fZ")
            with open(fpath, "w") as f:
                json.dump(worker, f, indent=2, ensure_ascii=False)

            trace_id = write_trace_entry(
                "system_to_worker",
                "model_switch",
                "z4-model-switcher",
                "Worker %s: %s -> %s (%s)" % (worker.get("id", fname), switch["old_model"], switch["new_model"], switch["reason"]),
                "success",
                {
                    "worker_id": worker.get("id", fname),
                    "old_model": switch["old_model"],
                    "new_model": switch["new_model"],
                    "reason": switch["reason"],
                },
            )
            changes.append({
                "worker_id": worker.get("id", fname),
                "trace_id": trace_id,
                **switch,
            })

    return changes


def main():
    add_entry('system_to_worker', 'worker_start', 'z4-model-switcher', 'Worker de switching de modèles Z4 démarré')
    changes = process_workers()
    if changes:
        add_entry('system_to_worker', 'model_switches', 'z4-model-switcher', '%d changement(s) de modèle effectué(s)' % len(changes), 'success')
    else:
        add_entry('system_to_worker', 'model_switches', 'z4-model-switcher', 'Aucun changement de modèle', 'info')

    with open(PROGRESS_FILE, 'w') as f:
        json.dump({'worker': 'z4-model-switcher', 'zone': '4', 'progress_pct': 100, 'detail': 'Terminé', 'updated_at': __import__('datetime').datetime.utcnow().isoformat() + 'Z'}, f)

    add_entry('system_to_worker', 'worker_complete', 'z4-model-switcher', 'Worker terminé avec succès')


if __name__ == '__main__':
    import time
    main()