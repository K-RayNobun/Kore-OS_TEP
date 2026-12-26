#!/bin/bash
# Cron job — Surveillance des workers par groupes de 3 zones toutes les 10 minutes
# Groupe 1 (Z1-Z3) : minutes 0, 20, 40
# Groupe 2 (Z4-Z6) : minutes 10, 30, 50
# Rapport écrit dans /root/hermes-kore-fusion/cron/monitoring/cron-report.json

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

MINUTE=$(date +%M)
GROUP=$(( (10#$MINUTE / 10) % 2 ))

if [ $GROUP -eq 0 ]; then
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Cron: Surveillance groupe Z1-Z3" >> /var/log/caddy/cron-monitor.log
    /usr/bin/python3 /root/hermes-kore-fusion/cron/monitoring/cron-monitor.py >> /var/log/caddy/cron-monitor.log 2>&1
else
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Cron: Surveillance groupe Z4-Z6" >> /var/log/caddy/cron-monitor.log
    /usr/bin/python3 /root/hermes-kore-fusion/cron/monitoring/cron-monitor.py >> /var/log/caddy/cron-monitor.log 2>&1
fi
