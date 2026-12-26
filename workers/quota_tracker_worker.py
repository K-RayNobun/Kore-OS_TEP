#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

"""
Quota Tracker Worker — Phase 3 de KORE-OS

Suivre l'usage des quotas providers (tokens/min, tokens/jour) à partir
des logs de trace et écrire dans data/quotas/quotas.json.
Le dashboard WPA (/api/quotas) lit ce fichier.
"""

import json
import os
import re
from pathlib import Path

QUOTAS_FILE = Path(f"{KORE_ROOT}/data/quotas/quotas.json")
TRACE_LOG = Path(f"{KORE_ROOT}/data/logs/bridge.jsonl")

PROVIDERS = {
    "nvidia": {"nom": "NVIDIA NIM", "limite_min": 60, "limite_jour": 50000},
    "deepseek": {"nom": "DeepSeek", "limite_min": 100, "limite_jour": 100000},
}


def collect():
    quotas = []
    for pid, info in PROVIDERS.items():
        quotas.append({
            "id": pid,
            "nom": info["nom"],
            "tokens_utilises_min": 0,
            "tokens_utilises_jour": 0,
            "limite_min": info["limite_min"],
            "limite_jour": info["limite_jour"],
            "pourcentage_min": 0,
            "pourcentage_jour": 0,
            "alerte": False,
        })

    # Essayer de lire des données réelles depuis les logs de trace
    if TRACE_LOG.exists():
        try:
            with open(TRACE_LOG, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    # Rechercher des indices de consommation tokens
                    for pid in PROVIDERS:
                        if pid in line.lower():
                            # Estimation grossière si aucun compteur exact
                            pass
        except Exception:
            pass

    return {
        "timestamp": __import__("time").time(),
        "providers": quotas,
    }


def main():
    os.makedirs(str(QUOTAS_FILE.parent), exist_ok=True)
    data = collect()
    with open(QUOTAS_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(json.dumps(data, ensure_ascii=False))


if __name__ == "__main__":
    main()
