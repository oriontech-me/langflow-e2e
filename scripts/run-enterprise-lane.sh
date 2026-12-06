#!/usr/bin/env bash
# Run the @enterprise lane end to end against an Enterprise build of one IBM-Langflow
# ref (#2648): build the image once, then start each variant of
# scripts/lib/enterprise-lane.mjs in turn, run the spec files that assert it, and remove
# it. Standalone, so it runs by hand on the QA VM and, later, from a routine.
#
#   LANGFLOW_EE_REPO=/path/to/IBM-Langflow LANGFLOW_EE_REF=origin/release-1.14.0 \
#     ./scripts/run-enterprise-lane.sh
#   LANGFLOW_EE_REPO=… ENTERPRISE_FETCH_BRANCH=release-1.14.0 ./scripts/run-enterprise-lane.sh
#   LANGFLOW_EE_REPO=… LANGFLOW_EE_REF=… ENTERPRISE_VARIANTS="rbac bypass" ./scripts/run-enterprise-lane.sh
#
# Inputs (environment):
#   LANGFLOW_EE_REPO         a clone of IBM-Langflow (required). Fetching from it needs
#                            whatever credential and proxy the clone's own config holds;
#                            nothing about them belongs in this repository.
#   LANGFLOW_EE_REF          the ref to build, resolved in the clone (required unless
#                            ENTERPRISE_FETCH_BRANCH is set, which defaults it to
#                            origin/<branch>).
#   ENTERPRISE_FETCH_BRANCH  fetch this branch (depth 1) into origin/<branch> first.
#   ENTERPRISE_STABLE=1      run only the tests carrying @stable AND @enterprise.
#   ENTERPRISE_VARIANTS      run only these variants (space- or comma-separated); the
#                            variant map is still checked whole.
#   ENTERPRISE_PORT          the one port every variant is started on (7890).
#   ENTERPRISE_PG_PORT       the host port of the rbac/bypass Postgres (5460), apart from
#                            the start script's defaults a hand-started variant uses.
#   ENTERPRISE_LOGIN_COOLDOWN_S  seconds to wait after a variant starts, before its specs
#                            run (60). EE allows 5 logins per minute per IP, and the
#                            start script spends 2-3 of them on the superuser's rotation;
#                            the first spec of a variant that logs in several users then
#                            met a 429 (the bypass variant, measured on 2026-12-06).
#   ENTERPRISE_RETRIES       Playwright retries (1: each retry spends the login budget
#                            the instance rate-limits per IP).
#   ENTERPRISE_OUT           the run directory (runs/enterprise/<UTC stamp>).
#   ENTERPRISE_IMAGE         the image tag (langflow-enterprise:lane).
#   ENTERPRISE_PRUNE=1       on exit, also remove the image and the build cache
#                            (`docker builder prune -af`, machine-wide: run it under the
#                            heavy-lane lock, as the routine does).
#
# Writes to the run directory: list.json and plan.json (the listing and what runs
# where), <variant>.json (each variant's Playwright JSON report), <variant>.started,
# logs/, run-metadata.json, summary.json and summary.txt.
#
# Exit: 0 green, or `empty` (ENTERPRISE_STABLE=1 with nothing promoted: summary.json
# says so) · 1 a test failed · 3 the lane is broken (the ref, the build, a variant that
# did not start, the map, another Enterprise container running, or a test skipped in
# every variant it ran in) · 2 usage.
#
# The superuser's identity is pinned (scripts/lib/enterprise-lane.mjs, LANE_IDENTITY) and
# every other knob of the start script and the specs is removed from the caller's
# environment first (`enterprise-lane.mjs scrub`): a leftover LANGFLOW_EE_RBAC or
# LANGFLOW_EE_PASSWORD from a manual session must not reach a variant.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT" || exit 2

usage_error() { echo "ERROR: $*" >&2; exit 2; }

EE_REPO="${LANGFLOW_EE_REPO:-}"
EE_REF="${LANGFLOW_EE_REF:-}"
FETCH_BRANCH="${ENTERPRISE_FETCH_BRANCH:-}"
STABLE="${ENTERPRISE_STABLE:-0}"
ONLY="$(printf '%s' "${ENTERPRISE_VARIANTS:-}" | tr ',' ' ')"
PORT="${ENTERPRISE_PORT:-7890}"
PG_PORT="${ENTERPRISE_PG_PORT:-5460}"
RETRIES="${ENTERPRISE_RETRIES:-1}"
COOLDOWN="${ENTERPRISE_LOGIN_COOLDOWN_S:-60}"
IMAGE="${ENTERPRISE_IMAGE:-langflow-enterprise:lane}"
PRUNE="${ENTERPRISE_PRUNE:-0}"
START_SCRIPT="${ENTERPRISE_START_SCRIPT:-$REPO_ROOT/scripts/start-langflow-enterprise.sh}"
STARTED_AT="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${ENTERPRISE_OUT:-$REPO_ROOT/runs/enterprise/$STARTED_AT}"

[ -n "$EE_REPO" ] || usage_error "LANGFLOW_EE_REPO must name a clone of IBM-Langflow."
git -C "$EE_REPO" rev-parse --git-dir > /dev/null 2>&1 || usage_error "LANGFLOW_EE_REPO=$EE_REPO is not a git clone."
if [ -n "$FETCH_BRANCH" ]; then
  [[ "$FETCH_BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || usage_error "ENTERPRISE_FETCH_BRANCH must be a branch name, got '$FETCH_BRANCH'."
  [ -n "$EE_REF" ] || EE_REF="origin/$FETCH_BRANCH"
fi
[ -n "$EE_REF" ] || usage_error "LANGFLOW_EE_REF (or ENTERPRISE_FETCH_BRANCH) must name the ref to build."
case "$STABLE" in 0 | 1) ;; *) usage_error "ENTERPRISE_STABLE must be 0 or 1, got '$STABLE'." ;; esac
case "$PRUNE" in 0 | 1) ;; *) usage_error "ENTERPRISE_PRUNE must be 0 or 1, got '$PRUNE'." ;; esac
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] || usage_error "ENTERPRISE_PORT must be a port number (1024-65535), got '$PORT'."
[[ "$PG_PORT" =~ ^[0-9]+$ ]] && [ "$PG_PORT" -ge 1024 ] && [ "$PG_PORT" -le 65535 ] || usage_error "ENTERPRISE_PG_PORT must be a port number (1024-65535), got '$PG_PORT'."
[[ "$COOLDOWN" =~ ^[0-9]+$ ]] || usage_error "ENTERPRISE_LOGIN_COOLDOWN_S must be a non-negative integer, got '$COOLDOWN'."
[[ "$RETRIES" =~ ^[0-9]+$ ]] || usage_error "ENTERPRISE_RETRIES must be a non-negative integer, got '$RETRIES'."
[ -x "$START_SCRIPT" ] || usage_error "the start script $START_SCRIPT is not executable."

mkdir -p "$OUT/logs" || usage_error "cannot create the run directory $OUT."
echo "Enterprise lane run: $OUT"

STABLE_FLAG=""
[ "$STABLE" = "1" ] && STABLE_FLAG="--stable"
ONLY_FLAG=""
[ -n "$(printf '%s' "$ONLY" | tr -d ' ')" ] && ONLY_FLAG="--only=$(printf '%s' "$ONLY" | xargs | tr ' ' ',')"

EE_COMMIT=""
BUILD_S=""
LANGFLOW_VERSION=""
OSS_REVISION=""

write_metadata() {
  EE_REF="$EE_REF" EE_COMMIT="$EE_COMMIT" IMAGE="$IMAGE" BUILD_S="$BUILD_S" STABLE="$STABLE" \
    ONLY="$ONLY" LANGFLOW_VERSION="$LANGFLOW_VERSION" OSS_REVISION="$OSS_REVISION" \
    STARTED_AT="$STARTED_AT" FINISHED_AT="$(date -u +%Y%m%dT%H%M%SZ)" FILTER="${FILTER:-}" \
    node -e '
      const e = process.env;
      const meta = {
        version: 1, lane: "enterprise", eeRef: e.EE_REF, eeCommit: e.EE_COMMIT || null,
        image: e.IMAGE, buildSeconds: e.BUILD_S === "" ? null : Number(e.BUILD_S),
        langflowVersion: e.LANGFLOW_VERSION || null, ossRevision: e.OSS_REVISION || null,
        stable: e.STABLE === "1", variants: e.ONLY.trim() ? e.ONLY.trim().split(/\s+/) : "all",
        filter: e.FILTER || null, startedAt: e.STARTED_AT, finishedAt: e.FINISHED_AT,
      };
      process.stdout.write(JSON.stringify(meta, null, 2) + "\n");
    ' > "$OUT/run-metadata.json" 2> /dev/null || echo "WARNING: could not write run-metadata.json" >&2
}

# A broken lane before any variant ran: the same summary files, saying why.
abort_broken() {
  echo "LANE BROKEN: $*" >&2
  write_metadata
  REASON="$*" node -e '
    process.stdout.write(JSON.stringify({ version: 1, status: "broken", reasons: [process.env.REASON],
      counts: { passed: 0, failed: 0, flaky: 0, fixme: 0, unevaluated: 0 }, variants: [],
      failed: [], flaky: [], fixme: [], unevaluated: [] }, null, 2) + "\n");
  ' > "$OUT/summary.json"
  node scripts/enterprise-lane.mjs render "$OUT/summary.json" "$OUT/run-metadata.json" > "$OUT/summary.txt" 2> /dev/null || true
  exit 3
}

# Every container a variant of this lane can leave behind, and only those: the names
# are the executor's own (langflow-ee-lane-<variant>, pg-ee-lane-<variant>).
remove_lane_containers() {
  local name
  docker ps -a --format '{{.Names}}' 2> /dev/null | grep -E '^(langflow|pg)-ee-lane-' | while read -r name; do
    docker rm -f "$name" > /dev/null 2>&1 || echo "WARNING: could not remove container $name" >&2
  done
}

cleanup() {
  local rc=$?
  trap '' TERM INT
  remove_lane_containers
  if [ "$PRUNE" = "1" ]; then
    docker rmi "$IMAGE" > /dev/null 2>&1 || true
    docker builder prune -af > /dev/null 2>&1 || echo "WARNING: docker builder prune failed — the build cache may be left" >&2
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# --- the ref --------------------------------------------------------------------------
if [ -n "$FETCH_BRANCH" ]; then
  echo "Fetching $FETCH_BRANCH into $EE_REPO"
  git -C "$EE_REPO" fetch --quiet --depth 1 origin "+refs/heads/$FETCH_BRANCH:refs/remotes/origin/$FETCH_BRANCH" \
    > "$OUT/logs/fetch.log" 2>&1 < /dev/null || abort_broken "could not fetch $FETCH_BRANCH (logs/fetch.log)"
fi
EE_COMMIT="$(git -C "$EE_REPO" rev-parse --verify --quiet "$EE_REF^{commit}")" \
  || abort_broken "$EE_REF does not resolve to a commit in $EE_REPO"
echo "EE ref $EE_REF -> $EE_COMMIT"

# --- what runs where ------------------------------------------------------------------
FILTER="$(node scripts/enterprise-lane.mjs filter $STABLE_FLAG)" || abort_broken "could not compose the lane's --grep"
# Unset: inherited, it sends the --list JSON to a file and leaves stdout empty (lesson 14).
( unset PLAYWRIGHT_JSON_OUTPUT_NAME; env PW_ENTERPRISE=1 npx playwright test --grep "$FILTER" --list --pass-with-no-tests --reporter=json ) \
  > "$OUT/list.json" 2> "$OUT/logs/list.log" < /dev/null || abort_broken "the lane's listing failed (logs/list.log)"
# shellcheck disable=SC2086  # the flags are single words, empty when unset
node scripts/enterprise-lane.mjs select "$OUT/list.json" $STABLE_FLAG $ONLY_FLAG > "$OUT/plan.json" \
  || abort_broken "could not decide what the lane runs"
PLAN_OK="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(p.verified?"yes":"no: "+p.reason)' "$OUT/plan.json" 2> /dev/null)"
[ "$PLAN_OK" = "yes" ] || abort_broken "the variant map does not agree with the listing — ${PLAN_OK#no: }"
RUNS="$(node scripts/enterprise-lane.mjs runs "$OUT/plan.json")" || abort_broken "could not read the plan's runs"
SCRUB="$(node scripts/enterprise-lane.mjs scrub)" || abort_broken "could not read the variables to scrub"
scrub_args=()
for var in $SCRUB; do scrub_args+=(-u "$var"); done

if [ -n "$RUNS" ]; then
  # Another Enterprise container beside the lane's: two EE instances have had the kernel
  # kill one on a small host (see the start script), and a hand-started variant holds
  # the knobs this run is about to compare. Refuse rather than share the machine.
  others="$(docker ps --format '{{.Names}}' 2> /dev/null | grep -E '^langflow-ee-' | grep -vE '^langflow-ee-lane-' | tr '\n' ' ')"
  [ -z "$others" ] || abort_broken "another Enterprise container is running: ${others% } — stop it first"

  # --- the image, once ------------------------------------------------------------------
  echo "Building $IMAGE at $EE_COMMIT"
  build_start=$(date +%s)
  env "${scrub_args[@]}" LANGFLOW_EE_REPO="$EE_REPO" LANGFLOW_EE_REF="$EE_COMMIT" LANGFLOW_EE_IMAGE="$IMAGE" LANGFLOW_EE_BUILD_ONLY=1 \
    "$START_SCRIPT" > "$OUT/logs/build.log" 2>&1 < /dev/null || abort_broken "the EE image did not build (logs/build.log)"
  BUILD_S=$(($(date +%s) - build_start))
  echo "Image ready in ${BUILD_S}s"

  # --- each variant in turn -------------------------------------------------------------
  while IFS=$'\t' read -r name start_env test_env files; do
    [ -n "$name" ] || continue
    echo "--- variant $name ---"
    remove_lane_containers
    printf '0\n' > "$OUT/$name.started"
    start_args=()
    if [ "$start_env" != "-" ]; then for kv in $start_env; do start_args+=("$kv"); done; fi
    if ! env "${scrub_args[@]}" ${start_args[@]+"${start_args[@]}"} \
      LANGFLOW_EE_REPO="$EE_REPO" LANGFLOW_EE_REF="$EE_COMMIT" LANGFLOW_EE_IMAGE="$IMAGE" \
      LANGFLOW_EE_PORT="$PORT" LANGFLOW_EE_CONTAINER="langflow-ee-lane-$name" LANGFLOW_EE_PG_CONTAINER="pg-ee-lane-$name" \
      LANGFLOW_EE_PG_PORT="$PG_PORT" \
      "$START_SCRIPT" > "$OUT/logs/$name-start.log" 2>&1 < /dev/null; then
      echo "variant $name: the instance did not start (logs/$name-start.log)" >&2
      continue
    fi
    printf '1\n' > "$OUT/$name.started"
    if [ -z "$LANGFLOW_VERSION" ]; then
      LANGFLOW_VERSION="$(curl -sf -m 10 "http://localhost:$PORT/api/v1/version" < /dev/null \
        | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).version||""))}catch{}})' 2> /dev/null || true)"
      OSS_REVISION="$(docker exec "langflow-ee-lane-$name" cat /app/LANGFLOW_OSS_REVISION 2> /dev/null < /dev/null | tr -d '[:space:]' || true)"
    fi
    if [ "$COOLDOWN" -gt 0 ]; then
      echo "variant $name: waiting ${COOLDOWN}s for the login rate-limit window the start spent"
      sleep "$COOLDOWN"
    fi
    test_args=()
    if [ "$test_env" != "-" ]; then for kv in $test_env; do test_args+=("$kv"); done; fi
    rc=0
    # The same scrub, then the pinned identity in test_args: the specs log in with the
    # passwords the container was started with, whatever the caller or .env holds.
    # shellcheck disable=SC2086  # $files is a space-separated list of spec paths
    env "${scrub_args[@]}" ${test_args[@]+"${test_args[@]}"} PW_ENTERPRISE=1 PLAYWRIGHT_BASE_URL="http://localhost:$PORT/" \
      PLAYWRIGHT_RETRIES="$RETRIES" PLAYWRIGHT_JSON_OUTPUT_NAME="$OUT/$name.json" \
      npx playwright test --grep "$FILTER" --reporter=list,json $files > "$OUT/logs/$name.log" 2>&1 < /dev/null || rc=$?
    echo "variant $name: playwright exit $rc"
    remove_lane_containers
  done <<< "$RUNS"
fi

write_metadata
node scripts/enterprise-lane.mjs summarize "$OUT/plan.json" "$OUT" > "$OUT/summary.json" \
  || abort_broken "could not summarize the run"
node scripts/enterprise-lane.mjs render "$OUT/summary.json" "$OUT/run-metadata.json" > "$OUT/summary.txt" || true
cat "$OUT/summary.txt"
STATUS="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).status||""))' "$OUT/summary.json" 2> /dev/null)"
case "$STATUS" in
  green | empty) exit 0 ;;
  red) exit 1 ;;
  *) exit 3 ;;
esac
