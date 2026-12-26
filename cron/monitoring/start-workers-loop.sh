#!/bin/bash
# Script de lancement en boucle continue pour tous les 18 workers
# Chaque worker s'exécute en boucle jusqu'à arrêt manuel
# Logs individuels dans /var/log/caddy/

WORKERS=(
  "/root/hermes-kore-fusion/zones/Z1/workers/z1-frontend-builder.py"
  "/root/hermes-kore-fusion/zones/Z1/workers/z1-ui-component-dev.py"
  "/root/hermes-kore-fusion/zones/Z1/workers/z1-session-lane-ui.py"
  "/root/hermes-kore-fusion/zones/Z2/workers/z2-api-session-dev.py"
  "/root/hermes-kore-fusion/zones/Z2/workers/z2-api-worker-dev.py"
  "/root/hermes-kore-fusion/zones/Z2/workers/z2-api-quota-dev.py"
  "/root/hermes-kore-fusion/zones/Z3/workers/z3-vps-monitor.py"
  "/root/hermes-kore-fusion/zones/Z3/workers/z3-quota-tracker.py"
  "/root/hermes-kore-fusion/zones/Z3/workers/z3-background-tasks.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-skills-builder.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-roles-config.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-quotas-config.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-trace-logger.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-mcp-monitor.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-log-viewer-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-session-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-lane-dev.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-instruction-dev.py"
)

echo "=== LANCEMENT EN BOUCLE CONTINUE DES 18 WORKERS ==="
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) - Démarrage de tous les workers en boucle" >> /var/log/caddy/workers-loop.log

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

echo "=== Tous les 18 workers lancés en boucle continue ==="
echo "Logs dans /var/log/caddy/z*-*.log"
echo "Surveillance cron toutes les 10 min via /root/hermes-kore-fusion/cron/monitoring/cron-monitor.sh"
