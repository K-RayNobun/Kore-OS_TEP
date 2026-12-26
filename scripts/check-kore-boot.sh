#!/bin/bash
mkdir -p /root/hermes-kore-fusion/data/reports /root/hermes-kore-fusion/workspace /root/hermes-kore-fusion/data/browser-context /root/hermes-kore-fusion/data/kore-vault /root/hermes-kore-fusion/data/elo-state
cd /root/Kore-OS_TEP || exit 1
KORE_DB_PATH=/root/hermes-kore-fusion/data/tasks.db \
KORE_DATA_ROOT=/root/hermes-kore-fusion/data \
KORE_WORKSPACE_ROOT=/root/hermes-kore-fusion/workspace \
NODE_ENV=production \
timeout 25 npx tsx src/index.ts < /dev/null 2>&1 | head -3
