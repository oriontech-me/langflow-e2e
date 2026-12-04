#!/usr/bin/env bash
# The weekly token rotation's two routines (#2610): what e2e-routine-token-remind.service
# and e2e-routine-token-check.service run, with `remind` or `check`.
#
# ## Why
#
# While there is no GitHub App, the destination's credential on this machine is a
# personal access token that lives at most 7 days, rotated by hand every Friday at
# 17:00 UTC (ops/runbooks/destination-unreachable.md, step 1b, #2422). The rotation
# cannot be automated: the destination has no API that creates one. So the plan is
# remind, rotate, check:
#
#   remind   Friday 12:00 UTC: posts that the token expires today, and when; silent if
#            it was already renewed
#   (a person rotates it, step 1b)
#   check    Friday 20:00 UTC: silent when the token was renewed, an alert when not
#
# The decision is scripts/check-token-rotation.mjs, which reads the expiry the destination
# reports for the token. "Renewed" is a token that outlives next Friday's 12:00 reminder
# (6 days 16 hours left at the check), not "it still works": a token
# nobody rotated still answers until the hour it dies.
#
# ## When it does nothing
#
# Only the weekly token is checked: the secrets file opts in with DESTINATION_STATIC_TOKEN=1
# and holds no App variable, the same condition under which the git helper hands the token
# to git. Otherwise (the App installed, or no token at all) the day is green and silent,
# so the two routines go quiet by themselves once the App exists.
#
# ## Verdicts and visibility
#
#   green    renewed, announced (remind), or nothing to check; posts only when it has
#            something to say (the reminder)
#   red      not renewed by the check, or the token refused: posts, with a cross mark
#   failed   the destination could not be asked, or the inputs are missing: the
#            watchdog says it, so a silent check is never a check that did not happen
#
# No issue on the destination: the one thing that could open it is the token in question.
set -uo pipefail

REPO="${E2E_ROUTINE_REPO:-/root/e2e-qa}"
# shellcheck source=lib/routine.sh
. "$REPO/ops/vm/lib/routine.sh"

MODE="${1:-}"
case "$MODE" in
  remind | check) ;;
  *) echo "usage: $0 remind|check  (got '$MODE')" >&2; exit 3 ;;
esac

# One name from the secrets file, without sourcing it: sourcing would put every secret on
# the machine into this shell, and node gets only the names below.
tr_secret() {
  tr -d '\r' < "${E2E_ROUTINE_SECRETS:-/root/.e2e-secrets}" 2> /dev/null \
    | sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1=//p" | tail -n 1 \
    | sed "s/[[:space:]]*$//; s/^[\"']//; s/[\"']$//"
}

main() {
  routine_start "token-$MODE"
  # Visibility: no issue (see the header); Slack only when the verdict says so, below.
  ROUTINE_ISSUE=0
  ROUTINE_SLACK=never

  # Outside the daily's window, by its calendar; a short budget all the same, as every
  # routine waits for the daily lane.
  routine_wait_daily "${TOKEN_ROTATION_WAIT_BUDGET_S:-900}"

  local app="" missing="" name
  for name in GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY_FILE; do
    if [ -n "$(tr_secret "$name")" ]; then app="${app:+$app, }$name"; else missing="${missing:+$missing, }$name"; fi
  done
  if [ -n "$app" ] && [ -n "$missing" ]; then
    # Not silent: the API consumers keep the static token in this state while git refuses
    # it (#2608), so nobody would be reminded of a token still in use.
    routine_end failed "the GitHub App is configured only in part (missing: $missing): fix it, or remove its variables to go back to the weekly token"
  fi
  if [ -n "$app" ]; then
    routine_end green "the GitHub App is configured: there is no weekly token to rotate"
  fi
  if [ "$(tr_secret DESTINATION_STATIC_TOKEN)" != "1" ]; then
    routine_end green "no weekly token in use (DESTINATION_STATIC_TOKEN=1 is not in the secrets file): nothing to check"
  fi
  local token
  token="$(tr_secret GITHUB_TOKEN)"
  [ -n "$token" ] || token="$(tr_secret GH_TOKEN)"
  [ -n "$token" ] || routine_end failed "DESTINATION_STATIC_TOKEN=1 is set, but there is no GITHUB_TOKEN or GH_TOKEN in the secrets file"

  # The lane file holds the topology, not secrets: the host, the repository, the proxy and
  # the CA that signs it. Read in a subshell, handed to node by name.
  local lane out rc=0
  lane="$(
    set +u
    # shellcheck disable=SC1090
    [ -r "${E2E_ROUTINE_LANE:-/root/.e2e-lane}" ] && . "${E2E_ROUTINE_LANE:-/root/.e2e-lane}"
    printf '%s\n%s\n%s\n%s\n' "${ISSUE_HOST:-}" "${ISSUE_REPO:-}" "${DESTINATION_PROXY:-}" "${NODE_EXTRA_CA_CERTS:-}"
  )"
  local host repo proxy cas
  { read -r host; read -r repo; read -r proxy; read -r cas; } <<< "$lane"
  routine_set MODE "$MODE"

  local vars=(PATH="$PATH" HOME="$HOME" ISSUE_HOST="$host" ISSUE_REPO="$repo" TOKEN_ROTATION_TOKEN="$token")
  [ -z "$proxy" ] || vars+=(DESTINATION_PROXY="$proxy")
  [ -z "$cas" ] || vars+=(NODE_EXTRA_CA_CERTS="$cas")
  [ -z "${TOKEN_ROTATION_API_URL:-}" ] || vars+=(TOKEN_ROTATION_API_URL="$TOKEN_ROTATION_API_URL")
  out="$(env -i "${vars[@]}" node "$REPO/scripts/check-token-rotation.mjs" "$MODE" 2>&1)" || rc=$?
  token=""
  echo "$out"

  local status reason notify
  status="$(printf '%s\n' "$out" | sed -n 's/^STATUS=//p' | tail -n 1)"
  notify="$(printf '%s\n' "$out" | sed -n 's/^NOTIFY=//p' | tail -n 1)"
  reason="$(printf '%s\n' "$out" | sed -n 's/^REASON=//p' | tail -n 1)"
  case "$status" in
    green | red | failed) ;;
    *) routine_end failed "the check gave no verdict (exit $rc): $(printf '%s' "$out" | tail -n 3 | tr '\n' ' ')" ;;
  esac
  [ "$notify" = "1" ] && ROUTINE_SLACK=always
  # A green that is posted is the reminder, which asks someone to rotate the token: the
  # report leads its headline with a warning sign (#2632). A red has its own mark.
  if [ "$notify" = "1" ] && [ "$status" = "green" ]; then routine_set ATTENTION 1; fi
  routine_end "$status" "$reason"
}

main
