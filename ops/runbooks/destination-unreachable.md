# Runbook: the QA VM cannot reach the destination

The destination is the host the VM lane's daily pulls its suite from and opens its
umbrella on. It is `ISSUE_HOST` in `/root/.e2e-lane` on the VM; this repository is
public, so the host is not written here.

When the VM cannot reach it, the daily still runs, but it tests the suite it already
has, and a red day opens no umbrella. That is what happened in #2422, and in #2330
with a refused credential instead of a closed port.

## How you find out

- **The hourly alarm** (`e2e-destination-reachability.timer`) posts
  *"QA VM cannot reach the destination"* after 3 failed checks in a row, about 3
  hours into an outage. It posts once per outage and once on recovery. In between, it
  posts once more if the cause changes: *"QA VM reaches the destination, but its
  credential is refused"* means the network is back and only the VM's credential is
  missing (see *Leaving temporary mode*).
- **The pre-daily check** (`e2e-destination-reachability-announce.timer`, 07:30 UTC
  on weekdays) posts if the destination is down at that moment. While an outage
  lasts, this is its daily reminder.
- **Without either:** a daily that ran an old suite and opened no umbrella.

The alarm's script, its threshold and how it was measured are in
`scripts/destination-reachability-alarm.sh`.

## The steps and their deadlines

The clock is the daily (Monday to Friday, 08:00 UTC). Until the daily runs, an outage
costs nothing. Only weekdays count: an outage that starts on Saturday becomes a step
on Monday at 07:30 UTC.

| Step | Starts when | What to do |
|---|---|---|
| 1. Wait | The alarm posts | Nothing. The short outages measured so far lasted about 2 hours and cleared by themselves. |
| 2. Temporary mode | The 07:30 UTC check says it is still down | Enter temporary mode before the 08:00 UTC daily (below). |
| 3. Network ticket | 24 hours after the outage started, or the second daily in a row in temporary mode, whichever comes first | First check whether the destination's own outage was announced. If it was, open no ticket. Otherwise, open one with the VM's network administrators (below). |
| Ceiling | 5 weekdays without a fix | Take it to the team lead. The question is no longer the network, it is the VM or the migration plan. |

Open a triage issue on this repository when you reach step 2, and record each step
in it. #2422 is the worked example.

## Step 2: temporary mode

Temporary mode makes the daily pull the suite from this public repository. It also
turns off opening the umbrella, which needs the destination, and removing `@stable`
by itself, which would happen with no umbrella to tell anyone. On the VM, as root:

```bash
cd /root/e2e-qa
# Nothing to save: leaving rebuilds the destination's URL from /root/.e2e-lane.
# Anonymous HTTPS: the VM's SSH key is not authorized here. No `.git` suffix (#2332).
git remote set-url origin https://github.com/oriontech-me/langflow-e2e
GIT_TERMINAL_PROMPT=0 git pull --ff-only
# The daily restarts the on-demand worker only when its own pull moves HEAD. This
# pull came first, so restart it here, or it keeps running the old code.
systemctl try-restart e2e-on-demand-worker.service

mkdir -p /etc/systemd/system/e2e-daily.service.d
cat > /etc/systemd/system/e2e-daily.service.d/90-destination-unreachable.conf <<'EOF'
[Service]
Environment=CREATE_ISSUE=0
Environment=AUTO_REMOVE=0
EOF
systemctl daemon-reload
systemctl show e2e-daily.service -p Environment | tr ' ' '\n' | grep -E 'CREATE_ISSUE|AUTO_REMOVE'
# The daily sources these two files after the unit's environment. Expect no output,
# or an assignment there beats the drop-in.
grep -nE '^(export )?(CREATE_ISSUE|AUTO_REMOVE)=' /root/.e2e-secrets /root/.e2e-lane
```

The next daily's log should show
`WARNING: switches overridden by the unit's environment: CREATE_ISSUE=0 AUTO_REMOVE=0`.

While it lasts:

- **A red day is opened by hand** on the destination, from a machine that reaches it,
  with the labels `daily-failure` and `needs-triage` and a `[Daily Failure]` title.
  The run's material is in `/root/e2e-qa/runs/<run-id>/` on the VM.
- **`@stable` removals go by pull request.**
- **The suite is what this repository's `main` holds.** The mirror-freshness check
  reads `UNKNOWN` the whole time: origin is now this repository, so it has nothing
  to compare. That line carries no information until you leave temporary mode.

> **This fallback has an end date.** It works only while both repositories exist.
> The migration plan archives one of them at stage 6, and after that there is
> nothing to fall back to unless the team keeps a second, private, up-to-date copy.
> That choice is open decision nº 10 of the migration plan. Do not make the fallback
> automatic, and do not use it outside this runbook.

## Step 3: the network ticket

**First, rule out an outage of the destination itself.** Check the destination's
announcement channel, and try the destination from a machine outside the VM. If the
destination's operators have announced an outage, or it fails from outside the VM
too, the network is not the problem and a ticket only adds noise. Then stay in
temporary mode, record the announcements in the triage issue, and keep the 5-weekday
ceiling. This is what happened in #2422: the first look pointed at the network, and
the destination's operators then announced that it was down, with no ETA.

Only if the destination answers from outside the VM and no outage was announced,
open a ticket with whoever administers the VM's network. Say:

- **Since when:** the time of the first failed check, from the alarm's message or
  `~/.local/state/langflow-e2e/destination-reachability.history` on the VM.
- **What fails:** the alarm's reason line (for example *"no connection on port(s)
  443"*), and that it fails from the VM only. Check from your own machine before
  you say so.
- **What still works:** other outbound hosts from the VM, such as `github.com`.
- **What it costs:** the daily regression runs without its suite update and without
  its issue.

Link the ticket in the triage issue.

## The destination behind a proxy

The ticket can come back with "the destination is now reachable only through a proxy".
That is what happened in #2422 on 2026-12-01. The network's operators publish the proxy
per site, with a quick test. A direct connection keeps being refused, and that is by
design: no outage to wait out. The proxy's address goes in the lane file, never in this
repository.

Check from the VM first, with the operators' own test. `302` means the proxy works.
A timeout, a reset or a certificate error means it does not work from this VM yet, and
the operators' guide says which cause it is.

```bash
. /root/.e2e-lane
curl --proxy https://<proxy>:<port> -sS -o /dev/null -w '%{http_code}\n' "https://${ISSUE_HOST}"
```

Then route the lane through it. On the VM, as root:

```bash
. /root/.e2e-lane
# git (the pull, the mirror check, the credential helper): the destination's URLs only.
# A machine-wide *_proxy would send the suite, Langflow and the providers there too.
git config --global "http.https://${ISSUE_HOST}/.proxy" "https://<proxy>:<port>"
# node (the App's mint, the credential preflight, the umbrella, the routines' issues,
# the orphan report, the alarm's probe): scripts/lib/destination-fetch.mjs reads these.
# The proxy's certificate is signed by a private CA. A distribution's node may already
# trust the system's CAs; the official build ships its own list and refuses the proxy
# (SELF_SIGNED_CERT_IN_CHAIN). Point it at the system bundle either way, the one curl's
# 302 above has just shown trusts it (on RHEL: /etc/pki/tls/certs/ca-bundle.crt).
cat >> /root/.e2e-lane <<'EOF'
DESTINATION_PROXY=https://<proxy>:<port>
NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
EOF
# The alarm's probe, by hand: expect "the proxy opened a tunnel to …".
( . /root/.e2e-lane; cd /root/e2e-qa && DESTINATION_PROXY="$DESTINATION_PROXY" \
    NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" node scripts/lib/destination-fetch.mjs tunnel "$ISSUE_HOST" 443 )
```

From the next hourly look the alarm probes through the proxy. Its first `up` posts the
recovery, or *"reaches the destination, but its credential is refused"* while the App's
credential is still missing. Then leave temporary mode below: both of its checks go
through the proxy too.

When the umbrella falls back to `gh`, it hands `gh` the proxy as `HTTPS_PROXY`, and `gh`
trusts the system's CAs by itself.

## Leaving temporary mode

Two things must be true, and the alarm tells them apart:

- **The network is back.** The alarm posts one of three messages: *"QA VM reaches the
  destination again"* (network and credential both confirmed), *"QA VM reaches the
  destination on the network again"* (network back, credential not confirmed: check it
  below before leaving), or *"QA VM reaches the destination, but its credential is
  refused"*.
- **The VM has a credential that git over HTTPS and the API accept.** The destination
  no longer takes SSH, and since 2026-11-17 a personal token lasts at most 7 days, so a
  token on the VM is not a fix (#2490). The credential is a GitHub App's, and what the
  VM holds is the App's private key, not a token: an installation token expires one
  hour after it is minted, so the VM mints a fresh one before each use (#2518:
  `scripts/mint-app-token.mjs`, wired into the daily, the routines and this alarm by
  `scripts/lib/destination-token.sh`, and into git by
  `scripts/git-credential-destination.sh`). The third message above means this part is
  missing: stay in temporary mode until it, or the weekly personal token of step 1b
  that stands in for it until the App exists, is in place.

**Install the App's key, never an installation token.** An installation token pasted in by hand,
wherever git and the API read it, passes both checks, because it is valid when they
run, and is refused within the hour: the next daily would then die in its credential
preflight with temporary mode already gone (#2519). Do not read the API check's answer
as proof of a lasting credential either: its `EXPIRING` verdict comes only from the
`github-authentication-token-expiration` response header, and nothing here shows that
the destination sends it for an installation token.

**1. Install the App's credential.** You need the App's private key (a `.pem`), its App
ID and the installation ID on the destination organisation; the key stays off every VM
until Fyre reaches the destination again. On the VM, as root:

```bash
# First the units that must NOT reach the key (InaccessiblePaths=), from this clone:
# they are installed by copy, so an older copy would not carry the line.
cp /root/e2e-qa/ops/systemd/e2e-shadow.service /root/e2e-qa/ops/systemd/e2e-on-demand.service /etc/systemd/system/
systemctl daemon-reload
systemctl show e2e-shadow.service e2e-on-demand.service -p InaccessiblePaths   # both name the key
install -m 600 /dev/stdin /root/.e2e-app-key.pem    # paste the .pem, then Ctrl-D
app_id='<App ID>' app_inst='<installation ID>'
. /root/.e2e-lane
# A mint, end to end, BEFORE anything is written: prints "minted an installation
# token, expires …" or names the cause. The App's variables reach the secrets file only
# on success: once any of them is there, the git helper stops answering with step 1b's
# weekly token, so a failed install must leave the file as it was. On success the static
# token leaves: with the App's three variables present every consumer mints its own,
# and a personal token left behind would only outlive the person.
if ( cd /root/e2e-qa && . /root/.e2e-secrets && . /root/.e2e-lane && export ISSUE_HOST DESTINATION_PROXY NODE_EXTRA_CA_CERTS \
     && GITHUB_APP_ID="$app_id" GITHUB_APP_INSTALLATION_ID="$app_inst" GITHUB_APP_PRIVATE_KEY_FILE=/root/.e2e-app-key.pem \
        node scripts/mint-app-token.mjs > /dev/null ); then
  sed -i '/^export \(GH_TOKEN\|GITHUB_TOKEN\|DESTINATION_STATIC_TOKEN\|CREDENTIAL_WARN_DAYS\)=/d' /root/.e2e-secrets
  cat >> /root/.e2e-secrets <<EOF
export GITHUB_APP_ID=$app_id
export GITHUB_APP_INSTALLATION_ID=$app_inst
export GITHUB_APP_PRIVATE_KEY_FILE=/root/.e2e-app-key.pem
EOF
  # The clone's own configuration, the host only, on an emptied list: another helper
  # (store, cache) would otherwise keep each minted token and answer with it once it
  # has expired.
  git -C /root/e2e-qa config --replace-all "credential.https://${ISSUE_HOST}.helper" ''
  git -C /root/e2e-qa config --add "credential.https://${ISSUE_HOST}.helper" /root/e2e-qa/scripts/git-credential-destination.sh
  echo "the App's credential is installed"
else
  echo "the mint failed (cause above): nothing was written, and the static token is still in place"
fi
```

**What the key's placement does and does not protect (#2518 review).** The key is
read only to mint: a minted token lives in a process's environment from its mint to its
use (the daily drops it again after the preflight and mints a new one for the umbrella),
and the shadow and on-demand units cannot reach the key file at all
(`InaccessiblePaths=`). But the daily itself runs as root, and the suite, Langflow and
the flows it runs are part of that run: a root process there can still read
`/root/.e2e-app-key.pem`. A static token in `/root/.e2e-secrets` had the same exposure
with a 7-day horizon; a key has none, so revoke and rotate it from the App's settings
the moment it is suspected, and treat running the daily under its own user as the
lasting fix.

**1b. While there is no App: a personal access token, rotated every Friday.** Decided on
2026-12-02, because the App had not been approved. A token on the destination lasts at
most 7 days, so this is a weekly chore, not a fix, and the App above stays the lasting
credential: the day it exists, install it and delete the two token lines and the opt-in
below.

**Use a classic token with the `repo` and `workflow` scopes and a 7-day expiry.** Decided
on 2026-12-03: a fine-grained token may need an organisation owner's approval at every
rotation, and a weekly chore that waits on someone else's answer is one that lapses.
`workflow` is not optional: without it a mirror push of a commit touching
`.github/workflows/` is refused. If the organisation refuses classic tokens, stop and
take it to the team lead.

Check both scopes before installing it: the `X-OAuth-Scopes` header lists them. On the
VM, as root, in bash, before the block below:

```bash
. /root/.e2e-lane
read -rs -p 'token: ' tok; echo
curl -sSI ${DESTINATION_PROXY:+--proxy "$DESTINATION_PROXY"} -H "Authorization: Bearer $tok" \
  "https://${ISSUE_HOST}/api/v3/repos/${ISSUE_REPO}" | grep -i -E '^(HTTP|x-oauth-scopes|github-authentication-token-expiration)'
unset tok
```

Behind the proxy the first `HTTP` line is the proxy's own `200 Connection established`; expect
the second to be `200` too, then both scopes and an expiry seven days out.

The cost was accepted with the decision, and is the reason the App stays the goal: a
classic `repo` token can write to every repository its owner can write to, not only the
destination. While this step holds, everything that runs as root on the VM can read
`/root/.e2e-secrets` or ask git's helper for it: the daily, with the suite, Langflow and
the flows it runs, and the shadow and on-demand units, which run a branch's code. The
key's `InaccessiblePaths=` does nothing for a token. The mitigation short of the App is a
service account with access to the destination repository alone, holding a classic
token of its own.

The token reaches git only through `DESTINATION_STATIC_TOKEN=1`: without it the helper
keeps a personal token out of git, and with any App variable present the App wins, a
broken App included. On the VM, as root, in bash (`read -s -p` is bash's):

```bash
umask 077
. /root/.e2e-lane
# Paste the token at the prompt; it is not echoed and stays out of the shell history.
read -rs -p 'token: ' tok; echo
sed -i '/^export \(GH_TOKEN\|GITHUB_TOKEN\|DESTINATION_STATIC_TOKEN\|CREDENTIAL_WARN_DAYS\)=/d' /root/.e2e-secrets
cat >> /root/.e2e-secrets <<EOF
export GITHUB_TOKEN=$tok
export GH_TOKEN=$tok
export DESTINATION_STATIC_TOKEN=1
export CREDENTIAL_WARN_DAYS=2
EOF
unset tok
chmod 600 /root/.e2e-secrets
# The same helper as the App's, on an emptied list for the destination host only.
git -C /root/e2e-qa config --replace-all "credential.https://${ISSUE_HOST}.helper" ''
git -C /root/e2e-qa config --add "credential.https://${ISSUE_HOST}.helper" /root/e2e-qa/scripts/git-credential-destination.sh
GIT_TERMINAL_PROMPT=0 git -C /root/e2e-qa ls-remote "https://${ISSUE_HOST}/${ISSUE_REPO}" HEAD > /dev/null \
  && echo "git accepts the token" || echo "git refused the token: check its scope and the proxy"
```

`CREDENTIAL_WARN_DAYS=2` makes the daily's preflight warn from two days before the
token's end. Its default, 21, would warn on every run of a 7-day token, and a warning
that is always there is never read. **The rotation is the same block, every Friday at
17:00 UTC (14:00 in Brasília)**, with a new token, by hand: the destination has no API that
creates a personal token. The slot is after everything that uses the destination on a
Friday morning (the daily at 08:00 UTC, the migration routine from 09:15 UTC, their
watchdogs until 12:45 UTC), so the old token dies only after its last scheduled use. Keep
the hour fixed: a token dies at the hour it was created, seven days later, so a rotation
later than the last one leaves the mirror sync (every 15 minutes) and the hourly alarm
refused in between, and the alarm then posts *"reaches the destination, but its
credential is refused"*, which is the reminder of last resort. A token that lapses makes the next daily stop at its credential
preflight before testing anything; the way out is the same block, or temporary mode
again.

**2. Leave temporary mode.** When the network is back and the mint above (or, without
an App, the token check in step 1b) works, undo
step 2 before the next daily. On the VM, as root:

```bash
cd /root/e2e-qa
. /root/.e2e-lane
# HTTPS, built from the lane file. No `.git` suffix (#2332).
dest="https://${ISSUE_HOST:-}/${ISSUE_REPO:-}"
# Both checks run before origin moves. A refused git, or an API credential the check
# reports as refused (exit 3), leaves temporary mode exactly as it was; any other exit
# of the API check proceeds, as the daily does. The API check is the daily's own
# preflight: once the drop-in is gone, a refused API credential stops the daily before
# it tests anything.
if [ -z "${ISSUE_HOST:-}" ] || [ -z "${ISSUE_REPO:-}" ]; then
  echo "ISSUE_HOST or ISSUE_REPO missing from /root/.e2e-lane: stop"
elif ! GIT_TERMINAL_PROMPT=0 git -C /root/e2e-qa ls-remote "$dest" HEAD >/dev/null; then
  echo "git over HTTPS is refused: the credential is not in place, stay in temporary mode"
elif ( . /root/.e2e-secrets; . /root/.e2e-lane; export ISSUE_HOST ISSUE_REPO
        . scripts/lib/destination-token.sh; destination_token_refresh "$PWD"
        node scripts/check-issue-credential.mjs ); [ $? -eq 3 ]; then
  # 3 is the one answer the daily dies on. 2 (could not tell) only warns there, so it
  # does not hold you here either; the line above says which it was.
  echo "the API credential was refused (see the line above): stay in temporary mode"
else
  git remote set-url origin "$dest" \
    && GIT_TERMINAL_PROMPT=0 git pull --ff-only \
    && systemctl try-restart e2e-on-demand-worker.service \
    && ops/vm/temporary-mode-dropins.sh --remove \
    && systemctl daemon-reload \
    && rm -f /root/e2e-qa.origin.before \
    && echo "left temporary mode" \
    || echo "stopped partway: read the line above, fix it, and paste again"
  # Expect no CREATE_ISSUE=0 or AUTO_REMOVE=0 here once it has left.
  systemctl show e2e-daily.service -p Environment | tr ' ' '\n' | grep -E 'CREATE_ISSUE|AUTO_REMOVE'
fi
```

If the pull fails after `set-url`, origin already points at the destination while the
drop-in stays: the daily still runs, and its own pull says why. Fix the pull and paste
the block again; every step is safe to repeat.

The drop-in is found by what it says, not by its name: `ops/vm/temporary-mode-dropins.sh`
removes every drop-in of the daily that sets `CREATE_ISSUE=0` or `AUTO_REMOVE=0` and
nothing else. Outages before this runbook named theirs after their issue (on the QA VM,
`90-issue-2422.conf`), and removing the runbook's name alone would have left the umbrella
off while the block said it had left. A drop-in that sets more than that is named and left
for you to edit, and the block stops there. Run the script without `--remove` to see what
it would take.

Both checks run as root in this shell, which is not quite the daily's environment. If
the git check fails here while the daily's credential is wired somewhere this shell
does not see, the block errs on the safe side and keeps temporary mode. The API check
reads the token as the daily does: minted from the App's key when its three variables
are in `/root/.e2e-secrets` (`scripts/lib/destination-token.sh`, #2518), else the static
`GITHUB_TOKEN` or `GH_TOKEN` there. A minted token passing proves the KEY works, which
is the lasting credential; a static one passing proves only the moment.
The saved `/root/e2e-qa.origin.before`, left by outages before #2490, is removed on
the way.

Do not restore `/root/e2e-qa.origin.before` if it is there: it holds the SSH URL the
destination no longer accepts.

Then confirm that the next red day opens its umbrella by itself, and close the triage
issue. Leave the alarm installed.
