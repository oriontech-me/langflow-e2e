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
#
# The budget is ENFORCED here, not only passed: the run starts a local backend
# synchronously, so a hook that hangs (an `oc wait` with no timeout) would hang its shard
# and the whole run. Past LANGFLOW_READY_TIMEOUT_S the hook is sent SIGALRM and the
# start fails. perl's alarm rather than timeout(1), which macOS does not ship. A child
# the hook left running is the hook's to clean up; its `stop` runs in cleanup anyway.
set -euo pipefail
: "${LANGFLOW_PROVISION_HOOK:?LANGFLOW_PROVISION_HOOK is required}"
: "${LANGFLOW_PORT:?LANGFLOW_PORT is required}"
: "${LANGFLOW_IMAGE:?LANGFLOW_IMAGE is required}"
export LANGFLOW_PORT LANGFLOW_IMAGE
export LANGFLOW_READY_TIMEOUT_S="${LANGFLOW_READY_TIMEOUT_S:-300}"
echo "provisioned: starting the backend on 127.0.0.1:${LANGFLOW_PORT} (${LANGFLOW_IMAGE}) through ${LANGFLOW_PROVISION_HOOK}"
case "$LANGFLOW_READY_TIMEOUT_S" in
  "" | *[!0-9]* | 0) echo "LANGFLOW_READY_TIMEOUT_S must be a positive number of seconds, got: '${LANGFLOW_READY_TIMEOUT_S}'" >&2; exit 2 ;;
esac
exec perl -e 'alarm shift @ARGV; exec { $ARGV[0] } @ARGV or die "cannot run $ARGV[0]: $!\n"' \
  "$LANGFLOW_READY_TIMEOUT_S" "$LANGFLOW_PROVISION_HOOK" start
