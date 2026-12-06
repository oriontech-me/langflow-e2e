#!/usr/bin/env bash
# Takes down the backend on LANGFLOW_PORT through the environment's hook
# (TARGET_KIND=provisioned, #2640). Used by run-e2e.sh's cleanup, by its hygiene (a
# killed run's leftovers) and at the end of each shard, through backend_stopper.
# The hook's `stop` is idempotent: nothing to stop is success. Contract in
# scripts/start-langflow-provisioned.sh and docs/infra/daily-lane.md.
set -euo pipefail
: "${LANGFLOW_PROVISION_HOOK:?LANGFLOW_PROVISION_HOOK is required}"
: "${LANGFLOW_PORT:?LANGFLOW_PORT is required}"
export LANGFLOW_PORT
exec "$LANGFLOW_PROVISION_HOOK" stop
