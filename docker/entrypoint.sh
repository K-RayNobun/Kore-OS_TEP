#!/bin/sh
# Runs the HTTP gateway and the engine in one container. Both share the SQLite file
# and talk over the IPC socket. A signal received by the script stops both processes.
set -eu

: "${KORE_CORE_TOKEN:?KORE_CORE_TOKEN must be set: the gateway refuses to start without it}"

node dist/server.js &
GATEWAY_PID=$!
node dist/index.js &
ENGINE_PID=$!

stop() {
  kill -TERM "$ENGINE_PID" 2>/dev/null || true
  kill -TERM "$GATEWAY_PID" 2>/dev/null || true
  wait "$ENGINE_PID" 2>/dev/null || true
  wait "$GATEWAY_PID" 2>/dev/null || true
  exit 0
}
trap stop INT TERM

# If either process dies the container stops, so the orchestrator restarts it.
while kill -0 "$GATEWAY_PID" 2>/dev/null && kill -0 "$ENGINE_PID" 2>/dev/null; do
  sleep 2
done
echo "kore: gateway or engine exited, stopping container" >&2
stop
