#!/usr/bin/env python3
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
# Folder that holds the code (bin/ package), independent of the data root.
KORE_CODE_ROOT = str(_KorePath(__file__).resolve().parents[3])
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[3])

"""Collecteur de metriques VPS temps réel - Z3.
Ecrit dans /root/hermes-kore-fusion/data/vps_stats.json pour l'API /api/vps/stats.
"""

import json
import sys
sys.path.insert(0, KORE_CODE_ROOT)
from bin.log_client import send_log

import os
import time

DATA_FILE = f"{KORE_ROOT}/data/vps_stats.json"


def read_meminfo():
    mem = {}
    with open("/proc/meminfo", "r") as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 2:
                key = parts[0].rstrip(":")
                val_kb = int(parts[1])
                mem[key] = val_kb // 1024
    return mem


def read_cpu_load():
    try:
        with open("/proc/loadavg", "r") as f:
            parts = f.read().split()
            return {
                "load_1m": float(parts[0]),
                "load_5m": float(parts[1]),
                "load_15m": float(parts[2]),
            }
    except Exception:
        return {"load_1m": 0, "load_5m": 0, "load_15m": 0}


def read_disk_usage(path="/"):
    try:
        st = os.statvfs(path)
        total = st.f_blocks * st.f_frsize // (1024 * 1024 * 1024)
        free = st.f_bavail * st.f_frsize // (1024 * 1024 * 1024)
        used = total - free
        pct = round((used / total) * 100, 1) if total > 0 else 0
        return {"total_gb": total, "used_gb": used, "free_gb": free, "pct": pct}
    except Exception:
        return {"total_gb": 0, "used_gb": 0, "free_gb": 0, "pct": 0}


def collect_cpu_pct():
    try:
        with open("/proc/stat", "r") as f:
            first = f.readline()
        if first.startswith("cpu "):
            parts = first.split()
            total1 = sum(int(x) for x in parts[1:])
            idle1 = int(parts[4])
            time.sleep(0.5)
            with open("/proc/stat", "r") as f:
                second = f.readline()
            parts2 = second.split()
            total2 = sum(int(x) for x in parts2[1:])
            idle2 = int(parts2[4])
            if (total2 - total1) > 0:
                return round((1 - (idle2 - idle1) / (total2 - total1)) * 100, 1)
    except Exception:
        pass
    return 0


def collect():
    mem = read_meminfo()
    load = read_cpu_load()
    disk = read_disk_usage("/")

    ram_total = mem.get("MemTotal", 0)
    ram_free = mem.get("MemFree", 0) + mem.get("Buffers", 0) + mem.get("Cached", 0)
    ram_used = ram_total - ram_free
    ram_pct = round((ram_used / ram_total) * 100, 1) if ram_total > 0 else 0

    swap_total = mem.get("SwapTotal", 0)
    swap_free = mem.get("SwapFree", 0)
    swap_used = swap_total - swap_free
    swap_pct = round((swap_used / swap_total) * 100, 1) if swap_total > 0 else 0

    cpu_pct = collect_cpu_pct()

    stats = {
        "cpu_pct": cpu_pct,
        "ram_used_mb": ram_used,
        "ram_total_mb": ram_total,
        "ram_pct": ram_pct,
        "swap_used_mb": swap_used,
        "swap_total_mb": swap_total,
        "swap_pct": swap_pct,
        "disk_pct": disk["pct"],
        "disk_used_gb": disk["used_gb"],
        "disk_total_gb": disk["total_gb"],
        "load_avg": f"{load['load_1m']} / {load['load_5m']}",
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    with open(DATA_FILE, "w") as f:
        json.dump(stats, f, indent=2)

    return stats


if __name__ == "__main__":
    while True:
        try:
            collect()
        except Exception as e:
            print(f"Erreur collecte: {e}")
        time.sleep(5)
