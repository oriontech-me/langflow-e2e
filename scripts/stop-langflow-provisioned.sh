#!/usr/bin/env bash
# Takes down the backend on LANGFLOW_PORT through the environment's hook
# (TARGET_KIND=provisioned, #2640). Used by run-e2e.sh's cleanup, by its hygiene (a
# killed run's leftovers) and at the end of each shard, through backend_stopper.
# The hook's `stop` is idempotent: nothing to stop is success. Contract in
# scripts/start-langflow-provisioned.sh and docs/infra/daily-lane.md.
#
# Bounded like the start (#2642 review): cleanup runs the four stops one after another,
# and a lane that brings its cluster down after the run waits for them, so a `stop` that
# hangs on a wedged cluster would keep the cluster on. Past LANGFLOW_STOP_TIMEOUT_S
# (default 120) the hook gets SIGALRM and the stop fails.
set -euo pipefail
: "${LANGFLOW_PROVISION_HOOK:?LANGFLOW_PROVISION_HOOK is required}"
: "${LANGFLOW_PORT:?LANGFLOW_PORT is required}"
export LANGFLOW_PORT
LANGFLOW_STOP_TIMEOUT_S="${LANGFLOW_STOP_TIMEOUT_S:-120}"
case "$LANGFLOW_STOP_TIMEOUT_S" in
  "" | *[!0-9]* | 0) echo "LANGFLOW_STOP_TIMEOUT_S must be a positive number of seconds, got: '${LANGFLOW_STOP_TIMEOUT_S}'" >&2; exit 2 ;;
esac
exec perl -e 'alarm shift @ARGV; exec { $ARGV[0] } @ARGV or die "cannot run $ARGV[0]: $!\n"' \
  "$LANGFLOW_STOP_TIMEOUT_S" "$LANGFLOW_PROVISION_HOOK" stop
