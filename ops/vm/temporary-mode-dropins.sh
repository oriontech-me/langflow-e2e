#!/usr/bin/env bash
# The drop-ins that put the daily in temporary mode (ops/runbooks/destination-unreachable.md),
# found by what they say, not by what they are called.
#
#   ops/vm/temporary-mode-dropins.sh            list them, one path per line; changes nothing
#   ops/vm/temporary-mode-dropins.sh --remove   remove them
#
# ## Why by content
#
# Entering temporary mode writes a drop-in that sets CREATE_ISSUE=0 and AUTO_REMOVE=0.
# The runbook names it 90-destination-unreachable.conf, but the outages before the runbook
# named theirs after their issue: on the QA VM it is 90-issue-2422.conf. The way out
# removed the runbook's name only, so it would have printed "left temporary mode" with
# the umbrella still switched off (#2422). The name is whatever the person who entered
# chose; the content is what temporary mode is.
#
# ## What counts
#
# A file in the daily's drop-in directory that sets CREATE_ISSUE=0 or AUTO_REMOVE=0, and
# nothing else: only `[Service]`, those assignments (quoted or not), comments and blank
# lines. A file that sets anything more is never removed, so the published-distribution
# drop-in (10-target-dist.conf) cannot be swept up. A file that mixes temporary mode with
# other settings is named on stderr, and --remove exits 1, for a person to edit it.
#
# DROPIN_DIR overrides the directory (the tests). A directory that does not exist holds
# no drop-in: nothing to do.
set -uo pipefail

DROPIN_DIR="${DROPIN_DIR:-/etc/systemd/system/e2e-daily.service.d}"
REMOVE=0
case "${1:-}" in
  "") ;;
  --remove) REMOVE=1 ;;
  *) echo "usage: $0 [--remove]" >&2; exit 2 ;;
esac

# One assignment per line, as the runbook writes them; quoting optional.
SWITCH_OFF='^[[:space:]]*Environment="?(CREATE_ISSUE|AUTO_REMOVE)=0"?[[:space:]]*$'
# What else a temporary-mode drop-in may hold: the section, comments, blank lines.
HARMLESS='^[[:space:]]*(\[Service\]|[#;].*)?[[:space:]]*$'

mixed=0
shopt -s nullglob
for f in "$DROPIN_DIR"/*.conf; do
  [ -f "$f" ] || continue
  grep -qE "$SWITCH_OFF" "$f" || continue
  if grep -vE "$SWITCH_OFF" "$f" | grep -qvE "$HARMLESS"; then
    echo "$f sets temporary mode and more: remove its CREATE_ISSUE/AUTO_REMOVE lines by hand" >&2
    mixed=1
    continue
  fi
  if [ "$REMOVE" = 1 ]; then
    rm -f -- "$f" || { echo "could not remove $f" >&2; exit 1; }
    echo "removed $f"
  else
    printf '%s\n' "$f"
  fi
done

[ "$REMOVE" = 1 ] && [ "$mixed" = 1 ] && exit 1
exit 0
