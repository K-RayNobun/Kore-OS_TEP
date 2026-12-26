#!/bin/bash
# Lancement des 4 nouveaux workers pour les fonctionnalités restantes

WORKERS=(
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-chat-worker.py"
  "/root/hermes-kore-fusion/zones/Z4/workers/z4-model-switcher.py"
  "/root/hermes-kore-fusion/zones/Z6/workers/z6-session-isolator.py"
  "/root/hermes-kore-fusion/zones/Z5/workers/z5-finality-narrator.py"
)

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

echo "=== Tous les 4 nouveaux workers lancés en boucle continue ==="
echo "Logs dans /var/log/caddy/z5-chat-worker.log, z4-model-switcher.log, z6-session-isolator.log, z5-finality-narrator.log"
