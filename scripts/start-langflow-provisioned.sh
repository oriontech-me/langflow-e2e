#!/usr/bin/env bash
# Brings up the backend on LANGFLOW_PORT through the environment's hook
# (TARGET_KIND=provisioned, #2640). scripts/run-e2e.sh runs it once per shard port,
# through backend_starter, exactly as it runs the source and docker starters.
#
# The hook is the machine's, never this repository's: for the OpenShift lane it
# recreates a LangflowInstance and its tunnel. Its contract (docs/infra/daily-lane.md):
#   <hook> start   a FRESH backend serving LANGFLOW_IMAGE, answering on
#                  127.0.0.1:LANGFLOW_PORT; returns once it does, non-zero otherwise.
#                  LANGFLOW_READY_TIMEOUT_S is the run's budget for that.
#   <hook> stop    idempotent; nothing to stop is success.
# The run probes /health_check after `start` returns, as for every kind.
set -euo pipefail
: "${LANGFLOW_PROVISION_HOOK:?LANGFLOW_PROVISION_HOOK is required}"
: "${LANGFLOW_PORT:?LANGFLOW_PORT is required}"
: "${LANGFLOW_IMAGE:?LANGFLOW_IMAGE is required}"
export LANGFLOW_PORT LANGFLOW_IMAGE
export LANGFLOW_READY_TIMEOUT_S="${LANGFLOW_READY_TIMEOUT_S:-300}"
echo "provisioned: starting the backend on 127.0.0.1:${LANGFLOW_PORT} (${LANGFLOW_IMAGE}) through ${LANGFLOW_PROVISION_HOOK}"
exec "$LANGFLOW_PROVISION_HOOK" start
