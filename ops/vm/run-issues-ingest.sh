#!/usr/bin/env bash
# The issues-ingest routine (#2614): what e2e-routine-issues-ingest.service runs.
#
# ## Why
#
# The QA platform measures issue SLA across both repositories, and holds no credential
# for the destination: nothing that reaches the destination may live on the platform's
# host (migration plan, revision 17.4). So this machine, which already holds one, reads
# the destination's issues and sends them to the platform's ingestion endpoint
# (quality-platform PR 351). Until this runs, the platform's SLA screen sees no
# destination issue at all, and says nothing about it. The work is
# scripts/issues-ingest.mjs; this wrapper is the routine around it.
#
# ## What it does
#
#   1. Waits for the daily lane's priority (a light routine: no Langflow, no browser, no
#      heavy-lane lock).
#   2. Reads the destination's credential the way every destination caller here does: the
#      GitHub App's minted token when the App is configured, else the static token in the
#      secrets file (the weekly one, ops/runbooks/destination-unreachable.md, step 1b). A
#      configured App that cannot mint is a failed day, not a fall-back.
#   3. Hands node only the names it needs (`env -i`): the destination's host, repository
#      and token, the platform's endpoint and token, the proxy and its CA. The secrets
#      file is read in a subshell and never sourced into this shell.
#   4. Keeps a cursor in its state directory: the first run sends every issue, later runs
#      only those updated since. The cursor moves only on a green day, so a failed or red
#      run is retried whole by the next one; the platform's upsert makes that harmless.
#
# ## Verdicts and visibility
#
#   green    every request accepted, or nothing changed since the cursor
#   red      the platform refused a request as invalid: what this routine sends does not
#            meet the endpoint's contract, a repository problem. Opens or comments the
#            routine's issue on the destination and posts to Slack.
#   failed   the destination or the platform could not be asked, or refused a
#            credential. Said by the watchdog, after the day's last run.
#   skipped  the daily lane held the machine past the budget
#
# The platform's endpoint is QA_ISSUES_INGEST_ENDPOINT in the secrets file when set, and
# otherwise /fn/e2e-issues-ingest on the host of QA_PLATFORM_ENDPOINT, which the daily
# already posts its runs to. Its token is QA_E2E_AUTOMATION_TOKEN, the daily's too.
#
# ## Trying it without publishing
#
#   INGEST_DRY_RUN=1   reads the destination and builds the requests, sends nothing,
#                      keeps the cursor where it was, and reports nowhere
#   INGEST_FULL=1      ignores the cursor for this run: every issue is sent again
set -uo pipefail

REPO="${E2E_ROUTINE_REPO:-/root/e2e-qa}"
# shellcheck source=lib/routine.sh
. "$REPO/ops/vm/lib/routine.sh"

main() {
  routine_start issues-ingest
  # Visibility: red means this routine sends what the platform's contract refuses, which
  # someone must fix, so it gets the routine's issue and Slack. A failed day (the network,
  # a credential) is the watchdog's to say.
  ROUTINE_ISSUE=1
  ROUTINE_SLACK=red

  local dry="${INGEST_DRY_RUN:-0}" full="${INGEST_FULL:-0}"
  case "$dry" in 0 | 1) ;; *) routine_end failed "INGEST_DRY_RUN must be 0 or 1, got '$dry'" ;; esac
  case "$full" in 0 | 1) ;; *) routine_end failed "INGEST_FULL must be 0 or 1, got '$full'" ;; esac
  if [ "$dry" = "1" ]; then
    ROUTINE_ISSUE=0
    ROUTINE_SLACK=never
  fi
  # One run at a time: two would race on the cursor.
  command -v flock > /dev/null 2>&1 || routine_end failed "flock is not on this machine, and without it two runs could race on the cursor"
  exec 9>> "$RT_STATE/run.lock" || routine_end failed "cannot open $RT_STATE/run.lock"
  flock -n 9 || routine_end skipped "another run of this routine is going, in $RT_STATE"

  # The day's alarms, carried into every later run's result: the watchdog reads only the
  # day's last run, and a green run with an ALARM moves the cursor, so its issues are not
  # sent again and nothing else would say it. A dry run neither reads nor adds to them.
  local alarm_file="" day f
  if [ "$dry" = "0" ]; then
    day="$(date -u +%Y%m%d)"
    alarm_file="$RT_STATE/alarms-$day"
    for f in "$RT_STATE"/alarms-*; do
      [ -e "$f" ] && [ "$f" != "$alarm_file" ] && rm -f "$f"
    done
    ingest_alarm_set "$alarm_file"
  fi

  routine_wait_daily "${INGEST_WAIT_BUDGET_S:-900}"
  command -v node > /dev/null 2>&1 || routine_end failed "node is not on PATH"

  # The destination's side, read in a subshell: the lane file's topology, and the token,
  # minted from the App when one is configured. One value per line; a token never holds
  # a newline.
  local dest rc=0
  dest="$(ingest_destination)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    routine_end failed "$(printf '%s\n' "$dest" | tail -n 1)"
  fi
  local host repo proxy cas token
  { read -r host; read -r repo; read -r proxy; read -r cas; read -r token; } <<< "$dest"
  dest=""
  [ -n "$host" ] && [ -n "$repo" ] || routine_end failed "ISSUE_HOST and ISSUE_REPO are not in the lane file"
  [ -n "$token" ] || routine_end failed "no destination credential: no GitHub App and no GITHUB_TOKEN or GH_TOKEN in the secrets file"

  # The platform's side, from the secrets file without sourcing it.
  local endpoint auth
  endpoint="$(ingest_secret QA_ISSUES_INGEST_ENDPOINT)"
  if [ -z "$endpoint" ]; then
    endpoint="$(ingest_secret QA_PLATFORM_ENDPOINT)"
    # Scheme and host of the daily's endpoint, then this endpoint's path.
    [[ "$endpoint" =~ ^(https://[^/]+) ]] && endpoint="${BASH_REMATCH[1]}/fn/e2e-issues-ingest" || endpoint=""
  fi
  auth="$(ingest_secret QA_E2E_AUTOMATION_TOKEN)"
  if [ "$dry" = "0" ]; then
    [ -n "$endpoint" ] || routine_end failed "no platform endpoint: neither QA_ISSUES_INGEST_ENDPOINT nor an https QA_PLATFORM_ENDPOINT is in the secrets file"
    [ -n "$auth" ] || routine_end failed "no QA_E2E_AUTOMATION_TOKEN in the secrets file"
  fi

  local cursor_file="$RT_STATE/cursor" since=""
  [ "$full" = "1" ] || since="$(cat "$cursor_file" 2> /dev/null || true)"
  routine_set REPO "$repo"

  local vars=(PATH="$PATH" HOME="$HOME" ISSUES_INGEST_HOST="$host" ISSUES_INGEST_REPO="$repo" ISSUES_INGEST_TOKEN="$token")
  [ -z "$endpoint" ] || vars+=(ISSUES_INGEST_ENDPOINT="$endpoint")
  [ -z "$auth" ] || vars+=(ISSUES_INGEST_AUTH="$auth")
  [ -z "$since" ] || vars+=(ISSUES_INGEST_SINCE="$since")
  [ -z "$proxy" ] || vars+=(DESTINATION_PROXY="$proxy")
  [ -z "$cas" ] || vars+=(NODE_EXTRA_CA_CERTS="$cas")
  [ -z "${ISSUES_INGEST_API_URL:-}" ] || vars+=(ISSUES_INGEST_API_URL="$ISSUES_INGEST_API_URL")
  local args=()
  [ "$dry" = "0" ] || args+=(--dry-run)
  local out
  rc=0
  out="$(env -i "${vars[@]}" node "$REPO/scripts/issues-ingest.mjs" ${args[@]+"${args[@]}"} 2>&1)" || rc=$?
  token=""; auth=""; vars=()
  echo "$out"

  local status reason new_cursor alarm key
  status="$(ingest_field STATUS "$out")"
  reason="$(ingest_field REASON "$out")"
  for key in MODE READ SENT REQUESTS TRIMMED; do
    routine_set "$key" "$(ingest_field "$key" "$out")"
  done
  case "$status" in
    green | red | failed) ;;
    *) routine_end failed "the ingest gave no verdict (exit $rc): $(printf '%s' "$out" | tail -n 3 | tr '\n' ' ' | cut -c1-300)" ;;
  esac
  alarm="$(ingest_field ALARM "$out")"
  if [ -n "$alarm" ]; then
    if [ -n "$alarm_file" ]; then
      printf '%s %s\n' "$(date -u +%H:%MZ)" "$alarm" >> "$alarm_file" || true
      ingest_alarm_set "$alarm_file"
    else
      routine_set ALARM "$alarm"
    fi
  fi
  new_cursor="$(ingest_field CURSOR "$out")"
  if [ "$status" = "green" ] && [ "$dry" = "0" ]; then
    if [ -n "$new_cursor" ]; then
      printf '%s\n' "$new_cursor" > "$cursor_file.tmp" && mv -f "$cursor_file.tmp" "$cursor_file" \
        || routine_end failed "every issue was sent, but the cursor could not be written to $cursor_file: the next run sends them all again"
      routine_set CURSOR "$new_cursor"
    else
      routine_end failed "the ingest said green but gave no cursor"
    fi
  fi
  routine_end "$status" "$reason"
}

# host, repo, proxy, CA and token, one per line, in a subshell. Fails with the reason on
# its last line when a configured GitHub App cannot mint.
ingest_destination() {
  (
    set +u
    local f mint_rc=0
    for f in "${E2E_ROUTINE_SECRETS:-/root/.e2e-secrets}" "${E2E_ROUTINE_LANE:-/root/.e2e-lane}"; do
      # shellcheck disable=SC1090
      [ -r "$f" ] && . "$f"
    done
    # shellcheck disable=SC1091
    if [ -r "$REPO/scripts/lib/destination-token.sh" ]; then
      . "$REPO/scripts/lib/destination-token.sh"
      destination_token_refresh "$REPO" > /dev/null 2>&1 || mint_rc=$?
    fi
    if [ "$mint_rc" -eq 5 ]; then
      echo "the GitHub App is configured only in part in the secrets file: complete it, or remove its variables to use the weekly token"
      exit 1
    elif [ "$mint_rc" -ne 0 ]; then
      echo "the GitHub App is configured but gave no token (destination-token.sh exit $mint_rc): fix it, or remove its variables to use the weekly token"
      exit 1
    fi
    printf '%s\n%s\n%s\n%s\n%s\n' "${ISSUE_HOST:-}" "${ISSUE_REPO:-}" "${DESTINATION_PROXY:-}" "${NODE_EXTRA_CA_CERTS:-}" "${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  )
}

# One name from the secrets file, without sourcing it: CR stripped, an optional `export`,
# surrounding quotes and trailing spaces removed, the last assignment wins.
ingest_secret() {
  tr -d '\r' < "${E2E_ROUTINE_SECRETS:-/root/.e2e-secrets}" 2> /dev/null \
    | sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1=//p" | tail -n 1 \
    | sed "s/[[:space:]]*$//; s/^[\"']//; s/[\"']$//"
}

# The day's alarms as the result's ALARM, one line each joined by "; ". Nothing when none.
ingest_alarm_set() {
  [ -s "$1" ] || return 0
  routine_set ALARM "$(awk 'NR > 1 { printf "; " } { printf "%s", $0 }' "$1")"
}

# One KEY=VALUE of the ingest's output, the last one.
ingest_field() { printf '%s\n' "$2" | sed -n "s/^$1=//p" | tail -n 1; }

main
