#!/usr/bin/env bash
# The OpenShift shadow lane: what e2e-routine-openshift.service runs (#2642).
#
# ## What it is
#
# The daily's @stable, run a second time on the same machine, against backends that live
# in an OpenShift Local cluster on it instead of venvs: one LangflowInstance per shard,
# serving the nightly image of the version the daily served, reached on the daily's own
# ports. Then the two verdicts are compared test by test. Phase 11 of the OpenShift plan
# did this by hand once (1096 tests on both sides, every daily failure matched); this is
# that round on a schedule, kept in parallel with the daily until the comparison has
# been read for one to two weeks. Switching anything over is a separate decision.
#
# It has NO consequence. No issue, no Slack, no @stable removal, no platform post, no
# history on the source: the switches are off and the publishing credentials unset, as
# for the image shadow (ops/vm/run-shadow.sh). Its result stays on this machine, its
# ledger is its own, and its watchdog's timer ships but is not enabled while the lane
# is in parallel (ops/systemd/README.md).
#
# ## What it compares with
#
# Today's daily: the version it served, the suite commit it ran and the provider and
# model it used, read from its run-metadata.json. No daily today is `skipped`, as for
# the migration routine: the daily's watchdog already says the daily is missing, and a
# lane that exists to be compared has nothing to be compared with. The suite runs from
# a worktree of its own at the daily's commit, never from the clone, which the daily's
# @stable removal and the mirror sync move.
#
# The daily also runs its scheduled lanes (destructive, serving, background) after the
# shards. This lane runs none of them, so their tests show up in the comparison as the
# daily's alone: a known difference, not a finding.
#
# ## The environment's hook
#
# What a cluster is, where it runs and how a backend in it is recreated (its
# namespaces, its operator, its credentials, its tunnels) is the machine's and stays off
# this public repository. One executable, OPENSHIFT_HOOK, named in the lane file or in
# the environment, answers four verbs:
#
#   <hook> cluster-up     the cluster is running and its API answers; a cluster that is
#                         already up is success. Run after a reboot too: the cluster does
#                         not come back by itself (measured 2026-12-06).
#   <hook> cluster-down   the cluster is OFF when this returns -- not "asked to stop":
#                         stopped, waited for, and verified. Idempotent. Never --force
#                         first: a loaded cluster takes about 4.5 min to shut down,
#                         longer than `crc stop` waits before it reports a failure.
#   <hook> start | stop   one shard's backend, the provisioned target's contract
#                         (scripts/start-langflow-provisioned.sh, docs/infra/daily-lane.md).
#
# Each verb runs under a budget this script enforces, in a process group of its own: past
# the budget the whole group gets SIGTERM, then SIGKILL 10 s later, and the verb has
# failed; the same if the routine itself is stopped meanwhile. The group, not only the
# hook: a `crc start` the hook left running would fight the cluster-down that cleanup
# runs next. A child that leaves the group (setsid, a daemon) is the hook's to stop. The verb starts with SIGTERM at its default
# action even when the caller ignores it (routine.sh's EXIT trap does, while cleanup
# runs), so a hook may signal its own children.
#
# ## The cluster is never left on
#
# The cluster competes with the daily for the machine (a lost session left it running
# for two days in December, and only the weekend kept it away from a daily). So:
#
#   - cleanup brings it down whenever this routine took its turn, however the run ended:
#     a verdict, a failure, the daily's SIGTERM. The unit's TimeoutStopSec leaves room
#     for the 4.5 min a loaded cluster takes;
#   - a run that never took its turn touches nothing: the cluster may be the work of
#     whoever holds the machine;
#   - and e2e-openshift-safety-stop.timer runs `run-openshift.sh safety-stop` on weekday
#     mornings before the daily's window, which stops this routine if it is somehow still
#     running and brings the cluster down whoever started it.
#
# Usage:
#   run-openshift.sh               # the routine (what the unit runs)
#   run-openshift.sh safety-stop   # what e2e-openshift-safety-stop.service runs
set -uo pipefail

REPO="${E2E_ROUTINE_REPO:-/root/e2e-qa}"

# The hook, from the environment or the lane file. Read with sed, never sourced: the lane
# file is the destination's configuration, and nothing in it but this name is needed here.
openshift_hook_path() {
  if [ -n "${OPENSHIFT_HOOK:-}" ]; then
    printf '%s\n' "$OPENSHIFT_HOOK"
    return
  fi
  sed -n 's/^\(export \)\{0,1\}OPENSHIFT_HOOK=//p' "${E2E_ROUTINE_LANE:-/root/.e2e-lane}" 2> /dev/null \
    | tail -n 1 | sed "s/^[\"']//; s/[\"']$//"
}

# Why the hook cannot be used, or nothing.
openshift_hook_problem() {
  local hook="$1"
  case "$hook" in
    "") echo "no OPENSHIFT_HOOK in the environment or in ${E2E_ROUTINE_LANE:-/root/.e2e-lane}: the executable that brings the cluster and its backends up and down is the machine's, and this machine names none"; return ;;
    /*) ;;
    *) echo "OPENSHIFT_HOOK must be an absolute path, got: '$hook'"; return ;;
  esac
  [ -f "$hook" ] && [ -x "$hook" ] || echo "OPENSHIFT_HOOK is not an executable file: $hook"
}

# openshift_hook_run <budget_s> <verb>: the hook's verb in its own process group, the
# group stopped past the budget (exit 142, as for an alarm). perl rather than timeout(1),
# which macOS does not ship, as in start-langflow-provisioned.sh.
openshift_hook_run() {
  local budget="$1" verb="$2"
  perl -e '
    my $budget = shift @ARGV;
    my $pid = fork() // die "cannot fork: $!\n";
    if ($pid == 0) {
      setpgrp(0, 0);
      $SIG{TERM} = $SIG{INT} = "DEFAULT";
      exec { $ARGV[0] } @ARGV or die "cannot run $ARGV[0]: $!\n";
    }
    # Both sides, so the group exists whichever of the two runs first.
    setpgrp($pid, $pid);
    my $done = 0;
    my $stop = sub {
      my ($why, $code) = @_;
      return if $done;
      print STDERR "$why: stopping the hook'"'"'s process group\n";
      kill "TERM", -$pid;
      for (1 .. 10) { last if waitpid($pid, 1) > 0; sleep 1; }
      kill "KILL", -$pid;
      waitpid($pid, 0);
      exit $code;
    };
    $SIG{ALRM} = sub { $stop->("the hook ran past its ${budget}s budget", 142) };
    # Stopped itself (systemd, the safety stop): the group goes with it, so no crc is
    # left running beside the cluster-down that cleanup runs next.
    $SIG{TERM} = sub { $stop->("stopped by SIGTERM", 143) };
    $SIG{INT} = sub { $stop->("interrupted", 130) };
    alarm $budget;
    waitpid($pid, 0);
    $done = 1;
    alarm 0;
    exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
  ' "$budget" "$OS_HOOK" "$verb"
}

openshift_positive() {
  case "$2" in
    "" | *[!0-9]* | 0) echo "$1 must be a positive number of seconds, got: '$2'"; return 1 ;;
  esac
}

# --- the safety stop ------------------------------------------------------------------

openshift_safety_stop() {
  export HOME="${HOME:-/root}"
  export PATH="$HOME/.local/bin:$PATH"
  local down_budget="${OPENSHIFT_DOWN_TIMEOUT_S:-900}" why
  echo "=== openshift safety stop $(date -u +%Y-%m-%dT%H:%M:%SZ) ==="
  why="$(openshift_positive OPENSHIFT_DOWN_TIMEOUT_S "$down_budget")" || { echo "FATAL: $why"; return 1; }
  OS_HOOK="$(openshift_hook_path)"
  why="$(openshift_hook_problem "$OS_HOOK")"
  [ -z "$why" ] || { echo "FATAL: $why"; return 1; }
  local st
  st="$(systemctl show -p ActiveState --value e2e-routine-openshift.service 2> /dev/null || true)"
  case "$st" in
    activating | active | reloading | deactivating)
      # Synchronous: its cleanup brings the cluster down within the unit's TimeoutStopSec.
      echo "WARNING: e2e-routine-openshift.service is $st this close to the daily's window -- stopping it"
      systemctl stop e2e-routine-openshift.service || echo "WARNING: could not stop e2e-routine-openshift.service"
      ;;
  esac
  # Whoever started it: the morning window is the daily's.
  if openshift_hook_run "$down_budget" cluster-down; then
    echo "the cluster is off"
  else
    echo "FATAL: the cluster could not be brought down (hook exit $?): it may still be running into the daily's window"
    return 1
  fi
}

# --- the routine ----------------------------------------------------------------------

main() {
  # shellcheck source=lib/routine.sh
  . "$REPO/ops/vm/lib/routine.sh"
  routine_start openshift
  # Visibility, decided 2026-12-06 (#2642): none while the lane runs in parallel with the
  # daily. Its result stays on this machine; the comparison is read by hand.
  ROUTINE_ISSUE=0
  ROUTINE_SLACK=never

  local budget="${OPENSHIFT_WAIT_BUDGET_S:-1800}"
  OS_UP_BUDGET="${OPENSHIFT_UP_TIMEOUT_S:-1200}"
  OS_DOWN_BUDGET="${OPENSHIFT_DOWN_TIMEOUT_S:-900}"
  local start_budget="${OPENSHIFT_BACKEND_START_TIMEOUT_S:-1800}" v why
  for v in OPENSHIFT_WAIT_BUDGET_S:"$budget" OPENSHIFT_UP_TIMEOUT_S:"$OS_UP_BUDGET" \
    OPENSHIFT_DOWN_TIMEOUT_S:"$OS_DOWN_BUDGET" OPENSHIFT_BACKEND_START_TIMEOUT_S:"$start_budget"; do
    why="$(openshift_positive "${v%%:*}" "${v#*:}")" || routine_end failed "$why"
  done

  OS_HOOK="$(openshift_hook_path)"
  why="$(openshift_hook_problem "$OS_HOOK")"
  [ -z "$why" ] || routine_end failed "$why"
  # The provider keys come from the secrets file; without it the suite would list fewer
  # specs and the comparison would charge OpenShift with the difference.
  local secrets="${E2E_ROUTINE_SECRETS:-/root/.e2e-secrets}"
  [ -r "$secrets" ] || routine_end failed "$secrets is missing or unreadable: no provider keys for the run"

  # --- what it compares with: today's daily, before waiting for anything -------------
  local meta
  meta="$(openshift_daily_metadata)"
  [ -n "$meta" ] || routine_end skipped "no daily ran today with a version recorded: there is nothing to compare with"
  local daily_dir version suite provider model
  daily_dir="$(dirname "$meta")"
  version="$(openshift_json langflow_version < "$meta")"
  suite="$(openshift_json suite_sha < "$meta")"
  provider="$(openshift_json model_used_provider < "$meta")"
  model="$(openshift_json model_used_id < "$meta")"
  routine_set DAILY_RUN "$daily_dir"
  routine_set TARGET "$version"
  case "$version" in
    *[!0-9A-Za-z.+-]*) routine_end failed "the daily recorded a version that is not one: '$version'" ;;
  esac
  [[ "$suite" =~ ^[0-9a-f]{40}$ ]] || routine_end failed "the daily recorded no full suite commit: '$suite'"
  routine_set SUITE "$suite"
  echo "daily: $daily_dir (langflow $version, suite $suite, model ${provider:-?}/${model:-?})"

  routine_wait_turn "$budget"
  # From here on the machine is this routine's, and so is bringing the cluster down. A
  # run that ended `skipped` above must not stop a cluster someone else is using.
  OS_TURN=1

  # --- the suite: the daily's own commit, in a worktree of its own -------------------
  local wt="$RT_STATE/wt"
  git -C "$RT_REPO" worktree prune
  if [ -e "$wt" ] && [ "$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir 2> /dev/null)" != "$(git -C "$RT_REPO" rev-parse --path-format=absolute --git-common-dir)" ]; then
    echo "WARNING: $wt is not a worktree of $RT_REPO -- removing it and creating it again"
    rm -rf "$wt"
    git -C "$RT_REPO" worktree prune
  fi
  if [ -e "$wt" ]; then
    git -C "$wt" checkout -q --detach --force "$suite" || routine_end failed "could not move $wt to $suite"
  else
    git -C "$RT_REPO" worktree add -q --detach "$wt" "$suite" || routine_end failed "could not create $wt at $suite"
  fi
  [ "$(git -C "$wt" rev-parse HEAD)" = "$suite" ] || routine_end failed "$wt is not at $suite after the checkout"
  # The provider keys that decide which spec files enter the suite are read from the
  # working copy's .env (run-e2e.sh, #1764): linked from the clone, as the shadow does,
  # so the two lanes list the same suite.
  if [ -f "$RT_REPO/.env" ]; then ln -sfn "$RT_REPO/.env" "$wt/.env"; else rm -f "$wt/.env"; fi

  # --- the cluster ------------------------------------------------------------------
  echo "--- cluster up (budget ${OS_UP_BUDGET}s) ---"
  local t0=$SECONDS
  openshift_hook_run "$OS_UP_BUDGET" cluster-up 8>&- \
    || routine_end failed "the cluster did not come up within ${OS_UP_BUDGET}s (hook exit $?)"
  routine_set CLUSTER_UP_S "$((SECONDS - t0))"

  # --- the run ----------------------------------------------------------------------
  local ledger="${OPENSHIFT_LEDGER:-${XDG_STATE_HOME:-$HOME/.local/state}/langflow-e2e-openshift}"
  local official_ledger="${OPENSHIFT_OFFICIAL_LEDGER:-${XDG_STATE_HOME:-$HOME/.local/state}/langflow-e2e}"
  mkdir -p "$ledger" "$RT_STATE/runs"
  echo "--- run-e2e.sh (provisioned, langflow-nightly:$version) ---"
  # The daily balances its shards on the official ledger's durations (run-daily.sh,
  # USE_LEDGER_DURATIONS=1), and rewrites that table when it ends. The table it READ is
  # kept in its run dir; the same table and the same suite give the same partition, so a
  # failure that cascades inside one shard has the same neighbours on both sides. A daily
  # from before that snapshot existed falls back to the ledger's current table: close,
  # not identical.
  if [ -f "$daily_dir/spec-durations.used.json" ]; then
    cp -f "$daily_dir/spec-durations.used.json" "$ledger/spec-durations.json"
    routine_set PARTITION "the daily's"
  elif [ -f "$official_ledger/spec-durations.json" ]; then
    cp -f "$official_ledger/spec-durations.json" "$ledger/spec-durations.json"
    routine_set PARTITION "the ledger's current table, not the one the daily read"
    echo "WARNING: the daily kept no spec-durations.used.json: balancing on the ledger's current table, which already holds the daily's own timings"
  else
    routine_set PARTITION "the tracked table"
    echo "WARNING: no durations table from the daily or its ledger: the shards are balanced on the tracked table, not the daily's"
  fi
  local code=0
  (
    set +u
    # The provider keys, and nothing that can publish (run-shadow.sh says why both the
    # credentials and gh's stored login are taken away, not only the switches).
    # Sourced as the shadow sources it: what the file exports reaches the run, and
    # nothing else.
    # shellcheck disable=SC1090
    . "$secrets"
    unset SOURCE_PUSH_TOKEN GH_TOKEN GITHUB_TOKEN QA_E2E_AUTOMATION_TOKEN SUPABASE_SERVICE_ROLE_KEY SLACK_WEBHOOK_URL
    unset GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY_FILE
    mkdir -p "$RT_STATE/no-gh-login"
    export GH_CONFIG_DIR="$RT_STATE/no-gh-login"
    export TARGET_SSH=local TARGET_KIND=provisioned
    export LANGFLOW_IMAGE="langflowai/langflow-nightly:$version"
    export LANGFLOW_PROVISION_HOOK="$OS_HOOK"
    export BACKEND_START_TIMEOUT_S="$start_budget"
    # The daily's ports: the heavy-lane lock keeps the two apart, and the hook maps each
    # port to its backend.
    export BASE_PORT=7870 SHARDS=4 ECHO_PORT=8080 OLLAMA_PORT=11434
    export WORKFLOW_ID=daily-stable-vm-openshift LEDGER_DIR="$ledger" RUNS_ROOT="$RT_STATE/runs"
    export CREATE_ISSUE=0 AUTO_REMOVE=0 HISTORY_TO_SOURCE=0 NOTIFY_SLACK=0 NOTIFY_SLACK_ALWAYS=0 POST_QA_PLATFORM=0
    export CHECK_MIRROR=0 E2E_LANES="" USE_LEDGER_DURATIONS=1
    # The daily's pair, declared rather than re-rotated: same day, same provider and model.
    [ -n "$provider" ] && export DECLARED_MODEL_PROVIDER="$provider"
    [ -n "$model" ] && export DECLARED_MODEL_ID="$model"
    unset LANGFLOW_SRC_RUN_CMD LANGFLOW_SRC_FRONTEND_DIR TARGET_VENV PREPARE_TARGET
    # exec: on SIGTERM the run's own cleanup (each shard's `stop`, bounded by
    # LANGFLOW_STOP_TIMEOUT_S) finishes before this shell's trap brings the cluster down,
    # instead of racing it.
    cd "$wt" && exec ./scripts/run-e2e.sh
  ) 8>&- || code=$?
  routine_set RUN_EXIT "$code"
  echo "--- run-e2e.sh exit=$code ---"

  # --- the comparison this lane exists for -----------------------------------------
  local date out json n
  date="$(date -u +%Y-%m-%d)"
  out="$RT_LOG_DIR/compare-$date.txt"
  local args=(--history "$ledger/daily-history.jsonl" --history "$official_ledger/daily-history.jsonl"
    --date "$date" --ci-workflow daily-stable-vm --ci-label VM+wheel
    --vm-workflow daily-stable-vm-openshift --vm-label VM+OpenShift)
  if ! (cd "$wt" && node scripts/compare-lane-verdicts.mjs "${args[@]}") > "$out" 2>&1; then
    routine_set COMPARISON "$out"
    routine_end failed "no comparison with the daily (run-e2e.sh exit $code): $(tail -n 1 "$out")"
  fi
  routine_set COMPARISON "$out"
  json="$( (cd "$wt" && node scripts/compare-lane-verdicts.mjs "${args[@]}" --json) 2> /dev/null)"
  n="$(printf '%s' "$json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s);console.log(r.comparable===false?"not comparable: "+(r.blockers||[]).join("; "):String((r.divergences||[]).length))}catch{console.log("unreadable")}})')"
  routine_set DIVERGENCES "$n"
  # A record, never a gate: the daily's verdict is the product's, and this lane's
  # differences are read by hand while it runs in parallel.
  case "$n" in
    "" | unreadable | not\ comparable*) routine_end failed "the comparison with the daily gave no verdict ($n): $out" ;;
  esac
  routine_end green "ran against the cluster (run-e2e.sh exit $code) and compared with the daily: $n difference(s), $out"
}

routine_cleanup() {
  [ "${OS_TURN:-0}" = 1 ] || return 0
  echo "cluster down (budget ${OS_DOWN_BUDGET}s)"
  local t0=$SECONDS
  if openshift_hook_run "$OS_DOWN_BUDGET" cluster-down 8>&-; then
    routine_set CLUSTER_DOWN_S "$((SECONDS - t0))"
  else
    local rc=$?
    # A cluster left on is this machine failing its part, whatever the run found: the
    # status says so, and the reason keeps what the run had concluded. routine_finish
    # writes the result after this hook, so the change is what gets recorded.
    RT_REASON="the cluster could not be brought down (hook exit $rc), and the safety stop is all that stands between it and the daily's window. The run had ended $RT_STATUS: $RT_REASON"
    RT_STATUS=failed
    return 1
  fi
}

# The newest run-metadata.json of today's daily with a version recorded: a re-run that
# aborted early must not erase a good earlier one (as in run-migration.sh).
openshift_daily_metadata() {
  local runs="${OPENSHIFT_DAILY_RUNS:-$REPO/runs}" today d found=""
  today="$(date -u +%Y%m%d)"
  for d in "$runs/$today"T*/; do
    [ -f "$d/run-metadata.json" ] || continue
    [ -n "$(openshift_json langflow_version < "$d/run-metadata.json")" ] && found="${d%/}/run-metadata.json"
  done
  printf '%s\n' "$found"
}

openshift_json() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s)[process.argv[1]];console.log(v==null?"":String(v))}catch{console.log("")}})' "$1"
}

case "${1:-}" in
  "") main ;;
  safety-stop) openshift_safety_stop; exit $? ;;
  *) echo "usage: $0 [safety-stop]" >&2; exit 2 ;;
esac
