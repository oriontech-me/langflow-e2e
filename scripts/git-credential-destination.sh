#!/usr/bin/env bash
# A git credential helper that answers for the destination with a freshly minted GitHub
# App installation token (#2518), so the QA VM's clone can pull over HTTPS once it
# leaves temporary mode: the destination takes no SSH, and a stored installation token
# would expire within the hour. Until the App exists it can answer with a weekly
# personal token instead, on an explicit opt-in (below, #2422).
#
# Installed by ops/runbooks/destination-unreachable.md, in the clone's own configuration
# and for the destination host only, on an emptied helper list:
#   git -C /root/e2e-qa config --replace-all credential.https://<ISSUE_HOST>.helper ''
#   git -C /root/e2e-qa config --add credential.https://<ISSUE_HOST>.helper \
#     /root/e2e-qa/scripts/git-credential-destination.sh
#
# git calls it as `<helper> get` with the request on stdin (protocol=, host=, ...). It
# answers only `get`, only for the lane's ISSUE_HOST over https, and only when the App
# path is configured or the secrets file opts in to a static token (below, #2422: no App
# yet, a personal token rotated weekly); otherwise it prints nothing, which tells git to try the next
# helper or to fail as it would without one. `store` and `erase` are ignored: THIS helper
# writes the token nowhere. git also sends `store` to every OTHER helper configured for
# the host, which is why the runbook installs this one on a list it has just emptied.
#
# Inputs: the App's three variables, or DESTINATION_STATIC_TOKEN=1 with GITHUB_TOKEN /
# GH_TOKEN, and ISSUE_HOST, read from the same files the daily reads (E2E_SECRETS,
# default /root/.e2e-secrets; E2E_LANE, default /root/.e2e-lane), on top of the caller's
# environment, which the daily fills from those same files.
set -uo pipefail

[ "${1:-}" = "get" ] || exit 0
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"

protocol="" host=""
while IFS= read -r line && [ -n "$line" ]; do
  case "$line" in
    protocol=*) protocol="${line#protocol=}" ;;
    host=*) host="${line#host=}" ;;
  esac
done

for f in "${E2E_SECRETS:-/root/.e2e-secrets}" "${E2E_LANE:-/root/.e2e-lane}"; do
  # shellcheck disable=SC1090
  [ -r "$f" ] && . "$f"
done
[ "$protocol" = "https" ] && [ -n "${ISSUE_HOST:-}" ] && [ "$host" = "$ISSUE_HOST" ] || exit 0

# shellcheck source=lib/destination-token.sh
. "$REPO/scripts/lib/destination-token.sh"
# A static token (a personal access token, at most 7 days on the destination, rotated by
# hand) is handed to git only on the opt-in DESTINATION_STATIC_TOKEN=1 (set in the secrets file)
# and no App variable is set at all. Without the opt-in, a personal token kept there for
# the API alone never reaches git. Any App variable, even an incomplete App, means the
# App is the credential: a broken App answers nothing rather than falling back.
if [ -z "${GITHUB_APP_ID:-}${GITHUB_APP_INSTALLATION_ID:-}${GITHUB_APP_PRIVATE_KEY_FILE:-}" ]; then
  [ "${DESTINATION_STATIC_TOKEN:-0}" = "1" ] || exit 0
  token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  [ -n "$token" ] || exit 0
  printf 'username=x-access-token\npassword=%s\n' "$token"
  exit 0
fi
[ -n "${GITHUB_APP_ID:-}" ] || exit 0
GITHUB_TOKEN="" GH_TOKEN=""
destination_token_refresh "$REPO" || exit 0
printf 'username=x-access-token\npassword=%s\n' "$GITHUB_TOKEN"
