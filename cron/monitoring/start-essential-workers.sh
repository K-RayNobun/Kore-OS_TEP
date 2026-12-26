#!/bin/bash
# Lancement des 12 workers essentiels en boucle continue

WORKERS=(
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-skills-builder.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-roles-config.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-quotas-config.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-model-switcher.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-chat-worker.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-finality-narrator.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-trace-logger.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-session-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-lane-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-instruction-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-session-isolator.py"
  "/root/hermes-kore-fusion/zones/Z3/workers/z3-vps-monitor-collector.py"
)

echo "=== LANCEMENT DES 12 WORKERS ESSENTIELS EN BOUCLE ==="

for worker in "${WORKERS[@]}"; do
  worker_name=$(basename "$worker" .py)
  log_file="/var/log/caddy/${worker_name}.log"
  echo "Lancement en boucle: $worker_name"
  (
    while true; do
      echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Démarrage de $worker_name" >> "$log_file"
      python3 "$worker" >> "$log_file" 2>&1
      exit_code=$?
      echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $worker_name arrêté (code: $exit_code), redémarrage dans 5s..." >> "$log_file"
      sleep 5
    done
  ) &
done

echo "=== 12 workers essentiels lancés ==="