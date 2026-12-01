#!/usr/bin/env bash
# The VM lane's daily wrapper: what e2e-daily.service runs, through
# ops/systemd/e2e-daily.service.d/10-target-dist.conf.
#
# ## What it does
#
# Pulls the suite, resolves the Langflow version this lane should serve the same way
# the run does (from the published image), installs that exact published distribution
# into a venv on THIS machine, and runs scripts/run-e2e.sh against it with the lane's
# switches set. Then it copies the ledger off the machine and prunes old logs.
#
# ## Why it is versioned, and what is NOT in it
#
# It lived in /root until #1994, edited four times in three days with a dated .bak as
# the only record. The switches below are the lane's choices -- ports, shards, which
# publications are on -- and those are what a reviewer should see.
#
# What stays on the machine is what cannot be public, because this repository is:
#
#   /root/.e2e-secrets   provider keys, tokens, the Slack webhook. Mode 600.
#   /root/.e2e-lane      topology, no secrets. The wrapper refuses without it:
#
#       ISSUE_HOST=<host the umbrella issue opens on>
#       ISSUE_REPO=<owner/name on that host>
#       ISSUE_CC="<@handle ...>"     # the empty string opens an issue that pings nobody
#       BACKUP_DEST=<ssh-alias>:<dir>   # where the ledger is copied, or local:<dir>
#
#   and, only when the destination answers through a proxy (#2422), two optional keys:
#
#       DESTINATION_PROXY=https://<proxy>:<port>   # node's route to the destination
#       NODE_EXTRA_CA_CERTS=<CA bundle path>       # trusts the CA that signs the proxy
#
# ISSUE_CC is required to be SET, not non-empty: create-failure-issue.mjs tests for
# `undefined`, so ISSUE_CC="" is a real choice (no /cc line), while an absent key would
# fall back to CC_DEFAULT -- the github.com handles, which on the issue host either do
# not exist or are somebody else.
#
# ## Why the whole body is one function
#
# The first thing it does is `git pull` on the clone it lives in, which can rewrite this
# very file while bash is reading it. bash reads a script incrementally, so the lines
# after the pull could come from the NEW file at the old offset. A function is parsed
# whole before it runs, so the pass that pulls never reads this file again.
#
# ## Why it re-executes itself after the pull
#
# Without it, a wrapper fix merged yesterday runs tomorrow, and today's run records a
# suite SHA whose wrapper is the previous commit's -- two versions in one verdict. The
# second pass inherits the log (file descriptors survive exec) and skips the pull.
#
# Usage:
#   /root/e2e-qa/ops/vm/run-daily.sh              # what the unit runs
#   DRY_RUN=1 /root/e2e-qa/ops/vm/run-daily.sh    # installs the target, then preflight
#                                                 # and shard partition only, no tests
#
# Rollback: point the drop-in back at /root/run-daily-dist.sh, which is left untouched
# on the machine, and `systemctl daemon-reload`.
main() {
  set -uo pipefail
  export HOME="${HOME:-/root}"
  # uv lives in ~/.local/bin and a systemd unit does not load it. With the target on
  # THIS machine since 2026-09-21, the installer needs it here -- the same trap as
  # #1715, one step closer to home.
  export PATH="$HOME/.local/bin:$PATH"

  # Overridable ONLY so the refusals below can be exercised without the machine; the
  # unit sets none of them.
  local REPO="${E2E_DAILY_REPO:-/root/e2e-qa}"
  local LOG_DIR="${E2E_DAILY_LOG_DIR:-/var/log/e2e-daily}"
  local SECRETS="${E2E_DAILY_SECRETS:-/root/.e2e-secrets}"
  local LANE="${E2E_DAILY_LANE:-/root/.e2e-lane}"
  local LOG_KEEP_DAYS=30
  local VENV="${E2E_DAILY_VENV:-/root/venv-target}"
  local NIGHTLY_TAGS_URL="https://hub.docker.com/v2/repositories/langflowai/langflow-nightly/tags?page_size=100&ordering=last_updated"
  local UPSTREAM_REPO_URL="https://github.com/langflow-ai/langflow"

  if [ "${E2E_DAILY_REEXECED:-0}" != "1" ]; then
    mkdir -p "$LOG_DIR"
    local STAMP LOG
    STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
    LOG="$LOG_DIR/$STAMP.log"
    exec >>"$LOG" 2>&1
    ln -sfn "$LOG" "$LOG_DIR/latest.log"
    echo "=== daily start $STAMP — target: published distribution ==="

    cd "$REPO" || { echo "FATAL: $REPO is missing"; exit 1; }
    # Every step from here to the tests needs public names: the pull, the published
    # image listing, the upstream refs, the install from PyPI. On 2026-11-16 and -17
    # they did not resolve from about 08:00 to 09:00 UTC and both runs died in a minute
    # with no verdict. So the run waits for them first, at most about an hour, and says
    # so; on a normal day this is one silent lookup per host. Giving up is not fatal:
    # the steps below then fail with their own messages, as they did before. Sourced
    # from the clone, so a clone that predates the file runs as before.
    if [ -r "$REPO/ops/vm/lib/wait-for-dns.sh" ]; then
      # shellcheck source=lib/wait-for-dns.sh
      . "$REPO/ops/vm/lib/wait-for-dns.sh"
      wait_for_dns github.com hub.docker.com pypi.org || true
    fi
    # Handed to the second pass, which runs main's code and so knows what to compare.
    export E2E_DAILY_PRE_PULL="$(git rev-parse -q --verify HEAD 2>/dev/null || true)"
    git pull --ff-only || echo "WARNING: pull failed — running the suite as it stands"
    echo "suite at: $(git log --oneline -1)"

    local SELF="$REPO/ops/vm/run-daily.sh"
    [ -f "$SELF" ] || { echo "FATAL: $SELF is gone after the pull — the unit points at a wrapper main no longer has"; exit 1; }
    export E2E_DAILY_REEXECED=1
    exec bash "$SELF" "$@"
  fi

  # --- second pass: the wrapper as main holds it after the pull ---------------------
  cd "$REPO" || { echo "FATAL: $REPO is missing"; exit 1; }
  echo "wrapper at: $(git log --oneline -1 -- ops/vm/run-daily.sh)"

  # The on-demand worker is the one long-running process this clone feeds: the
  # executor, the build and the pre-check start fresh on every run, but the worker keeps
  # the code it started with until it restarts, and nothing restarted it (2026-10-09:
  # the suite-ref field reached the clone and the worker ignored it until a restart by
  # hand). So the pull that changes its code restarts it. try-restart: a worker that is
  # not running stays stopped. It holds nothing in the daily's window, and a restart
  # reads its claim back from disk, so this never costs a run. Never fatal.
  # E2E_DAILY_PRE_PULL is empty when the first pass predates this check, or the clone
  # had no commit: then nothing is compared, as before.
  local pre_pull="${E2E_DAILY_PRE_PULL:-}"
  if [ -n "$pre_pull" ] && [ "$pre_pull" != "$(git rev-parse -q --verify HEAD 2>/dev/null)" ]; then
    local worker_diff=0
    # The worker and every repo module it imports, statically (a test walks the imports
    # and holds this list to them).
    git diff --quiet "$pre_pull" HEAD -- ops/vm/on-demand-worker.mjs scripts/lib/on-demand-summary.mjs \
      scripts/lib/unexpected-pass.mjs 2>/dev/null || worker_diff=$?
    case "$worker_diff" in
      0) ;;
      1)
        echo "the on-demand worker's code changed in this pull: restarting it"
        systemctl try-restart e2e-on-demand-worker.service \
          || echo "WARNING: could not restart e2e-on-demand-worker.service — it runs the code from before the pull until restarted"
        ;;
      *) echo "WARNING: could not compare the on-demand worker's code with ${pre_pull:0:12} (git diff exited $worker_diff) — not restarted" ;;
    esac
  fi

  # This lane has priority over the image shadow (#2093). There is no lock between them,
  # so a daily re-run by hand while the shadow is still going stops it first, instead of
  # running two suites on one machine with the verdict that matters absorbing the
  # contention. Only when it is running: every scheduled day it is not, and this is a
  # no-op. Never fatal.
  #
  # Read as ActiveState, not `is-active`: the shadow is Type=oneshot, so while its
  # wrapper runs systemd reports it `activating`, which `is-active` does not count --
  # the first version of this check could never fire (#2094 review).
  local shadow_state
  shadow_state="$(systemctl show -p ActiveState --value e2e-shadow.service 2>/dev/null || true)"
  case "$shadow_state" in
    activating | active | reloading | deactivating)
      echo "stopping the image shadow ($shadow_state) before this run"
      systemctl stop e2e-shadow.service || echo "WARNING: could not stop e2e-shadow.service"
      # A stopped shadow did not answer its week: forget it, so this run's own request
      # asks again instead of reading the week as covered (review of #2185).
      rm -f "${E2E_SHADOW_STATE:-/root/e2e-shadow}/requested-week"
      ;;
  esac
  # The same priority over the on-demand run. That one refuses to START in the daily's
  # window, but a run started just before it, or a slow build, can still be going at
  # 08:00. Its wrapper cleans up on SIGTERM, on ports no other lane uses. `systemctl
  # stop` waits for that cleanup, so on such a day the daily starts late by its length:
  # seconds as measured, at most the unit's TimeoutStopSec (5 min).
  local ondemand_state
  ondemand_state="$(systemctl show -p ActiveState --value e2e-on-demand.service 2>/dev/null || true)"
  case "$ondemand_state" in
    activating | active | reloading | deactivating)
      echo "stopping the on-demand run ($ondemand_state) before this run"
      systemctl stop e2e-on-demand.service || echo "WARNING: could not stop e2e-on-demand.service"
      ;;
  esac
  # And over every scheduled routine (ops/vm/lib/routine.sh), found by the unit name's
  # pattern so a new routine needs no line here. Only one that HOLDS its turn is working
  # and is stopped (it records itself as failed with the reason). One still waiting for
  # its turn is `activating` too, but it is doing nothing, and this run being active is
  # what keeps it waiting: stopping it turned a routine whose timer fell in the daily's
  # window into a failed day (review of #2190). The heavy-lane lock tells them apart --
  # the on-demand run, its other holder, was stopped just above. A lock that cannot be
  # probed, or a holder that cannot be read, falls back to stopping them all: this run's
  # priority wins over a waiter's day. The watchdog template (e2e-routine-watchdog@<name>)
  # matches the pattern and is not a routine.
  local routine_unit routine_name heavy_lock="${E2E_HEAVY_LOCK:-/run/lock/e2e-heavy.lock}" lock_held=1 lock_holder=""
  if command -v flock > /dev/null 2>&1 && flock -n "$heavy_lock" true 2> /dev/null; then lock_held=0; fi
  lock_holder="$(sed -n '1s/ (pid .*//p' "$heavy_lock.holder" 2> /dev/null || true)"
  local routine_units
  routine_units="$(systemctl list-units --plain --no-legend --state=activating,active,reloading,deactivating 'e2e-routine-*.service' 2>/dev/null || true)"
  # A holder no listed unit is named for -- a routine whose routine_start name is not its
  # unit's, or a stale line -- says nothing about who holds the lock: unknown, so all.
  if [ -n "$lock_holder" ] && ! printf '%s\n' "$routine_units" | grep -q "^e2e-routine-$lock_holder\.service "; then
    lock_holder=""
  fi
  while read -r routine_unit _; do
    case "$routine_unit" in '' | *@*) continue ;; esac
    routine_name="${routine_unit#e2e-routine-}"; routine_name="${routine_name%.service}"
    if [ "$lock_held" = 0 ] || { [ -n "$lock_holder" ] && [ "$lock_holder" != "$routine_name" ]; }; then
      echo "leaving the routine $routine_unit: it is waiting for its turn, and this run keeps it waiting"
      continue
    fi
    echo "stopping the routine $routine_unit before this run"
    systemctl stop "$routine_unit" || echo "WARNING: could not stop $routine_unit"
  done <<< "$routine_units"

  if [ -r "$SECRETS" ]; then
    # shellcheck disable=SC1090
    . "$SECRETS"
  else
    echo "FATAL: $SECRETS is missing or unreadable"; exit 1
  fi

  # Before anything is installed or run: a lane that cannot say where its verdict goes
  # must not spend sixteen minutes and real model calls producing one.
  if [ -r "$LANE" ]; then
    # shellcheck disable=SC1090
    . "$LANE"
  else
    echo "FATAL: $LANE is missing or unreadable — it holds the topology this repository does not (see the header)"; exit 1
  fi
  local key missing=""
  for key in ISSUE_HOST ISSUE_REPO BACKUP_DEST; do
    [ -n "${!key:-}" ] || missing="$missing $key"
  done
  [ -n "${ISSUE_CC+set}" ] || missing="$missing ISSUE_CC"
  if [ -n "$missing" ]; then
    echo "FATAL: $LANE does not set:$missing"
    echo "       Refusing rather than falling back to a default that names the wrong host or the wrong people."
    exit 1
  fi

  # --- which Langflow today, by the same resolution the run itself uses ---------------
  # Global, not local: the EXIT trap fires after main has returned, when a local is out
  # of scope and `set -u` turns the cleanup into an error that leaves the directory.
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  curl -sfS --max-time 20 "$NIGHTLY_TAGS_URL" -o "$TMP/tags.json" \
    || echo "WARNING: the published image listing is unreadable; the refs will answer, and they can run ahead of what shipped"
  : > "$TMP/refs.txt"
  git ls-remote --heads --tags "$UPSTREAM_REPO_URL" > "$TMP/refs.txt" \
    || echo "WARNING: the upstream ref listing is unreachable"
  local DECISION WANT
  # stderr apart from stdout: the resolver writes its warnings there, one `::warning::`
  # line each, and every fallback path emits one -- mixed into the JSON they would make
  # the parse fail, and the day the fallback exists for would refuse to run.
  DECISION="$(node scripts/resolve-target-version.mjs --refs-file "$TMP/refs.txt" --image-tags-file "$TMP/tags.json" 2>"$TMP/resolver.err" || true)"
  cat "$TMP/resolver.err"
  WANT="$(node -p "try{JSON.parse(process.argv[1]).version||''}catch{''}" "$DECISION" 2>/dev/null)"
  if [ -z "$WANT" ]; then
    echo "FATAL: could not resolve the version this lane should serve. Refusing to run:"
    echo "       yesterday's distribution is still installed, and a run against it would"
    echo "       describe the product's changelog instead of the environment."
    echo "       resolver said: $DECISION"
    exit 1
  fi
  echo "target should be: $WANT"

  # --- put it on the target, or refuse ------------------------------------------------
  # The target is THIS machine since 2026-09-21 (the consolidation): measured twice on
  # 2026-09-20 before the switch, 732 tests, 1 hard failure, 2 flaky, 15.7 min, against
  # 16.7 min for 682 on the split lane. The tunnel that went is latency removed, and it
  # beat the CPU contention.
  #
  # The installer is the repository's (#1833), not the /root copy this replaced. That
  # one checked only `langflow`, an eight-file meta-package, and built the frontend path
  # from a hardcoded interpreter version; this one verifies `langflow-base` too and
  # locates the package with find_spec. Its stdout is key=value only, so the frontend
  # directory is read from it rather than guessed.
  local PREP rc FRONTEND_DIR
  PREP="$(TARGET_VERSION="$WANT" LANGFLOW_DIST_VENV="$VENV" ./scripts/prepare-target-dist.sh)"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "FATAL: could not put the published distribution on $WANT (rc=$rc)."
    echo "       Refusing rather than serving whatever was there before."
    exit 1
  fi
  printf '%s\n' "$PREP"
  FRONTEND_DIR="$(printf '%s\n' "$PREP" | sed -n 's/^frontend_dir=//p')"
  [ -n "$FRONTEND_DIR" ] || { echo "FATAL: the installer succeeded and reported no frontend_dir"; exit 1; }

  export TARGET_SSH=local
  export BASE_PORT=7870   # what the rehearsal measured; 7860-7863 were the tunnel's
  export SHARDS=4         # peak load 16.8 on 16 vCPU, 12 Langflow processes — measured
  # The scheduled lanes beside the shards (#2142): the tests carrying @stable AND
  # @destructive run on shard 1's backend after its round; those carrying @stable AND
  # @serving run after the shards, once per serving-identity variant, on port 7878 (the
  # default LANE_PORT, BASE_PORT+8, clear of this lane's 7870-7873 and the shadow's
  # 7880-7883); those carrying @stable AND @background-worker run after them on the same
  # port, without and with a `langflow worker` (#2574). A lane with nothing promoted
  # starts nothing. Only this lane: run-e2e.sh keeps them off for the shadow and
  # on-demand runs.
  #
  # Rollback: drop this line (or a lane's name from it).
  export E2E_LANES="destructive serving background"
  # Adopted 2026-10-02 (#2159). The matrix balances on this lane's own timings, from the
  # ledger, not on reports/spec-durations.json: the Actions daily was its only writer and
  # it was switched off that day, so the tracked table is frozen and every spec added
  # after it would be weighted at the p75 fallback. The switch was held back only while
  # both dailies ran, so that a failure's shard neighbours matched the Actions lane's.
  #
  # Only this lane: run-e2e.sh keeps the default at 0 for the shadow and on-demand runs.
  # A ledger with no table yet falls back to the tracked one and says so in the log.
  #
  # Rollback: drop this line.
  export USE_LEDGER_DURATIONS=1
  export NOTIFY_SLACK="${NOTIFY_SLACK:-1}"   # overridable so the wrapper can be rehearsed without paging the channel
  # Adopted 2026-09-22 (#1981, PR #1982). Announce the CLEAN days too, which this lane
  # asks for and the Actions lane does not: there the run list answers "did it run
  # today?", and here the only positive evidence is systemd and /var/log/e2e-daily,
  # behind the VPN.
  #
  # It does NOT widen what counts as green. The notifier refuses to announce a clean day
  # when the runner failed the run for a reason outside the per-test report (a missing
  # shard blob, the listing gate, the version gate) or when nothing passed at all --
  # both refusals say why in this log.
  #
  # Rollback: drop this line. The default is 0, so the lane goes back to speaking only
  # on a bad day.
  export NOTIFY_SLACK_ALWAYS=1

  # --- the cut, 2026-09-20: from here this lane's verdict carries consequence ---------
  # The umbrella issue is opened by THIS machine's run, on the destination -- where it
  # will stay, so it never has to be migrated. The Actions lane stays on without
  # consequence for two weeks as the fallback, and switching its schedule off is the
  # LAST step, not the first. Where the issue opens and whom it pings come from $LANE.
  #
  # The issue token lives in $SECRETS and has an expiry; the preflight reads it and
  # refuses the run when the host rejects the credential (#1950).
  #
  # And from here this lane removes @stable from the specs that hard-failed (#1945). The
  # write path is run-e2e.sh's auto_remove_commit (PR 1946): it commits the removal,
  # replays it onto the source's main, and pushes it there with SOURCE_PUSH_TOKEN from
  # $SECRETS -- the source, not the destination, because the mirror would erase a commit
  # made on the destination. Only hard failures (failed on every attempt), at most
  # MAX_AUTO_REMOVE of them, with the infra-signature and corroborated-attempt
  # exemptions; restoring a tag stays manual, by PR, once the test or Langflow is fixed.
  #
  # Both gates were passed on 2026-09-23 before this line: the token was approved (the
  # push dry-run that answered 403 on 2026-09-21 landed), and a provoked hard failure ran
  # the whole path against a throwaway branch -- one line removed on the failed test only,
  # replayed onto a main that had moved, pushed, and the branch deleted on both sides.
  #
  # Rollback: drop this line. run-e2e.sh compares AUTO_REMOVE strictly against "1", so
  # the lane goes back to removing nothing, and the removal is done by hand again from
  # this run's results.json. To turn it off for a while without a code change, set
  # AUTO_REMOVE=0 in a drop-in on the unit instead.
  #
  # Overridable, like NOTIFY_SLACK, for the stretch when the umbrella cannot be opened
  # (#2330): a removal nobody is told about is worse than one made by hand. A drop-in on
  # the unit sets it to 0; with no drop-in the lane removes as before. An empty value
  # counts as unset, so the drop-in must say 0.
  export AUTO_REMOVE="${AUTO_REMOVE:-1}"
  # And from 2026-10-05 this lane is also the writer of the tracked history (#2164): the
  # row it adds to its ledger goes to reports/daily-history.jsonl and token-history.jsonl
  # on the source's main, as the Actions daily's did until it was switched off on
  # 2026-10-02 (#2159). Built on the source's main with plumbing, so this clone is never
  # touched, and it cannot change the verdict. Same token as the removal.
  #
  # Rollback: drop this line. The rows keep landing in the ledger either way.
  export HISTORY_TO_SOURCE=1
  # Overridable for the same stretch (#2330): with the destination out of reach, the
  # preflight refuses the whole run when the host rejects the issue credential, and a run
  # with no umbrella still reports on Slack and the platform (NOTIFY_SLACK_ALWAYS above,
  # POST_QA_PLATFORM below). Same drop-in, same default.
  export CREATE_ISSUE="${CREATE_ISSUE:-1}"
  export ISSUE_HOST ISSUE_REPO ISSUE_CC
  # The route to the destination when it sits behind a proxy (#2422): optional lane keys,
  # see scripts/lib/destination-token.sh. Exporting an unset name puts nothing in the
  # environment.
  export DESTINATION_PROXY NODE_EXTRA_CA_CERTS
  # Said in every day's log while either is off: a drop-in left behind once the
  # destination is back would otherwise keep red days without an umbrella or a removal,
  # and only `systemctl cat` would show why.
  if [ "$CREATE_ISSUE" != "1" ] || [ "$AUTO_REMOVE" != "1" ]; then
    echo "WARNING: switches overridden by the unit's environment: CREATE_ISSUE=$CREATE_ISSUE AUTO_REMOVE=$AUTO_REMOVE -- no umbrella and no @stable removal while this lasts (#2330)"
  fi

  # The platform half of the verdict (#2013). Until this line the lane produced a run a
  # day that `app.oriontech.me/e2e-tests/spec-files` could not see: the switch defaults
  # to 0, so since the 2026-09-20 cut the Actions lane was the platform's only source
  # while this machine was the one actually running the suite.
  #
  # Two things had to be true before the switch was worth turning, and neither was:
  #
  #   1. The credentials on this machine were wrong in both halves. The platform moved
  #      off Kong to a Fastify service at api.oriontech.me, and $SECRETS still named the
  #      retired Kong (404 Application not found) with an EMPTY token beside it. Both
  #      fixed on the machine on 2026-09-23; the endpoint now carries the full path,
  #      because run-e2e.sh POSTs to $QA_PLATFORM_ENDPOINT verbatim.
  #   2. A payload from this lane was REJECTED: `langflow_image` is required and this
  #      lane has no image, so it arrived null and came back 400 -- silently, the POST
  #      being fail-soft. run-e2e.sh now derives `pypi:langflow==<version>` (#2013).
  #
  # Verified before this line, not after: the 2026-09-23 run's own payload was posted by
  # hand with the field set and returned 201 {"status":"created"}, so the endpoint, the
  # token and the payload shape are known good rather than assumed.
  export POST_QA_PLATFORM=1
  # Where the report is READ from, and it is not where it is written. Public storage
  # serves .html as text/plain -- the browser downloads the report instead of rendering
  # it -- so the platform routes reports through serve-report, which restores the type.
  # REPORT_URL is built as $RUN_URL_BASE/$RUN_ID/playwright-report/index.html, which is
  # exactly the key upload-evidence.mjs writes, so the two need no second agreement.
  #
  # Left unset, this falls back to file://$RUNS_ROOT and the platform records a path
  # that resolves on this machine alone. Measured: it did, on 2026-09-23.
  export RUN_URL_BASE="https://api.oriontech.me/fn/serve-report/vm"
  # Where it is WRITTEN. A separate variable rather than a derivation, because the two
  # are different services on the same host and only one of them takes a bearer upload.
  export EVIDENCE_UPLOAD_BASE="https://api.oriontech.me/storage/v1/object/playwright-evidence"
  export EVIDENCE_PREFIX=vm
  # The upload's credential is NOT the one the run POST uses, and that cost a defect
  # (#2019): the storage route compares the bearer against the platform's service role
  # key and 401s on anything else, deliberately. It lives in $SECRETS with the rest, so
  # this only has to re-export it.
  export SUPABASE_SERVICE_ROLE_KEY
  #
  # Rollback: drop the four lines. POST_QA_PLATFORM defaults to 0 and the upload is
  # gated on it, so the lane goes back to publishing nothing and the Actions lane
  # remains the platform's source.
  export PREPARE_TARGET=0                # the clone does not serve; this also turns the build stamp off
  export LANGFLOW_SRC_RUN_CMD="$VENV/bin/langflow run"
  export LANGFLOW_SRC_FRONTEND_DIR="$FRONTEND_DIR"
  # The venv itself, so the run records what it holds against the lock of the version
  # it installed (#2063). Rollback: drop the line; without it the section is not built.
  export TARGET_VENV="$VENV"
  # REQUIRE_TARGET_VERSION is left at its default of 1 ON PURPOSE: the installer above
  # pins the distribution to the version the resolver derived from the published image,
  # so the gate has something true to check instead of being switched off.
  #
  # LANGFLOW_DEACTIVATE_TRACING is deliberately NOT set. The source clone wedged under
  # the traces family with tracing on (#1720), which is why the split-lane wrapper
  # forced it off and lost sixteen tests a day; the published distribution serves that
  # family with tracing on (measured 2026-09-10: 654 tests, zero WORKER TIMEOUT).

  # The commit this run tests, read BEFORE it: on a red day the @stable removal moves
  # HEAD, and the shadow below must run the suite this run ran, not the one after it.
  local SUITE_SHA
  SUITE_SHA="$(git rev-parse HEAD)"

  ./scripts/run-e2e.sh
  local code=$?
  echo "=== daily end, exit=$code ==="

  # The ledger is this lane's authoritative history and lives OUTSIDE the clone, so
  # nothing versioned carries it off the machine. Until the two eras are merged into the
  # repository this is the only second copy of it. It runs on a red day too: a red day
  # is exactly when those rows matter.
  #
  # It cannot fail the run. The exit code is ignored on purpose, the verdict is one line
  # on stdout (so it lands in the daily log) and in $LOG_DIR/ledger-backup.log, and
  # "absent" is said out loud instead of passed over -- a backup that silently stopped
  # happening is the failure this exists to prevent.
  local LEDGER_STATE="${XDG_STATE_HOME:-$HOME/.local/state}/langflow-e2e"
  if [ -x ./scripts/backup-ledger.sh ]; then
    LEDGER_DIR="$LEDGER_STATE" \
    BACKUP_DEST="$BACKUP_DEST" \
    BACKUP_KEEP=14 \
    BACKUP_LOG="$LOG_DIR/ledger-backup.log" \
      ./scripts/backup-ledger.sh || true
  else
    echo "WARNING: scripts/backup-ledger.sh is absent -- the ledger was NOT copied off this machine"
  fi
  # The image shadow (#2093): the same suite against the published image of $WANT, as
  # its own unit, after this one. Asked for on a red day too -- a red day is when the
  # image-or-pip question is worth the most. It cannot fail or delay this run:
  # the status is ignored, and --no-block returns before the shadow starts.
  #
  # Rollback: IMAGE_SHADOW=0 on this line, or remove e2e-shadow.service; the request
  # script says "not installed" and asks for nothing.
  #
  # The cadence (#2184), decided on 2026-10-05: the pip venv stays this lane's target,
  # and the shadow keeps measuring the image -- every run through Friday 2026-10-09,
  # for clean shadows after #2161 and #2163, then once a week from Monday (a missed
  # Monday is caught up on the next run). Defaults, not literals: the lane file
  # (/root/.e2e-lane) may move either knob without a commit, and an EMPTY value turns
  # that knob off (review of #2185).
  # --- shadow request: begin ---
  if [ "${IMAGE_SHADOW:-1}" = "1" ] && [ "${DRY_RUN:-0}" != "1" ]; then
    SHADOW_DAILY_UNTIL="${SHADOW_DAILY_UNTIL-2026-10-09}" SHADOW_WEEKDAY="${SHADOW_WEEKDAY-1}" \
    SHADOW_VERSION="$WANT" SHADOW_SUITE_SHA="$SUITE_SHA" ./ops/vm/request-shadow.sh || true
  fi
  # --- shadow request: end ---
  find "$LOG_DIR" -maxdepth 1 -name '*.log' -type f -mtime +"$LOG_KEEP_DAYS" -delete
  # The run's status, not the pruning's: without it a red day ends Result=success.
  return "$code"
}
main "$@"
exit $?
