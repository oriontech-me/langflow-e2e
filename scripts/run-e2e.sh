#!/usr/bin/env bash
#
# run-e2e.sh — run the @stable daily on the QA VMs, mirroring daily-stable.yml.
#
# ## Why this exists
#
# The GitHub Enterprise Server this suite is mirrored to has no Actions runners, so
# daily-stable.yml cannot run there. This script reproduces the SAME pipeline on two
# ordinary VMs, calling exactly the same scripts the workflow calls —
# partition-shards.mjs, wait-for-backend.mjs, watch-backend.mjs, watch-tokens.mjs,
# check-run-integrity.mjs, report-backend-outages.mjs, build-run-payload.mjs,
# append-weekly-history.mjs. No logic is reimplemented here. What changes is the
# ORCHESTRATOR (bash instead of the Actions runner) and the SUBSTRATE (native
# processes instead of `services:` containers).
#
# ## The mapping
#
#   daily-stable.yml                    | here
#   ------------------------------------|-----------------------------------------
#   job `prep` (playwright container)   | phase_prep     — npm ci + --list + partition
#   job `test` (matrix, 1 job/shard)    | phase_shards   — 1 subshell + 1 backend/shard
#     services.langflow                 |   start-langflow-source.sh on the TARGET host
#     services.ollama                   |   start-ollama-source.sh   on the TARGET host
#     services.go-httpbin               |   start-echo-source.sh     on the TARGET host
#     actions/upload-artifact           |   copies into $RUN_DIR
#   job `merge`                         | phase_merge + phase_publish
#     "Append daily history"            |   the same appenders, writing to the LEDGER
#     "Commit daily history"            |   nothing — see difference 6
#   "Fail scheduled run on ..."         | phase_verdict
#
# ## The six differences that matter
#
# 1. TWO MACHINES, NOT ONE. Playwright runs here (the runner host); Langflow, the
#    echo endpoint and Ollama run on the TARGET host, driven over
#    `ssh <target> 'bash -s' < scripts/start-*.sh`. Nothing is copied there: the
#    starters are self-contained and their whole interface is the environment, so
#    the target keeps no checkout of this repository to drift.
#
# 2. LANGFLOW DOES NOT SURVIVE THE SESSION THAT STARTS IT. Measured, not assumed: an
#    `ssh` that starts it and returns leaves the port free within seconds — the log
#    shows a graceful shutdown, not a crash. Ollama and the echo binary survive the
#    same treatment. So each backend is started by a session this script HOLDS open
#    for the life of the shard, and stopped through its own stop script before that
#    session is closed. A fire-and-forget orchestrator would find an empty port on
#    the first shard.
#
# 3. SECURE CONTEXT. Chromium only treats `localhost` as a secure context, and ten
#    clipboard specs depend on it. On the VMs that is the SSH tunnel's job, so this
#    script REFUSES to run without it rather than producing a verdict that differs
#    from the CI's for a reason that has nothing to do with the product. Override
#    with ALLOW_NO_TUNNEL=1, which names exactly what it costs.
#
# 4. PER-SHARD WORKING COPY. In CI each shard is a separate job with its own
#    checkout. Here they share a machine, so each gets its own copy of the tree with
#    node_modules symlinked: `collect-models` WRITES into
#    tests/helpers/provider-setup/data/ by fixed path and catalog-snapshot.ts freezes
#    models.json in globalSetup — shards in one directory overwrite each other's
#    catalog mid-read.
#
# 5. NO ISSUE, NO SLACK, NO PLATFORM POST — yet. While the VM daily runs beside the
#    Actions one, only the Actions verdict has consequence: this run is observed, not
#    acted on. The code paths exist and are off by default; they turn on when the
#    webhook and the secrets exist.
#
# 6. THE THREE SERIES ARE WRITTEN, NOT COMMITTED. daily-history.jsonl,
#    token-history.jsonl and spec-durations.json are appended to a LEDGER outside the
#    clone rather than to `reports/`, and no commit happens here at all. Writing inside
#    the clone would leave the tree dirty, and the wrapper's `git pull --ff-only` then
#    refuses the next morning — the protection working exactly as designed, against
#    us. Committing them back is a later etapa's job and is absent code today, not a
#    switch set to zero: a switch reads as implemented and disabled.
#
# ## Usage
#
#   TARGET_SSH=<ssh-alias> ./scripts/run-e2e.sh              # 4 shards
#   TARGET_SSH=local ./scripts/run-e2e.sh                    # target on THIS machine
#   TARGET_SSH=<alias> SHARDS=2 ./scripts/run-e2e.sh
#   TARGET_SSH=<alias> DRY_RUN=1 ./scripts/run-e2e.sh        # preflight + partition only
#   TARGET_SSH=<alias> KEEP_LEDGER=0 ./scripts/run-e2e.sh    # a smoke: record nothing
#
# The target host is never named in this repository: it is internal topology, and it
# lives in the destination wiki. TARGET_SSH is required and has no default.
#
# ## Exit code
#
# Mirrors "Fail scheduled run on an incomplete, empty or partial report": non-zero
# when a shard had a failing test, when a shard blob is missing, or when the merged
# report is empty (zero results) or partial (results plus top-level errors).

set -euo pipefail

# ---------------------------------------------------------------------------
# CONFIGURATION
# ---------------------------------------------------------------------------

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
# The destination credential minted from a GitHub App when one is configured (#2518).
# shellcheck source=lib/destination-token.sh
. "$REPO_DIR/scripts/lib/destination-token.sh"

# The machine hosting Langflow, the echo endpoint and Ollama. No default on purpose.
TARGET_SSH="${TARGET_SSH:-}"
# One value is not an ssh alias: `local` says the target is THIS machine, which is what
# a consolidated runner is. It is spelled as a value of TARGET_SSH rather than as its own
# switch so there stays exactly one place that answers "where is the target", and so the
# existing requirement that the caller name it is not weakened. A machine whose ssh config
# really has an alias called `local` cannot be reached by that name from here; rename it.
TARGET_IS_LOCAL=0
[ "$TARGET_SSH" = "local" ] && TARGET_IS_LOCAL=1
# Extra ssh options, as a single string. The VMs resolve through a DNS the sandbox
# does not always see, so a caller may need `-o HostName=<ip> -o HostKeyAlias=<name>`.
TARGET_SSH_OPTS="${TARGET_SSH_OPTS:-}"

# WHAT serves the target, as opposed to WHERE (#2088). `source` is every run before it:
# a Langflow clone, or a published distribution through LANGFLOW_SRC_RUN_CMD, served by
# scripts/start-langflow-source.sh. `image` serves LANGFLOW_IMAGE — an exact reference,
# never a default — through scripts/start-langflow-docker.sh, one container per shard.
# It exists for the image shadow lane: the same suite on the same machine against the
# published image, so a failure only one artifact shows is attributed to the artifact.
# It also isolated the machine, against the Actions lane, until that daily was switched
# off on 2026-10-02 (#2159).
#
# The image target is LOCAL only. The remote path holds one ssh session per shard
# because a process dies with its session; a container does not, and nothing on the
# remote side has been measured. Refused in preflight rather than half-supported.
#
# `provisioned` (#2640) serves LANGFLOW_IMAGE too, but the run does not start it: an
# executable the ENVIRONMENT supplies, LANGFLOW_PROVISION_HOOK, brings up and takes down
# the backend of each shard port, through scripts/start-langflow-provisioned.sh and its
# stopper. It exists for the OpenShift lane, one LangflowInstance per shard in a cluster
# on the runner machine; what "recreate a backend" means there (the cluster, its
# namespaces, its credentials) is the machine's and stays off this public repository.
# The hook's contract is in docs/infra/daily-lane.md. LOCAL only, like the image target.
TARGET_KIND="${TARGET_KIND:-source}"
LANGFLOW_PROVISION_HOOK="${LANGFLOW_PROVISION_HOOK:-}"

SHARDS="${SHARDS:-4}"
BASE_PORT="${BASE_PORT:-7860}"
ECHO_PORT="${ECHO_PORT:-8080}"
OLLAMA_PORT="${OLLAMA_PORT:-11434}"
# The lanes scheduled beside the shards (#2142): a space-separated subset of the names in
# scripts/lib/scheduled-lanes.mjs (`destructive`, `serving`, `background`). Empty by default, so every
# caller but the one that asks for them (ops/vm/run-daily.sh) runs exactly what it ran
# before. Each lane runs the tests carrying @stable AND its tag, under its flag:
#   destructive  on shard 1's backend, after that shard's @stable round (workers=1, the
#                config's own pin for the lane);
#   serving      after the shards, on LANE_PORT, once per configuration variant, on
#                the run's own served artifact (source targets only);
#   background   after serving, on the same LANE_PORT, once per variant: the
#                database-backed background backend with no worker (`queued`) and with
#                one `langflow worker` on the instance's database (`worker`, #2574).
# A lane whose selection is empty starts nothing and costs nothing; that is its state
# until its tests are promoted.
E2E_LANES="${E2E_LANES:-}"
# The port of the lanes that bring up an instance of their own (serving, background),
# one variant at a time. Beside the shards' range, never on it.
LANE_PORT="${LANE_PORT:-$((BASE_PORT + 8))}"
# The shard whose backend the destructive lane borrows once its own round is over.
DESTRUCTIVE_SHARD=1
RETRIES="${RETRIES:-}"                        # empty = the config's default (2 in CI)
# What a run's retries ARE, for the record: RETRIES when given, else the config's CI
# default, which every shard runs under (run_shard exports CI=true).
CONFIG_CI_RETRIES=2
RECOVER_TIMEOUT_S="${RECOVER_TIMEOUT_S:-420}"
BACKEND_START_TIMEOUT_S="${BACKEND_START_TIMEOUT_S:-300}"

# The tunnel is the default and its absence is refused — see difference 3 above.
LANGFLOW_TUNNEL="${LANGFLOW_TUNNEL:-1}"
ALLOW_NO_TUNNEL="${ALLOW_NO_TUNNEL:-0}"

WITH_ECHO="${WITH_ECHO:-1}"
WITH_OLLAMA="${WITH_OLLAMA:-1}"

# Off while the VM daily has no consequence. Each turns on with the step that gives
# it something to talk to: 08 (webhook), 09 (secrets and cron).
CREATE_ISSUE="${CREATE_ISSUE:-0}"
# Can this run still open the umbrella it may need? Asked only when CREATE_ISSUE=1, and
# a REFUSED credential stops the run: the lane would otherwise spend sixteen minutes and
# real model calls earning a verdict it cannot deliver, and a red morning whose umbrella
# never appears reads like a morning with nothing to report (#1950).
CHECK_ISSUE_CREDENTIAL="${CHECK_ISSUE_CREDENTIAL:-1}"
NOTIFY_SLACK="${NOTIFY_SLACK:-0}"
# Announce the CLEAN days too, not just the bad ones. Off by default, because it is
# only worth the noise where a reader has no other way to see that the run happened:
# the Actions lane has a run list, and the VM lane has systemd and a log file behind a
# VPN. On 2026-09-22 answering "did the VM run today?" took an ssh session, for a run
# that had finished green four hours earlier and said nothing (#1981).
#
# It widens WHEN the notifier is called; it does not touch WHAT it says on a bad day.
# The green message is its own shape inside the notifier, and the notifier keeps its
# own refusal — this knob is passed through as SLACK_ANNOUNCE_GREEN rather than
# lifting the gate here, so a caller cannot announce a verdict the report does not
# support (#1012).
NOTIFY_SLACK_ALWAYS="${NOTIFY_SLACK_ALWAYS:-0}"
POST_QA_PLATFORM="${POST_QA_PLATFORM:-0}"

# Is the suite this run is about to execute still the one `main` holds? ON by default,
# unlike the publish switches: it changes nothing about the run, it only refuses to let
# a stale checkout go unremarked — and the silence it removes has already cost two days
# recorded as measured and NOT comparable (#1947).
CHECK_MIRROR="${CHECK_MIRROR:-1}"

# The write half of the verdict (#1945). This one is a switch rather than absent code
# — unlike the ledger commit in note 6 above — because the code is complete and what
# is missing is a CREDENTIAL, days away, not a later etapa's design. It is also how
# the provoked failure (task 6) turns the path on deliberately, on a branch, before
# any morning depends on it. Strict "1": a typo has to leave it OFF, and this is the
# switch that commits to `main` (#1725).
AUTO_REMOVE="${AUTO_REMOVE:-0}"
MAX_AUTO_REMOVE="${MAX_AUTO_REMOVE:-5}"
# The history write (#2164): the run's ledger rows also go to the tracked
# reports/daily-history.jsonl and token-history.jsonl on the source's main, which is
# what the Actions daily did until it was switched off on 2026-10-02 (#2159). The
# second writer this lane ever has, and the same contract as the first: strict "1",
# the VM daily turns it on and no other lane does, and it never changes the verdict.
HISTORY_TO_SOURCE="${HISTORY_TO_SOURCE:-0}"
# Can this run still push the removal it may make? Asked only when AUTO_REMOVE=1, and
# unlike CHECK_ISSUE_CREDENTIAL it never stops the run: a refused push still leaves an
# umbrella that names the removal it could not push (#2028).
CHECK_PUSH_CREDENTIAL="${CHECK_PUSH_CREDENTIAL:-1}"
# Where a removal is pushed, and it is NOT this clone's `origin`. That remote is the
# read-only destination mirror: a commit written there is content the source does not
# have, the sync guard records `diverged` and mirroring STOPS — worse than reverting,
# and not fixable by loosening the guard. The source is the only place a write sticks,
# and it arrives back here on the next mirror cycle.
SOURCE_REMOTE_URL="${SOURCE_REMOTE_URL:-https://github.com/oriontech-me/langflow-e2e}"
# The branch the removal lands on. Parameterised for ONE reason, and it is the gate in
# #1945: the provoked failure has to exercise the push, and pushing a rehearsal onto
# `main` is the opposite of a rehearsal. It points at a scratch branch for that run.
SOURCE_PUSH_BRANCH="${SOURCE_PUSH_BRANCH:-main}"
# A lane identity, not a person's: the commit is the lane's act, and `git log` should
# say which lane. Override if the team would rather it be attributed to an account.
AUTO_REMOVE_COMMITTER_NAME="${AUTO_REMOVE_COMMITTER_NAME:-langflow-e2e vm daily}"
AUTO_REMOVE_COMMITTER_EMAIL="${AUTO_REMOVE_COMMITTER_EMAIL:-langflow-e2e-vm@users.noreply.github.com}"

RUN_ID="${RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}"
RUNS_ROOT="${RUNS_ROOT:-$REPO_DIR/runs}"
RUN_DIR="$RUNS_ROOT/$RUN_ID"
RUNS_KEEP="${RUNS_KEEP:-30}"
RUN_URL_BASE="${RUN_URL_BASE:-file://$RUNS_ROOT}"
REPORT_URL="$RUN_URL_BASE/$RUN_ID/playwright-report/index.html"
EVENT_NAME="${EVENT_NAME:-schedule}"
WORKFLOW_ID="${WORKFLOW_ID:-daily-stable-vm}"

# ---------------------------------------------------------------------------
# THE LEDGER — the three series this lane has to keep
# ---------------------------------------------------------------------------
# reports/daily-history.jsonl, reports/token-history.jsonl and
# reports/spec-durations.json only grow because the Actions daily writes them, and the
# next etapa turns that daily off. Nothing else appends, so the gap would run from
# there to the day this lane commits: build-triage-dataset.mjs would read a base that
# starts partial, and the shard matrix — which balances by measured duration — would
# degrade with it, both for a reason no run reports. This lane starts keeping the three
# now, while the Actions series is still complete enough to seed from.
#
# OUTSIDE the clone, and that is not a preference. `reports/` is tracked, so a run that
# writes there leaves the tree dirty and the wrapper's next `git pull --ff-only`
# refuses — and that refusal is a guarantee worth keeping, not an obstacle: it is what
# stops a machine from silently discarding local work. So the series moves, not the
# protection. ledger_dir_is_outside_repo() checks it rather than trusting the default,
# because the cost of getting it wrong is paid once a day, quietly, by the pull.
#
# WORKFLOW_ID above is what keeps the two eras apart inside one file: every line this
# lane writes carries `daily-stable-vm`, so the Actions rows stay distinguishable after
# the two series are merged.
KEEP_LEDGER="${KEEP_LEDGER:-1}"
# `$XDG_STATE_HOME` is the right shelf for this: state that must survive between runs,
# is not a cache (losing it loses history), and is not config. Empty rather than a
# fallback path when neither variable is set — an unwritable ledger is refused in
# preflight, where it costs a variable, instead of guessed at into a directory nobody
# looks in.
LEDGER_HOME="${XDG_STATE_HOME:-${HOME:+$HOME/.local/state}}"
LEDGER_DIR="${LEDGER_DIR:-${LEDGER_HOME:+$LEDGER_HOME/langflow-e2e}}"
# DERIVED, never taken from the environment. As overridable variables they were a hole
# straight through the guard above: `LEDGER_DIR` pointing somewhere legal and
# `LEDGER_HISTORY` pointing at reports/daily-history.jsonl passed preflight with exit 0
# and then handed the tracked file to the appender — the dirty tree this whole change
# exists to prevent, reached through a variable the script itself exposed. Checking
# their parents too would have closed it; deriving them removes the state instead, and
# LEDGER_DIR is the one knob a machine ever needs.
LEDGER_HISTORY="${LEDGER_DIR:+$LEDGER_DIR/daily-history.jsonl}"
LEDGER_TOKENS="${LEDGER_DIR:+$LEDGER_DIR/token-history.jsonl}"
LEDGER_DURATIONS="${LEDGER_DIR:+$LEDGER_DIR/spec-durations.json}"
# The READ side, off by default. It was held off while both dailies ran, so that a
# failure's shard neighbours matched the Actions lane's. The Actions daily stopped on
# 2026-10-02, and the VM daily turns it on in ops/vm/run-daily.sh (#2159); the shadow
# and on-demand runs keep the tracked table.
USE_LEDGER_DURATIONS="${USE_LEDGER_DURATIONS:-0}"

# ---------------------------------------------------------------------------
# THE COLLECTION GATE — which suite this lane's listing will even see
# ---------------------------------------------------------------------------
# A few specs generate their tests while the suite is being LISTED, from the provider
# keys in the environment — `provider-invalid-auth-error.spec.ts` iterates the keyed
# providers filtered by `hasProviderEnvKeys`. Without a key, such a file collects zero
# tests, never enters the file-level partition, and is handed to no shard: not skipped,
# not red, ABSENT (#1764).
#
# Nothing in this file names OPENAI_API_KEY, ANTHROPIC_API_KEY or GOOGLE_API_KEY, and
# that is not an omission to fix by adding them — the VM has no secrets store. What
# supplies them is playwright.config.ts's unconditional `dotenv.config()`, i.e. the
# `.env` of whatever working copy this runs from, plus whatever the operator exported.
# So the matrix this lane partitions is a function of an untracked file on the machine,
# and a clone whose `.env` loses a key produces a smaller suite with nothing said
# (#1813). Measured on main when this was written: 247 files / 710 @stable tests with
# `.env` against 246 / 707 without — the same one-file delta #1764 measured on Actions.
# The DELTA is the point and it is stable; the absolute figures are not, and were
# already stale at 251/251 within the day (#1826). Re-measure rather than quote:
#   npx ts-node scripts/declared-stable-specs.ts   # what the tree declares
#   npx playwright test --grep "@stable" --list    # what this environment lists
#
# The fix is not a mirrored secret block. It is that the run STATES the gate it
# resolved before it partitions, and that a difference from the Actions lane is a
# decision rather than a default:
#
#   REQUIRE_PROVIDER_KEYS=0 (default) — say it and continue. The run declares it is
#     comparing a narrower suite, and the key set travels with the verdict, so a
#     test-count difference resolves to a cause instead of a hypothesis.
#   REQUIRE_PROVIDER_KEYS=1 — refuse, the way the Playwright pin refuses a browser the
#     comparison does not assume.
#
# The default is 0 and stays there until this lane HAS all three keys, for the same
# reason the version check reported before it enforced: the VM has no GOOGLE_API_KEY
# (#1764), so a refusing default would fail every run at 08:00 over a state that is
# known, accepted and not fixable from inside the run — and a day of comparison is
# worth more than a red that tells the operator what the log already said. A lane whose
# three keys are present sets it to 1, and then a key falling out of `.env` cannot
# shrink the matrix quietly.
REQUIRE_PROVIDER_KEYS="${REQUIRE_PROVIDER_KEYS:-0}"

# Which Langflow this lane SHOULD be testing. The rule is upstream's — the newest
# `release-X.Y.Z` branch, never `main` — and scripts/resolve-target-version.mjs owns
# it. Here the run only REPORTS the gap: moving and rebuilding the clone is a second
# change, and until it lands a mismatch has to be visible rather than fatal, or a
# whole day of comparison data is lost to a version difference nobody can fix at 08:00.
UPSTREAM_REPO_URL="${UPSTREAM_REPO_URL:-https://github.com/langflow-ai/langflow}"
# Where the lock of a Langflow tag is read from, for the dependency-drift section
# (#2063). Derived from the repo URL when that is an https github.com one, with or
# without `.git`, so an override of it moves this too. Any other host has no
# raw.githubusercontent.com equivalent to derive: set UPSTREAM_RAW_URL with it. An
# URL that cannot be derived fails the fetch, which the section reports by name.
_upstream_repo="${UPSTREAM_REPO_URL%.git}"
UPSTREAM_RAW_URL="${UPSTREAM_RAW_URL:-https://raw.githubusercontent.com/${_upstream_repo#https://github.com/}}"
unset _upstream_repo
# The PUBLISHED image is what the CI lane pulls, and therefore what this lane has to
# match. Asking the registry rather than the git tags is not a detail: upstream tags
# before it builds and only ships if the tests pass, so a tag can exist for an image
# that never shipped.
# `ordering=last_updated` is not decoration: the repository carries ~2700 tags and one
# page is fetched, so an unspecified order can leave `latest` and the version tag
# pushed in the same run on different pages — and the resolution then falls back to
# the git refs, quietly, for a reason that has nothing to do with the registry.
#
# The repository named here has to be the one the ACTIONS lane pulls. daily-stable.yml
# takes `langflow_image` / `langflow_image_tag` inputs on manual dispatch, so a run
# against `langflowai/langflow:1.12.0` would be compared with an expectation resolved
# from `langflow-nightly:latest` — a comparison of a different pair of lanes than the
# one it claims. Override this together with those inputs, never one alone.
NIGHTLY_TAGS_URL="${NIGHTLY_TAGS_URL:-https://hub.docker.com/v2/repositories/langflowai/langflow-nightly/tags?page_size=100&ordering=last_updated}"
CHECK_TARGET_VERSION="${CHECK_TARGET_VERSION:-1}"
# Enforced by default since 2026-09-03, because the two conditions it was waiting for
# both hold: this run PLACES the clone (see PREPARE_TARGET below), so a mismatch is no
# longer somebody forgetting to move it by hand; and a source instance at v1.13.0.dev1
# was smoked and reports `1.13.0.dev1` — the exact string the published-image strategy
# expects, so enforcement cannot fail a correctly placed clone over a formatting
# difference. Set to 0 to diagnose against a deliberately mismatched target.
REQUIRE_TARGET_VERSION="${REQUIRE_TARGET_VERSION:-1}"
# A target DECLARED by the caller instead of resolved from upstream's nightly: the
# on-demand run builds an image from one commit of a branch and says which commit, and
# which version that commit's pyproject.toml carries. Resolving the nightly for such a
# run compares it with the wrong thing — the branch is not what the CI is testing today.
#
# Declared means checked, not trusted. The image must be LOCAL (it is never pulled: a
# locally built reference exists in no registry, and pulling a same-named one would
# serve something else), its `org.langflow.sha` label must equal TARGET_DECLARED_SHA
# before anything starts, and the version it serves is compared EXACTLY with
# TARGET_DECLARED_VERSION under the `declared` strategy — fatal under
# REQUIRE_TARGET_VERSION like any other mismatch. TARGET_DECLARED_REF is the branch the
# SHA was resolved from; it is carried into the metadata and never checked out.
#
# Three forms, and nothing in between. An IMAGE built from a commit declares the commit,
# the version, and optionally the branch. A PUBLISHED DISTRIBUTION (TARGET_KIND=source
# with LANGFLOW_SRC_RUN_CMD, the on-demand run's `langflow==<version>`) declares the
# version alone: it has no commit, so the version it serves, compared exactly, is the
# whole check -- and the caller's installer has already refused a venv whose langflow
# and langflow-base are not that version. A PUBLISHED IMAGE (TARGET_KIND=image, the
# on-demand run's `langflowai/langflow:<version>`) declares the version alone too: its
# labels name the base image's commit, never Langflow's (#2270), so it is named by its
# DIGEST instead, which no push to the tag can change: used as it is when it is on the
# machine, pulled by that digest when it is not. A
# source CLONE declares nothing: the preparer verifies its commit, and a declaration
# there would be a claim nothing here checks.
TARGET_DECLARED_SHA="${TARGET_DECLARED_SHA:-}"
TARGET_DECLARED_VERSION="${TARGET_DECLARED_VERSION:-}"
TARGET_DECLARED_REF="${TARGET_DECLARED_REF:-}"
# The provider, and optionally the model, the agent specs run against, DECLARED instead
# of the weekday rotation (scripts/select-daily-model-target.mjs --provider/--model).
# No fallback: a declared provider that collect-models did not probe active, or a model
# that provider does not expose, fails the shard and the verdict says why. The rotation
# advances past a dry key because losing the day costs more; a run someone asked to use
# anthropic that quietly used openai answers a question nobody asked.
DECLARED_MODEL_PROVIDER="${DECLARED_MODEL_PROVIDER:-}"
DECLARED_MODEL_ID="${DECLARED_MODEL_ID:-}"
# Areas that NARROW the run: @stable AND one of these (space-separated tags, e.g.
# "@mcp @api"). Empty, the default, is the whole @stable, exactly as before. A run
# aimed at what a change touched: a PR on the MCP server runs @stable's MCP tests. The
# filter is composed by scripts/build-grep-filter.mjs, as the Actions lane composes its
# own (#1275): an alternation spliced in by hand narrowed a release run unnoticed. The
# lane tags (@destructive, @enterprise, @serving, @instance-migration, @background-worker) need an environment of their own and
# are refused here; @stable is the base, not an area.
STABLE_AREAS="${STABLE_AREAS:-}"
# Composed in phase_prep from STABLE_AREAS; @stable alone until then, so a shard never
# runs with an empty --grep.
STABLE_GREP="@stable"
# Whether the run OBEYS the resolution instead of only reporting it. Reporting was
# step 16's first half and was deliberately not fatal: failing at 08:00 over a clone
# somebody had to move by hand threw away a day of data. This is the second half —
# the run moves the clone itself, through scripts/prepare-target-source.sh, before
# anything starts. That script is a no-op when the clone is already on the commit and
# its build is stamped with it, so the cost lands only on the days the resolution
# moves; with a nightly image, that is most days.
#
# An image or provisioned target has no clone to place, so its default is 0, and asking
# for 1 with it is refused in preflight: the preparer would rebuild a tree that is not
# going to serve.
# Tests, not a `case`: bash 3.2 (macOS) reads a case pattern's `)` inside `$( )` as the
# end of the substitution, which broke the whole script there for every kind (#2640 review).
PREPARE_TARGET="${PREPARE_TARGET:-$({ [ "$TARGET_KIND" = "image" ] || [ "$TARGET_KIND" = "provisioned" ]; } && echo 0 || echo 1)}"
# Move the clone but do not build. Not a normal setting: the starter refuses a build
# that does not belong to HEAD, so this ends the run early ON PURPOSE. It exists to
# measure what a rebuild would cost, and to move a clone whose build is being done
# by hand elsewhere.
PREPARE_TARGET_SKIP_BUILD="${PREPARE_TARGET_SKIP_BUILD:-0}"
# Forwarded to the preparer, which refuses a clone carrying somebody's uncommitted
# work. Exposed here because without it the only way past one stray file on a shared
# VM is PREPARE_TARGET=0, which switches the whole placement off to get past it.
PREPARE_TARGET_ALLOW_DIRTY="${PREPARE_TARGET_ALLOW_DIRTY:-0}"
# The stamp is only demanded when this run is the thing that wrote it. A clone
# prepared by hand carries no stamp, and refusing it there would break the one
# workflow that has to keep working while this is being adopted.
#
# This is the INTENT. What is actually demanded is decided in phase_preflight from
# what the preparation step really DID — see stamp_demand_for_plan(). The two differ
# whenever the resolution could not name a commit: demanding the stamp there fails
# the start with "no build stamp" over a cause that belonged to the resolver, which
# sends the operator to the wrong machine.
STAMP_REQUIRED="$([ "${PREPARE_TARGET}" = "1" ] && [ "${PREPARE_TARGET_SKIP_BUILD}" != "1" ] && echo 1 || echo 0)"

MIN_FREE_GB="${MIN_FREE_GB:-20}"
DRY_RUN="${DRY_RUN:-0}"
KEEP_BACKENDS="${KEEP_BACKENDS:-0}"

# `uv` lives in ~/.local/bin and cron does not load it: in a non-interactive shell
# `command -v uv` fails, and the Langflow starter needs it to build the source clone.
# Exported because the starters run through ssh, which starts another non-interactive
# shell on the far side — that one is handled explicitly at the call sites.
#
# The home directory is RESOLVED rather than read from `$HOME` (#1715): cron sets HOME
# and systemd does not for a system service, so under `set -u` the bare `$HOME` here
# ended the run before preflight. Tilde expansion falls back to the passwd entry only
# when HOME is truly unset, hence the subshell; `${HOME:-~}` yields a literal `~`. HOME
# itself is left alone, because the ledger below deliberately refuses to guess a path
# when it is missing: a scheduled run with no HOME, and neither XDG_STATE_HOME nor
# LEDGER_DIR, gets past this line and is then refused there, by name, with the way out. With no passwd entry either (an arbitrary
# container UID), bash 5.2 answers `/`, measured; that is not a home, and neither is
# anything relative, so nothing is prepended and preflight's uv check says what is
# missing.
USER_HOME="${HOME:-$(unset HOME; printf '%s' ~)}"
case "$USER_HOME" in
  /) ;;
  /*) export PATH="$USER_HOME/.local/bin:$PATH" ;;
esac

# No browser platform override by default (#2167). Playwright 1.58.2 did not know
# Ubuntu 26.04 and refused to install browsers there, so this script forced
# `ubuntu24.04-x64` (the migration's divergence list, entry 1). 1.65.1 lists 26.04
# itself, so these machines now install the native build. The variable is left alone
# rather than cleared: an operator who needs the old build back sets it, with the
# architecture suffix (`ubuntu24.04-x64` — without `-x64` it matches no descriptor and
# silently does nothing), in the unit's environment, and it passes through untouched.

# ---------------------------------------------------------------------------
# THE DAILY'S SERVICE ENVIRONMENT, MIRRORED
# ---------------------------------------------------------------------------
# daily-stable.yml configures the instance under test through its service `env:` block.
# Everything there that is right for ANY local instance already lives in the starters;
# what is chosen FOR THIS LANE belongs here, in the file whose declared job is
# mirroring that workflow. The split is not a preference: the starters' env blocks are
# asserted identical to start-langflow-pip.sh's precisely so a spec cannot tell which
# starter brought its instance up, and a lane-specific value written there would either
# break that assertion or defeat its purpose (#1716's relocation).
#
# How these actually arrive, stated precisely because the first draft of this comment
# was wrong and the error was load-bearing. Each is passed as a `VAR=value` prefix on
# the remote `bash -s`, which puts it in THAT shell's environment, and the starter
# inherits it. The starter does not need to name them — but if it DOES name one with a
# literal, its own `uv run` prefix assignment REPLACES the inherited value for that name
# instead of adding to it, and what this file sends never reaches the server. Nothing
# turns red when that happens: it is the silent half of #1717, one layer down. So the
# rule is checked rather than trusted — scripts/check-vm-env-parity.mjs refuses a
# mirrored name that start-langflow-source.sh's launch block sets to anything other than
# `${NAME:-…}`, which is the shape that lets the caller's value win.
#
# Every value is overridable, and an override is how a MACHINE records a measured
# exception — the qa VM overrides tracing while #1720 is open, with the reason written
# beside it. What is pinned here is the DEFAULT: scripts/check-vm-env-parity.mjs fails
# when the workflow gains a service variable this file neither carries nor classifies,
# and run-e2e.test.mjs reads each default OUT OF the workflow instead of out of a copy,
# so a value changed there cannot leave this one behind (#1717).

# Rejecting a value that is neither `true` nor `false` instead of passing it through:
# these flags read anything that is not "true" as false, so `0`, `FALSE` or a value
# carrying a space would go in silently and invert the setting with nothing said —
# #1714's failure class, arriving through the caller rather than through a file.
require_bool() {
  case "$2" in
    true | false) ;;
    *) echo "$1 must be exactly 'true' or 'false', got: '$2'" >&2; exit 1 ;;
  esac
}

# The same guard for this script's own 0/1 switches. The rule is which DIRECTION a typo
# falls in: a typo'd CREATE_ISSUE=yes leaves that switch OFF, which is the safe
# direction, while a typo'd KEEP_LEDGER=yes walks past the `die` that exists precisely
# because a scheduled run keeping no series is indistinguishable, months later, from a
# machine that was down — it lands in the `else` and says so in a log line nobody reads.
#
# The same rule selects six more (#1725): DRY_RUN (a typo'd `yes` runs the whole suite
# on the target instead of stopping after the partition), REQUIRE_TARGET_VERSION
# (enforcement silently off, on a flag whose own error text argues an unperformed check
# is not a weaker guarantee but none), CHECK_TARGET_VERSION (the resolution is skipped,
# the clone is not placed, and under REQUIRE_TARGET_VERSION the run fails only at the
# verdict, after the whole suite), PREPARE_TARGET (the clone is not placed, and
# STAMP_REQUIRED follows it off, so the starter stops demanding the stamp),
# CHECK_ISSUE_CREDENTIAL (a refused credential no longer stops the run, which then
# spends the suite on a verdict whose umbrella cannot open, #1950), and LANGFLOW_TUNNEL
# (against a remote target, the missing-listener refusal is skipped and the ten
# clipboard specs fail for a reason that is not the product).
require_flag() {
  case "$2" in
    0 | 1) ;;
    *) echo "$1 must be exactly '0' or '1', got: '$2'" >&2; exit 1 ;;
  esac
}

# Validated here rather than beside the assignments, which run before this function
# exists.
require_flag KEEP_LEDGER "$KEEP_LEDGER"
require_flag HISTORY_TO_SOURCE "$HISTORY_TO_SOURCE"
require_flag USE_LEDGER_DURATIONS "$USE_LEDGER_DURATIONS"
require_flag DRY_RUN "$DRY_RUN"
require_flag REQUIRE_TARGET_VERSION "$REQUIRE_TARGET_VERSION"
require_flag CHECK_TARGET_VERSION "$CHECK_TARGET_VERSION"

# E2E_LANES: only names the lane table knows, and only where the lane can run. Refused
# up front, before any backend: a typo would otherwise drop a lane in silence, which is
# the run reporting green over tests it never ran (#1012).
check_lanes() {
  local lane
  # Renamed to LANE_PORT in #2574; an old export would otherwise be ignored in silence.
  [ -z "${SERVING_PORT:-}" ] || { echo "SERVING_PORT is now LANE_PORT (it serves every lane with variants); set LANE_PORT=$SERVING_PORT instead" >&2; exit 1; }
  for lane in $E2E_LANES; do
    case "$lane" in
      destructive) ;;
      serving | background)
        # The variants are instance environment handed to the starter (and, for the
        # background worker, a second process on the instance's own state); the image
        # starter forwards neither, so an image run would serve the wrong configuration
        # and every spec would throw. Refused rather than half-run.
        [ "$TARGET_KIND" = "source" ] \
          || { echo "E2E_LANES names $lane, which runs only on a source target (TARGET_KIND=$TARGET_KIND)" >&2; exit 1; }
        case "$LANE_PORT" in '' | *[!0-9]*) echo "LANE_PORT must be a port number, got: '$LANE_PORT'" >&2; exit 1 ;; esac
        if [ "$LANE_PORT" -ge "$BASE_PORT" ] && [ "$LANE_PORT" -lt $((BASE_PORT + SHARDS)) ]; then
          echo "LANE_PORT=$LANE_PORT is one of the shards' ports ($BASE_PORT..$((BASE_PORT + SHARDS - 1)))" >&2; exit 1
        fi
        if [ "$lane" = background ]; then
          # The worker is started by a session that returns once it registers, and a
          # remote process dies with its ssh session (difference 2 above): only a
          # local target keeps it. The VM daily is local.
          [ "$TARGET_IS_LOCAL" = "1" ] \
            || { echo "E2E_LANES names background, which runs only on a local target (TARGET_SSH=local): a remote worker would die with its ssh session" >&2; exit 1; }
          # scripts/start-langflow-worker.sh derives the worker's command from the one
          # that serves the instance; a clone served by `uv run` has none to derive.
          case "${LANGFLOW_SRC_RUN_CMD:-}" in
            *" run") ;;
            *) echo "E2E_LANES names background, which needs LANGFLOW_SRC_RUN_CMD ending in ' run' (the worker's command is derived from it), got: '${LANGFLOW_SRC_RUN_CMD:-}'" >&2; exit 1 ;;
          esac
        fi
        ;;
      *) echo "E2E_LANES may name destructive, serving and background, got: '$lane'" >&2; exit 1 ;;
    esac
  done
  return 0
}
check_lanes
require_flag PREPARE_TARGET "$PREPARE_TARGET"
require_flag CHECK_ISSUE_CREDENTIAL "$CHECK_ISSUE_CREDENTIAL"
require_flag LANGFLOW_TUNNEL "$LANGFLOW_TUNNEL"
require_flag REQUIRE_PROVIDER_KEYS "$REQUIRE_PROVIDER_KEYS"

# Tracing ON, because daily-stable.yml runs with it on and the traces/observability
# specs assert against a traced instance. Both starters default it OFF — right for a
# developer's own instance, wrong for the lane that has to match CI. Measured, not
# assumed: on 2026-09-04 nine @stable specs failed on the VM while the same day's
# Actions daily was green, for no reason other than this variable (#1714).
LANGFLOW_DEACTIVATE_TRACING="${LANGFLOW_DEACTIVATE_TRACING:-false}"
require_bool LANGFLOW_DEACTIVATE_TRACING "$LANGFLOW_DEACTIVATE_TRACING"

# Caps what ONE wedge costs (#1048). The value is a heartbeat watchdog on the event
# loop, not a per-request deadline, and a wedged worker never recovers on its own. Not
# a starter default: 120 is chosen for THIS lane's load, and a developer's instance has
# no reason to inherit it. Read daily-stable.yml's comment before changing it — it
# records why the product's own docs argue for the opposite and are wrong.
LANGFLOW_WORKER_TIMEOUT="${LANGFLOW_WORKER_TIMEOUT:-120}"
case "$LANGFLOW_WORKER_TIMEOUT" in
  '' | *[!0-9]*) echo "LANGFLOW_WORKER_TIMEOUT must be a positive integer of seconds, got: '$LANGFLOW_WORKER_TIMEOUT'" >&2; exit 1 ;;
esac
[ "$LANGFLOW_WORKER_TIMEOUT" -gt 0 ] || { echo "LANGFLOW_WORKER_TIMEOUT must be greater than zero." >&2; exit 1; }

# The workflow sets this to OVERRIDE a default the nightly image bakes in (`false`, a
# security default). A source instance bakes in nothing, so the two lanes agree today
# for DIFFERENT REASONS — measured on 2026-09-04, the custom-component specs pass 8/8
# on the VM without it. Mirrored anyway, and that is exactly #1717's point: latent
# agreement is the half of this class no run can report, because the day the product
# default moves, only one lane notices.
LANGFLOW_ALLOW_CUSTOM_COMPONENTS="${LANGFLOW_ALLOW_CUSTOM_COMPONENTS:-true}"
require_bool LANGFLOW_ALLOW_CUSTOM_COMPONENTS "$LANGFLOW_ALLOW_CUSTOM_COMPONENTS"

# `foreign_keys: ON`. The dict replaces the product default wholesale, so the default
# pragmas are repeated here rather than merged. This is the SILENT half of #1717: with
# SQLite foreign keys off, a cascade/orphan defect (upstream #13955, the span -> trace
# FK) leaves the raw DELETE "succeeding" with orphaned rows, so traces-delete-cascade
# passes on the VM and fails on Actions. This lane's entire product is the comparison
# between those two verdicts, so this one cannot be found by running anything: it
# produces agreement, not failure.
DEFAULT_SQLITE_PRAGMAS='{"synchronous": "NORMAL", "journal_mode": "WAL", "busy_timeout": 30000, "foreign_keys": "ON"}'
LANGFLOW_SQLITE_PRAGMAS="${LANGFLOW_SQLITE_PRAGMAS:-$DEFAULT_SQLITE_PRAGMAS}"
# Parseability, not content. Malformed JSON is never intentional and Langflow falls
# back to its own defaults without saying so — this variable's failure mode arriving
# through the caller. WHICH pragmas are set stays the operator's call, for the same
# reason the tracing override is: a machine may need a measured exception, and it
# records the reason where it makes it.
node -e 'const v=process.argv[1];let p;try{p=JSON.parse(v)}catch(e){console.error("LANGFLOW_SQLITE_PRAGMAS is not valid JSON ("+e.message+"): "+v);process.exit(1)}if(p===null||typeof p!=="object"||Array.isArray(p)){console.error("LANGFLOW_SQLITE_PRAGMAS must be a JSON object, got: "+v);process.exit(1)}' \
  "$LANGFLOW_SQLITE_PRAGMAS"

# The names above, in ONE place. Two things read this list: mirrored_target_env(),
# which composes the remote environment out of it, and phase_merge, which records what
# each of them was actually set to. One list rather than two enumerations with a
# guard between them — a guard would report the drift, and not having the drift is
# better than reporting it. Adding a variable here is what carries it AND what records
# it; there is no way to do one without the other.
#
# scripts/lib/vm-env-parity.mjs reads this list to answer "does the orchestrator carry
# it", and pins that the function below still composes FROM it — so the list cannot
# become a name nothing consumes, which is the failure that reading the function body
# was protecting against.
MIRRORED_TARGET_VARS="LANGFLOW_DEACTIVATE_TRACING LANGFLOW_WORKER_TIMEOUT LANGFLOW_ALLOW_CUSTOM_COMPONENTS LANGFLOW_SQLITE_PRAGMAS"

# ---------------------------------------------------------------------------
# UTILITIES
# ---------------------------------------------------------------------------

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m::warning:: %s\033[0m\n' "$*" >&2; }
err()  { printf '\033[1;31m::error:: %s\033[0m\n' "$*" >&2; }
die()  { err "$*"; exit 1; }

# ssh joins its arguments with spaces and hands ONE string to a shell on the other side,
# and it forwards NO environment: what the other side sees is what the command string
# states, plus whatever that machine's own profile sets. `run_on_target_locally` is that
# same contract without a network, and stdin still flows through it, which is what every
# `target_ssh "… bash -s" < scripts/x.sh` call site here depends on.
#
# The blank slate is the load-bearing half, not a detail (#1935). A local child inherits
# the caller's environment, and this caller has the provider keys in it: measured on the
# QA VM, a backend started without this saw thirteen of them, including OPENAI_API_KEY and
# AZURE_AI_FOUNDRY_ENDPOINT. A backend holding keys reports providers as configured and
# catalogs as live, which is a state four @stable specs exist to prove does NOT happen —
# so the lane reported four product regressions that were its own environment. Unsetting
# the names we know would be a denylist, and the next key added to the machine's secrets
# file would leak past it.
run_on_target_locally() {
  # A login shell so the machine's own profile applies, as it does over ssh; HOME and TERM
  # because a login shell needs them and ssh's side has them too.
  env -i HOME="$USER_HOME" TERM="${TERM:-dumb}" bash -lc "$*"
}

# shellcheck disable=SC2086
target_ssh() {
  if [ "$TARGET_IS_LOCAL" = "1" ]; then
    run_on_target_locally "$*"
  else
    ssh -o BatchMode=yes -o ConnectTimeout=15 $TARGET_SSH_OPTS "$TARGET_SSH" "$@"
  fi
}

# Shell-quote a value for the shell on the OTHER side of ssh. ssh joins its arguments
# with spaces and hands ONE string to a shell over there, so anything unquoted is
# re-split on arrival. Every mirrored value used to be a bare word and survived that;
# LANGFLOW_SQLITE_PRAGMAS is a JSON object, and unquoted it would set the variable to
# `{"synchronous":` and feed the remaining five words to `bash -s` as arguments.
# Single quotes, closed and reopened around each embedded one (`'\''`) — the POSIX
# form, so it does not depend on the login shell ssh happens to start over there, and
# it stays readable in a log. `printf %q` round-trips too, but its output is
# bash-specific and unreadable at a glance.
#
# Written with sed rather than `${1//\'/…}` because the parameter-expansion form is
# what the first version used and it was WRONG: inside double quotes the backslashes
# are consumed twice, and it produced `'it\'\\'\'s'`, which does not parse at all. No
# mirrored value carries a quote today — this would arrive the day someone overrides
# one from a wrapper, and the failure would be a syntax error in a remote command
# nobody ever printed.
shq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# The environment the target's shell must carry for its instance to match the one
# daily-stable.yml's service brings up — see THE DAILY'S SERVICE ENVIRONMENT above for
# why each value lives here and not in the starter.
#
# A function rather than a string spelled into the ssh line, so the unit tests can read
# exactly what would be sent, quoting included, without a machine to send it to. The
# trailing space is part of the contract: the caller concatenates.
mirrored_target_env() {
  local name
  # shellcheck disable=SC2086  # deliberate word splitting: the list holds names, never values
  for name in $MIRRORED_TARGET_VARS; do
    # Indirection rather than four literal lines, so this function and the run's
    # metadata read the same list. Every name is set unconditionally above, so `set -u`
    # has nothing to trip on.
    printf '%s=%s ' "$name" "$(shq "${!name}")"
  done
}

# The command that SERVES the target, forwarded to the starter on every run.
#
# The starter has accepted LANGFLOW_SRC_RUN_CMD since #1658 — it is how a machine
# without uv, or a run against the PUBLISHED distribution rather than the clone, is
# served — but the remote environment above is composed from a fixed list, so an
# override exported on the qa wrapper never crossed the ssh boundary. The knob existed
# on one side of the connection and not the other.
#
# Why the lane needs it, measured rather than supposed: on 2026-09-10 the published
# distribution served the traces family with tracing ON, 23 of 23 and no gunicorn
# WORKER TIMEOUT, where the source clone wedges under the same selection on the same
# machine — 7, 8 and 9 failures across the three attribution runs of #1720.
#
# Sent UNCONDITIONALLY, including empty, for the reason mirrored_target_env sends its
# four the same way: a value that crosses only sometimes cannot be recorded as the one
# in force, and run-metadata.json records this one. The starter tests it with
# `-n "${VAR:-}"`, so an empty assignment is indistinguishable from no assignment on
# the far side — unconditional forwarding is therefore free, and it gives the field the
# same standing the mirrored four have: what this side holds is what the starter reads,
# unless the target's own profile re-exports it. Same standing, same residual.
#
# The SYNC command is deliberately NOT forwarded, and that is a decision rather than an
# omission. The starter reads it as `${VAR-default}` on purpose, so empty-but-SET means
# "skip `uv sync --frozen` entirely" — and a caller cannot express "unset" through a
# workflow `env:` block, where an absent input arrives as empty-but-set. Forwarding it
# would put a silent skip of the dependency reconciliation one typo away, to serve a
# knob nothing in this repository sets today.
#
# LANGFLOW_SRC_FRONTEND_DIR travels with it, and without it the run command does not
# actually reach the state it was added for. The starter refuses to serve a clone with
# no built UI — a backend answering /health_check while every browser spec dies at page
# load is the failure it exists to prevent — and it looks for those assets under the
# CLONE. A published distribution ships its own built frontend inside the package, so
# the two knobs are one decision: name the command that serves and the assets it serves.
# Forwarded the same way and for the same reason, and just as safely: the starter reads
# it as `${VAR:-default}`, so empty falls back to the clone's path.
target_cmd_env() {
  printf 'LANGFLOW_SRC_RUN_CMD=%s ' "$(shq "${LANGFLOW_SRC_RUN_CMD:-}")"
  printf 'LANGFLOW_SRC_FRONTEND_DIR=%s ' "$(shq "${LANGFLOW_SRC_FRONTEND_DIR:-}")"
}

# The starter and the stopper for TARGET_KIND, as paths relative to the repository.
# Every start and every stop goes through these, so the two kinds cannot be mixed — an
# image run whose cleanup still called the source stopper would leave four containers
# running, and the stopper would report "nothing to stop" while it did.
backend_starter() {
  case "$TARGET_KIND" in
    image) echo scripts/start-langflow-docker.sh ;;
    provisioned) echo scripts/start-langflow-provisioned.sh ;;
    *) echo scripts/start-langflow-source.sh ;;
  esac
}
backend_stopper() {
  case "$TARGET_KIND" in
    image) echo scripts/stop-langflow-docker.sh ;;
    provisioned) echo scripts/stop-langflow-provisioned.sh ;;
    *) echo scripts/stop-langflow-source.sh ;;
  esac
}

# One container per port, under a name that depends on the port alone. Stable ACROSS
# runs on purpose: phase_hygiene clears what a killed run left behind by stopping each
# port's name, which a run-scoped name would never match. The prefix is not the
# starter's documented default, so a developer's `langflow-e2e-runner` on the same
# machine is never touched.
backend_container_name() { printf 'langflow-e2e-lane-%s' "$1"; }

# What a stop needs to find this port's backend. A provisioned stop is the hook's, so it
# needs the hook: without it, cleanup and hygiene would stop nothing and say so quietly.
backend_stop_env() {
  printf 'LANGFLOW_PORT=%s' "$1"
  [ "$TARGET_KIND" = "image" ] && printf ' LANGFLOW_CONTAINER_NAME=%s' "$(backend_container_name "$1")"
  [ "$TARGET_KIND" = "provisioned" ] && printf ' LANGFLOW_PROVISION_HOOK=%s' "$(shq "$LANGFLOW_PROVISION_HOOK")"
  return 0
}

# The image target's own launch variables; empty for a source target.
#
# Published on loopback only: the probe and Playwright are on this machine, and the
# instance logs in automatically as a superuser. On the QA VM the default publish
# answered on the machine's private address (#2085). The readiness budget is this
# run's, so the starter does not fail a cold start before the probe loop below would.
#
# A provisioned launch carries the image, the hook and the budget: the hook decides where
# the backend runs and how it is published, so the container name and the bind are not
# the run's to send.
target_image_env() {
  if [ "$TARGET_KIND" = "provisioned" ]; then
    printf 'LANGFLOW_IMAGE=%s ' "$(shq "${LANGFLOW_IMAGE:-}")"
    printf 'LANGFLOW_PROVISION_HOOK=%s ' "$(shq "$LANGFLOW_PROVISION_HOOK")"
    printf 'LANGFLOW_READY_TIMEOUT_S=%s ' "$BACKEND_START_TIMEOUT_S"
    return 0
  fi
  [ "$TARGET_KIND" = "image" ] || return 0
  printf 'LANGFLOW_IMAGE=%s ' "$(shq "${LANGFLOW_IMAGE:-}")"
  printf 'LANGFLOW_CONTAINER_NAME=%s ' "$(backend_container_name "$1")"
  printf 'LANGFLOW_BIND_HOST=127.0.0.1 '
  printf 'LANGFLOW_READY_TIMEOUT_S=%s ' "$BACKEND_START_TIMEOUT_S"
  # Only when the caller set it: unset, docker writes /etc/hosts as it always did.
  [ -z "${LANGFLOW_HOSTS_FILE:-}" ] || printf 'LANGFLOW_HOSTS_FILE=%s ' "$(shq "$LANGFLOW_HOSTS_FILE")"
}

# The artifact that ran, as the payload and the history row name it. ONE expression for
# both, so the comparator and the platform cannot disagree about which build a row is.
# Since #2088 the history row carries it too, so VM+wheel and VM+image rows are told
# apart by what they say rather than by which ledger they sit in.
#
# The KIND decides, not whether LANGFLOW_IMAGE happens to be set. For an image run it
# is the reference that was pulled and served; for a source run it is the published
# distribution, even with LANGFLOW_IMAGE inherited — a shadow's wrapper exports it, and
# an official run started from the same shell would otherwise record the image it never
# pulled (#2089 review). The caller override this used to honour was for "the Actions
# lane", which does not run this script: daily-stable.yml builds its payload itself.
target_artifact() {
  if [ "$TARGET_KIND" = "image" ] || [ "$TARGET_KIND" = "provisioned" ]; then
    printf '%s' "${LANGFLOW_IMAGE:-}"
  else
    printf '%s' "pypi:langflow==${LANGFLOW_VERSION:-}"
  fi
}

# The revision this clone's suite ran from, for the history row AND the platform
# record: one expression, so the two cannot name different suites (#2203). Empty
# when the clone cannot answer — the payload then omits the field, never guesses.
suite_revision() {
  git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || true
}

# TARGET_KIND, and the image target's preconditions, refused together and before
# anything runs. Split out so it is testable without docker.
check_target_kind() {
  case "$TARGET_KIND" in
    source) return 0 ;;
    image | provisioned) ;;
    *) die "TARGET_KIND must be 'source', 'image' or 'provisioned', got: '$TARGET_KIND'." ;;
  esac
  [ "$TARGET_IS_LOCAL" = "1" ] || die "TARGET_KIND=$TARGET_KIND needs TARGET_SSH=local — the remote path holds one ssh session per shard, and nothing about a backend it does not start itself on a remote target has been measured."
  [ -n "${LANGFLOW_IMAGE:-}" ] || die "TARGET_KIND=$TARGET_KIND needs LANGFLOW_IMAGE, an exact reference such as langflowai/langflow-nightly:1.13.0.dev26. There is no default: the image IS what this lane measures."
  case "$LANGFLOW_IMAGE" in
    *[!A-Za-z0-9._/:@-]*) die "LANGFLOW_IMAGE has characters an image reference cannot: '$LANGFLOW_IMAGE'." ;;
    *:latest) die "LANGFLOW_IMAGE is a moving tag ('$LANGFLOW_IMAGE'). Name the version: a comparison needs to know which build ran, and \`latest\` can move between the pull and the start." ;;
  esac
  case "${LANGFLOW_IMAGE##*/}" in
    *:* | *@*) ;;
    *) die "LANGFLOW_IMAGE has no tag or digest ('$LANGFLOW_IMAGE'), which docker reads as latest. Name the version." ;;
  esac
  [ "$PREPARE_TARGET" = "1" ] && die "TARGET_KIND=$TARGET_KIND with PREPARE_TARGET=1: the preparer would place and rebuild a clone that is not going to serve. Leave PREPARE_TARGET unset (it defaults to 0 for this kind) or set it to 0."
  [ -n "${LANGFLOW_SRC_RUN_CMD:-}" ] && die "TARGET_KIND=$TARGET_KIND with LANGFLOW_SRC_RUN_CMD set: two artifacts are named and only one would serve. Unset LANGFLOW_SRC_RUN_CMD."
  [ "$TARGET_KIND" = "image" ] && return 0
  # The hook IS the backend: every start and every stop runs it, so a wrong path would
  # surface as four shard timeouts and a cleanup that stopped nothing.
  case "$LANGFLOW_PROVISION_HOOK" in
    "") die "TARGET_KIND=provisioned needs LANGFLOW_PROVISION_HOOK, the executable that brings up and takes down each shard's backend. It is the environment's, never this repository's." ;;
    /*) ;;
    *) die "LANGFLOW_PROVISION_HOOK must be an absolute path, got: '$LANGFLOW_PROVISION_HOOK'. The starter runs in a blank login shell, where a relative path or a PATH lookup names something else." ;;
  esac
  [ -f "$LANGFLOW_PROVISION_HOOK" ] && [ -x "$LANGFLOW_PROVISION_HOOK" ] \
    || die "LANGFLOW_PROVISION_HOOK is not an executable file: '$LANGFLOW_PROVISION_HOOK'."
  # Nothing on this path can check a declaration yet: no image label is read and no
  # digest is pinned, so a declared target would be a claim the verdict cannot back.
  target_is_declared && die "TARGET_KIND=provisioned with a declared target (TARGET_DECLARED_*): nothing on this path checks a declaration yet. Drop it; the served version is still read from every shard."
  return 0
}

# A declared target (TARGET_DECLARED_*), refused before anything runs when it cannot be
# checked. Split out, like check_target_kind, so every refusal is testable without docker.
# Nothing declared is the daily and the shadow, and returns at once.
check_declared_target() {
  target_is_declared || return 0
  [ "$CHECK_TARGET_VERSION" = "1" ] || die "a declared target with CHECK_TARGET_VERSION=0: the declaration is exactly what this run exists to check. Drop the declaration, or the override."
  if [ "$TARGET_KIND" != "image" ]; then
    [ -n "${LANGFLOW_SRC_RUN_CMD:-}" ] || die "a declared target needs TARGET_KIND=image, or a published distribution (LANGFLOW_SRC_RUN_CMD). A source clone has its commit verified by the preparer, so a declaration there is a claim this run cannot check."
    [ "$PREPARE_TARGET" = "0" ] || die "a declared published distribution with PREPARE_TARGET=1: the preparer would place and rebuild a clone that is not going to serve. Set PREPARE_TARGET=0."
    [ -z "$TARGET_DECLARED_SHA" ] || die "a declared published distribution has no commit, so TARGET_DECLARED_SHA names something this run cannot check. Declare the version alone."
    [ -z "$TARGET_DECLARED_REF" ] || die "a declared published distribution has no branch, so TARGET_DECLARED_REF names something this run cannot check. Declare the version alone."
    [ -n "$TARGET_DECLARED_VERSION" ] || die "a declared published distribution needs TARGET_DECLARED_VERSION, the version the venv holds."
    [[ "$TARGET_DECLARED_VERSION" =~ ^[0-9A-Za-z.+!-]+$ ]] || die "TARGET_DECLARED_VERSION has characters a version cannot: '$TARGET_DECLARED_VERSION'."
    return 0
  fi
  if [ -z "$TARGET_DECLARED_SHA" ] && [ -z "$TARGET_DECLARED_REF" ] && [[ "${LANGFLOW_IMAGE:-}" =~ @sha256:[0-9a-f]{64}$ ]]; then
    # A published image: its version, and the digest LANGFLOW_IMAGE pins it by.
    [ -n "$TARGET_DECLARED_VERSION" ] || die "a declared published image needs TARGET_DECLARED_VERSION, the version its tag names."
    [[ "$TARGET_DECLARED_VERSION" =~ ^[0-9A-Za-z.+!-]+$ ]] || die "TARGET_DECLARED_VERSION has characters a version cannot: '$TARGET_DECLARED_VERSION'."
    return 0
  fi
  [ -n "$TARGET_DECLARED_SHA" ] || die "a declared target needs TARGET_DECLARED_SHA, the commit the image was built from; or, for a published image, the version alone with LANGFLOW_IMAGE named by its digest (<repo>@sha256:<64 hex>), which no push to a tag can change. TARGET_DECLARED_VERSION or TARGET_DECLARED_REF alone names no build."
  [[ "$TARGET_DECLARED_SHA" =~ ^[0-9a-f]{40}$ ]] || die "TARGET_DECLARED_SHA must be a full 40-character lowercase commit, got: '$TARGET_DECLARED_SHA'. A short one can match more than one commit."
  [ -n "$TARGET_DECLARED_VERSION" ] || die "a declared target needs TARGET_DECLARED_VERSION, the version in that commit's pyproject.toml: the commit is checked against the image's label, the version against what the instance reports, and neither check stands in for the other."
  [[ "$TARGET_DECLARED_VERSION" =~ ^[0-9A-Za-z.+!-]+$ ]] || die "TARGET_DECLARED_VERSION has characters a version cannot: '$TARGET_DECLARED_VERSION'."
  if [ -n "$TARGET_DECLARED_REF" ]; then
    [[ "$TARGET_DECLARED_REF" =~ ^[A-Za-z0-9._/-]+$ ]] || die "TARGET_DECLARED_REF has characters a branch name cannot: '$TARGET_DECLARED_REF'."
  fi
  return 0
}

# Which declared form this run checks: built-image, published-image or
# published-distribution; '' when nothing is declared. After check_declared_target.
declared_form() {
  target_is_declared || return 0
  if [ "$TARGET_KIND" != "image" ]; then echo published-distribution
  elif [ -n "$TARGET_DECLARED_SHA" ]; then echo built-image
  else echo published-image
  fi
}

# Whether the caller declared the target, in either form: anything declared at all,
# so a half declaration reaches check_declared_target's refusal instead of the nightly.
target_is_declared() {
  [ -n "${TARGET_DECLARED_SHA}${TARGET_DECLARED_VERSION}${TARGET_DECLARED_REF}" ]
}

# Whether LEDGER_DIR is the daily's own ledger, however it is spelled: resolved, so a
# trailing slash or a symlink to it is the same ledger.
ledger_is_dailys() {
  local daily="${LEDGER_HOME:+$LEDGER_HOME/langflow-e2e}"
  [ -n "$daily" ] && [ -n "$LEDGER_DIR" ] || return 1
  local a b
  a="$(cd "$LEDGER_DIR" 2>/dev/null && pwd -P || printf '%s' "${LEDGER_DIR%/}")"
  b="$(cd "$daily" 2>/dev/null && pwd -P || printf '%s' "${daily%/}")"
  [ "$a" = "$b" ]
}

# RETRIES, refused before anything runs unless empty or a small non-negative integer.
# 0 measures honestly: a test that fails once is a failure, not a flake.
check_retries() {
  [ -z "$RETRIES" ] && return 0
  [[ "$RETRIES" =~ ^[0-5]$ ]] || die "RETRIES='$RETRIES' is not 0 to 5 (empty is the config's default, $CONFIG_CI_RETRIES)."
  [ "$RETRIES" = "$CONFIG_CI_RETRIES" ] && return 0
  # Other retries change what counts as a failure: with 0, one failure is a hard one,
  # which the @stable removal and the history would read as the daily's. Only a lane
  # that publishes nothing, and keeps a ledger of its own or none, runs them.
  local sw
  for sw in CREATE_ISSUE NOTIFY_SLACK NOTIFY_SLACK_ALWAYS POST_QA_PLATFORM AUTO_REMOVE HISTORY_TO_SOURCE; do
    [ "${!sw:-0}" = "0" ] || die "RETRIES=$RETRIES with $sw=${!sw}: a run with other retries than the default publishes nothing."
  done
  if ledger_active && ledger_is_dailys; then
    die "RETRIES=$RETRIES with the daily's ledger ($LEDGER_DIR): point LEDGER_DIR at a copy, or set KEEP_LEDGER=0."
  fi
  return 0
}

# The areas (STABLE_AREAS), refused before anything runs when malformed. Whether they
# select anything is only known from the listing; see phase_prep.
check_stable_areas() {
  [ -n "$STABLE_AREAS" ] || return 0
  local tag n=0
  for tag in $STABLE_AREAS; do
    n=$((n + 1))
    [[ "$tag" =~ ^@[a-z0-9][a-z0-9-]{0,39}$ ]] || die "STABLE_AREAS has a tag that is not one: '$tag'."
    case "$tag" in
      @stable) die "STABLE_AREAS names @stable: it is the base every run keeps, not an area." ;;
      @destructive | @enterprise | @serving | @instance-migration | @background-worker) die "STABLE_AREAS names $tag, a lane tag: its tests need an environment of their own and this lane excludes them." ;;
    esac
  done
  [ "$n" -le 25 ] || die "STABLE_AREAS names $n tags; at most 25."
  # A narrowed run is a part of @stable: its history rows, durations, payload and any
  # removal would read as the whole suite's. Only a lane that publishes nothing narrows.
  local sw
  for sw in CREATE_ISSUE NOTIFY_SLACK NOTIFY_SLACK_ALWAYS POST_QA_PLATFORM AUTO_REMOVE HISTORY_TO_SOURCE; do
    [ "${!sw:-0}" = "0" ] || die "STABLE_AREAS with $sw=${!sw}: a narrowed run publishes nothing, or it would speak for the whole @stable."
  done
  # The same for the daily's own ledger: its history rows feed the rotation, the lane
  # comparison and the coverage matrix. A narrowed run keeps a ledger of its own (the
  # on-demand executor hands it a copy), or none.
  if ledger_active && ledger_is_dailys; then
    die "STABLE_AREAS with the daily's ledger ($LEDGER_DIR): point LEDGER_DIR at a copy, or set KEEP_LEDGER=0."
  fi
  return 0
}

# The shard count for a listing of $1 spec files with $2 shards asked: never more shards
# than files. An unknown count keeps the shards asked for.
shards_for_files() {
  local files="$1" shards="$2"
  if [[ "$files" =~ ^[0-9]+$ ]] && [ "$files" -ge 1 ] && [ "$files" -lt "$shards" ]; then
    echo "$files"
  else
    echo "$shards"
  fi
}

# The --grep a run uses: @stable alone, verbatim as before, or @stable AND any of the
# areas. Playwright greps the file, titles and tags joined by spaces, so an area is
# bounded by whitespace on both sides: @api selects neither @api-keys nor dev@api.io.
stable_grep() {
  if [ -z "$STABLE_AREAS" ]; then
    echo "@stable"
    return 0
  fi
  local alt
  # shellcheck disable=SC2086  # one tag per word, already checked by check_stable_areas
  alt="$(printf '%s\n' $STABLE_AREAS | sort -u | paste -sd '|' -)"
  node scripts/build-grep-filter.mjs --tag=@stable "--grep=(?<!\S)(?:${alt})(?!\S)"
}

# The declared provider and model (DECLARED_MODEL_*), refused before anything runs when
# malformed. Whether the provider is USABLE is only known after collect-models, per
# shard; see pin_model_target.
check_declared_model() {
  if [ -n "$DECLARED_MODEL_ID" ] && [ -z "$DECLARED_MODEL_PROVIDER" ]; then
    die "DECLARED_MODEL_ID needs DECLARED_MODEL_PROVIDER: a model is declared for a provider, and the catalog is read per provider."
  fi
  if [ -n "$DECLARED_MODEL_PROVIDER" ]; then
    [[ "$DECLARED_MODEL_PROVIDER" =~ ^[a-z0-9-]+$ ]] || die "DECLARED_MODEL_PROVIDER has characters a provider name cannot: '$DECLARED_MODEL_PROVIDER'."
  fi
  if [ -n "$DECLARED_MODEL_ID" ]; then
    [[ "$DECLARED_MODEL_ID" =~ ^[A-Za-z0-9._:/-]+$ ]] || die "DECLARED_MODEL_ID has characters a model id cannot: '$DECLARED_MODEL_ID'."
  fi
  return 0
}

# What the local image's `org.langflow.sha` label says about the declared commit:
# match, mismatch, or absent. docker prints `<no value>` for a label that is not there
# on some template paths and an empty string on others; both are absent, never a match.
declared_image_verdict() {
  local label="${1:-}"
  if [ -z "$label" ] || [ "$label" = "<no value>" ]; then
    echo "absent"
  elif [ "$label" = "$TARGET_DECLARED_SHA" ]; then
    echo "match"
  else
    echo "mismatch"
  fi
  return 0
}

# The declared image, checked where preflight would otherwise pull it: present on this
# machine, and labelled with the declared commit. Sets TARGET_IMAGE_LABEL_SHA for the
# metadata. Every other outcome is fatal before anything starts, because a run against
# an image built from another commit produces a verdict about the wrong thing.
verify_declared_image() {
  run_on_target_locally "docker image inspect $(shq "$LANGFLOW_IMAGE")" > /dev/null 2>&1 \
    || die "the declared target's image $LANGFLOW_IMAGE is not on this machine. A declared image is built here and never pulled; build it first."
  TARGET_IMAGE_LABEL_SHA="$(run_on_target_locally "docker image inspect --format '{{index .Config.Labels \"org.langflow.sha\"}}' $(shq "$LANGFLOW_IMAGE")" 2>/dev/null || true)"
  case "$(declared_image_verdict "$TARGET_IMAGE_LABEL_SHA")" in
    match) info "image: $LANGFLOW_IMAGE is local and labelled with the declared commit ${TARGET_DECLARED_SHA:0:10}; not pulled" ;;
    absent) die "the declared target's image $LANGFLOW_IMAGE carries no org.langflow.sha label, so nothing says which commit it was built from. Build it with --label org.langflow.sha=<commit>." ;;
    *) die "the declared target's image $LANGFLOW_IMAGE was built from ${TARGET_IMAGE_LABEL_SHA}, not from the declared ${TARGET_DECLARED_SHA}. Refusing to run: every result would describe a different commit than the one asked for." ;;
  esac
  return 0
}

# The declared target, as the expectation the rest of the run compares against. The
# same variables the upstream resolution fills, so the compare step, the verdict and the
# metadata need no second path; only the strategy name tells them this was declared.
apply_declared_target() {
  TARGET_EXPECTED_VERSION="$TARGET_DECLARED_VERSION"
  TARGET_EXPECTED_SHA="$TARGET_DECLARED_SHA"
  TARGET_EXPECTED_REF="$TARGET_DECLARED_REF"
  TARGET_EXPECTED_BRANCH="$TARGET_DECLARED_REF"
  TARGET_RESOLUTION="declared"
  return 0
}

# Pin the agent specs to one provider for this shard: the DECLARED one when there is a
# declaration, the weekday rotation otherwise. Returns 1 only for a refused declaration,
# after filing the reason where phase_verdict reads it. A rotation that fails leaves the
# lane multi-provider, as it always has: that is its fallback, and a declaration has none.
pin_model_target() {
  local idx="$1" gh_env="$2" log="$3"
  local providers_file="${4:-tests/helpers/provider-setup/data/providers.json}"
  if [ -z "$DECLARED_MODEL_PROVIDER" ]; then
    GITHUB_ENV="$gh_env" node scripts/select-daily-model-target.mjs --providers-file "$providers_file" >> "$log" 2>&1 \
      || warn "shard $idx: provider rotation failed (the lane stays multi-provider)."
    return 0
  fi
  local out rc=0 reason
  out="$(GITHUB_ENV="$gh_env" node scripts/select-daily-model-target.mjs --providers-file "$providers_file" \
      --provider "$DECLARED_MODEL_PROVIDER" ${DECLARED_MODEL_ID:+--model "$DECLARED_MODEL_ID"} 2>> "$log")" || rc=$?
  printf '%s\n' "$out" >> "$log"
  [ "$rc" = "0" ] && return 0
  reason="$(node -p "try{JSON.parse(process.argv[1]).reason||''}catch{''}" "$out" 2>/dev/null || true)"
  reason="${reason:-the selector exited $rc without a decision (see logs/shard-$idx.log)}"
  printf '%s\n' "$reason" > "$RUN_DIR/logs/shard-$idx.model-refused"
  err "shard $idx: the declared provider was refused: $reason"
  return 1
}

# The refusal a shard filed for its declared provider, if any. One line: every shard
# reads the same collect-models answer, so they refuse for the same reason.
declared_model_refusal() {
  cat "$RUN_DIR"/logs/shard-*.model-refused 2>/dev/null | head -n 1 || true
  return 0
}

# The provider and model the run's agent specs used, as one "<provider>\t<model>" line,
# from what each shard recorded (shard-N.model-target). What was DECLARED is not the
# answer: with nothing declared it is the day's rotation, which only the shards
# resolve, and its fallback moves the slot when a key is dry — so "which provider did
# this run use?" could not be answered afterwards (#2226).
#
#   every shard pinned the same target  -> that provider and model
#   no shard pinned anything            -> "all": the rotation failed, so the lane
#                                          stayed multi-provider and every active
#                                          provider ran
#   shards disagree, pinned or not      -> "mixed": no one value is true of the run;
#                                          the shards' own lines are in the metadata
#   no shard recorded one               -> nothing: none reached its pin
#
# "all" and "mixed" are no provider's name, and fit the on-demand result's provider
# shape, so the executor can report them as they are.
model_used_target() {
  local f line seen="" first=1
  for f in "$RUN_DIR"/logs/shard-*.model-target; do
    [ -f "$f" ] || continue
    line="$(head -n 1 "$f" 2>/dev/null || true)"
    # No tab is no record (an unreadable or foreign file), not "unpinned".
    [[ "$line" == *$'\t'* ]] || continue
    [ "${line%%$'\t'*}" = "" ] && line="all"$'\t'
    if [ "$first" = "1" ]; then seen="$line"; first=0
    elif [ "$line" != "$seen" ]; then seen="mixed"$'\t'; break
    fi
  done
  [ -n "$seen" ] && printf '%s\n' "$seen"
  return 0
}

# Every shard's own line, "<shard>=<provider>/<model>" joined by spaces, for the
# metadata: "mixed" says the shards disagreed, this says how.
model_targets_by_shard() {
  local f line idx out=""
  # In shard order, not glob order: shard-10 sorts before shard-2 as text. The
  # numbers alone are sorted, so nothing else in the path can split them.
  local idxs
  idxs="$(for f in "$RUN_DIR"/logs/shard-*.model-target; do
    [ -f "$f" ] || continue; f="${f##*/shard-}"; printf '%s\n' "${f%.model-target}"
  done | sort -n)"
  for idx in $idxs; do
    f="$RUN_DIR/logs/shard-$idx.model-target"
    line="$(head -n 1 "$f" 2>/dev/null || true)"
    # The same rule as model_used_target: no tab is no record, so it is not listed.
    [[ "$line" == *$'\t'* ]] || continue
    out+="${out:+ }$idx=${line%%$'\t'*}/${line#*$'\t'}"
  done
  printf '%s' "$out"
  return 0
}

# The two switches a run command silently collides with, warned about once, in the
# phase where there is still time to act.
#
# Neither collision is hypothetical, and neither announces itself as the cause:
#
#   PREPARE_TARGET=1 (the default) still checks out and REBUILDS the clone — the
#   longest thing this run does — for a tree that is not going to serve. Worse than the
#   wasted minutes, run-metadata.json then carries langflow_prepared_sha beside
#   langflow_target_run_cmd, and the prepared sha describes something nobody ran.
#
#   REQUIRE_TARGET_VERSION=1 (the default) compares the version scraped from the LIVE
#   instance against the one resolved from upstream's nightly, which moves daily. A
#   pinned distribution therefore fails the verdict on a difference the operator
#   introduced on purpose, and the message it fails with talks about authoritative
#   version checks rather than about the pin.
#
# A warning and not a `die`: both combinations are legitimate — a venv pinned to the
# resolved version passes the gate, and someone may want the clone placed anyway. What
# is not legitimate is discovering either one from a shard timeout or a red verdict.
warn_target_cmd_conflicts() {
  [ -n "${LANGFLOW_SRC_RUN_CMD:-}" ] || return 0
  if [ "${PREPARE_TARGET:-1}" = "1" ]; then
    warn "LANGFLOW_SRC_RUN_CMD is set, and PREPARE_TARGET=1: this run will still place and rebuild the clone, which is not what will serve. Set PREPARE_TARGET=0 unless you mean both."
  fi
  # A declared version is the expectation instead of the nightly, so the gate compares
  # the distribution with itself and there is no difference to warn about.
  if [ "${REQUIRE_TARGET_VERSION:-1}" = "1" ] && [ -z "${TARGET_DECLARED_VERSION:-}" ]; then
    warn "LANGFLOW_SRC_RUN_CMD is set, and REQUIRE_TARGET_VERSION=1: the served version must equal the one resolved from upstream, or the verdict fails on a difference you introduced. Pin the distribution to the resolved version, or set REQUIRE_TARGET_VERSION=0 and accept the blind axis."
  fi
  return 0
}

# Should this run place the target's clone, and if not, why not?
#
# Split out of phase_preflight so the decision is testable without ssh — the phase
# around it fetches, curls and runs `npm ci`, so the only reachable alternative was a
# regex over this file, and a guard that pins a spelling does not pin a behaviour.
#
# The answer turns on a resolved COMMIT and never on the ref, which is the whole point.
# scripts/resolve-target-version.mjs returns `ok: true` with an EMPTY sha in two states
# it can neither help nor hide: the github ref listing unreachable or partial (the
# registry alone answers the version, not the commit), and the nightly tag deleted and
# not yet recreated — which upstream does routinely. In both it still reports a ref,
# `v1.13.0.dev1`. Handing that name to the preparer as a checkout target asks it for a
# tag the resolver has just said it could not find, so it refuses and the run dies at
# preflight — before phase_publish, so with no report at all. That is strictly worse
# than the red-with-a-report the version gate produces on its own, and it hands
# github.com the veto the resolution deliberately took away from it.
target_preparation_plan() {
  if [ "${PREPARE_TARGET:-1}" != "1" ]; then
    echo "off"
  elif [ "${CHECK_TARGET_VERSION:-1}" != "1" ]; then
    # Placement obeys a resolution, so switching the resolution off switches placement
    # off with it. Distinguished from "unresolved" so the operator who asked for this
    # is not warned about a failure that is their own configuration.
    echo "off"
  elif [ -n "${TARGET_EXPECTED_SHA:-}" ]; then
    echo "prepare"
  elif [ -n "${TARGET_EXPECTED_VERSION:-}" ]; then
    # The version is known and authoritative; only its commit is not. Distinguished
    # from the unresolved case because it sends the reader somewhere else entirely.
    echo "skip-no-commit"
  else
    echo "skip-unresolved"
  fi
  return 0
}

# Whether the starter must REFUSE an unstamped build, given what preparation actually
# did. Only a run that placed and rebuilt the clone wrote a stamp, so only that run is
# entitled to demand one; anywhere else the demand fails the start over a missing file
# this run never undertook to create.
stamp_demand_for_plan() {
  if [ "${1:-}" = "prepare" ] && [ "${PREPARE_TARGET_SKIP_BUILD:-0}" != "1" ]; then
    echo 1
  else
    echo 0
  fi
  return 0
}

# What an incomplete collection gate costs this run — see THE COLLECTION GATE above.
#
# A function rather than an `if` inside phase_prep, for the same reason
# target_preparation_plan() is one: the decision is the part worth pinning, and pinning
# it must not require a machine, a listing or a `.env`.
#
# "complete" is the ONLY value that reads as a full suite. The gate's own report says
# `complete=true`; anything else — false, empty, a word this script did not write — is
# not complete, because the one way this can be dangerously wrong is calling a narrowed
# listing whole.
collection_gate_plan() {
  if [ "${1:-}" = "true" ]; then
    echo "complete"
  elif [ "${REQUIRE_PROVIDER_KEYS:-0}" = "1" ]; then
    echo "refuse"
  else
    echo "narrow"
  fi
  return 0
}

# Reads one key out of a $GITHUB_OUTPUT-formatted file, including the heredoc form
# (`key<<DELIM ... DELIM`) that report-backend-outages.mjs uses for multi-line values.
gh_out() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  node -e '
    const fs = require("fs");
    const [file, key] = process.argv.slice(1);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    let value = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const heredoc = line.match(/^([A-Za-z0-9_]+)<<(.+)$/);
      if (heredoc) {
        const [, k, delim] = heredoc;
        const buf = [];
        while (++i < lines.length && lines[i] !== delim) buf.push(lines[i]);
        if (k === key) value = buf.join("\n");
        continue;
      }
      const eq = line.indexOf("=");
      if (eq > 0 && line.slice(0, eq) === key) value = line.slice(eq + 1);
    }
    if (value !== null) process.stdout.write(value);
  ' "$file" "$key"
}

# The Langflow version that actually SERVED this run, swept from every shard's
# captured answer in "$RUN_DIR/all-tokens".
#
# The sweep itself lives in scripts/resolve-served-version.mjs so the Actions lane
# can run the SAME one (#1731): its `langflow_version` came from a matrix job
# output, which GitHub defines as "the last matrix job that runs will override the
# output value" over an order it does not guarantee. Two lanes writing one field
# into one series must not have different odds of writing it at all, and two
# implementations of "sweep the shards" is how that difference comes back.
#
# STDOUT is the version and nothing else, because the caller reads it through a
# command substitution; the reader's own report (which shard answered, why the
# others did not, whether they served the same product) goes to stderr, where the
# run log keeps it.
# EVERY command in here is guarded, and that is the whole reason this is a function
# rather than four lines in phase_merge: the caller reads it through a command
# substitution, so under `set -e` any non-zero status becomes the assignment's and
# aborts phase_merge — losing the run's verdict and its publish for a diagnostic.
# The guarantee is the FUNCTION's, and #1964 proved that is not the same as the
# path's: `gh_out` reads added beside the call site reproduced the abort
# exactly. Anything reading this file from phase_merge carries `|| true` too, and
# a test drives phase_merge over an unreadable one.
#
# SCOPE, because the fix is easy to over-read: this covers the reads of THIS file. The
# eleven `gh_out "$outputs"` reads earlier in phase_merge, and the unguarded
# `: > "$outputs"` above them, abort the phase on the identical unreadable-file state —
# measured, and identical on `main`, so it is not this change's doing and not its fix
# either. Tracked separately.
#
# The last one took two review rounds to find, and it is the instructive one: the
# read is `gh_out`, whose own guard is `[ -f "$file" ] || return 0` — EXISTENCE
# only. Its `node -e` then reads the file unguarded, so an output file that exists
# and cannot be read (`chmod 000`, a root-owned leftover under a reused RUN_ID)
# throws EACCES, and because `gh_out` is the LAST command its status is the
# function's. Reproduced. The previous version of this comment claimed the two
# filesystem lines were the only unguarded ones; they were the only OBVIOUS ones.
#
# The directory normally exists already — `phase_preflight` makes it, named rather
# than cited by line, because the line moved the moment this comment grew (#1504's
# rule: line numbers drift, titles do not). The mkdir is for a caller that has not
# been through that phase.
# $1: where to leave the reader's `$GITHUB_OUTPUT` file, so the caller can read the
# REST of the sweep out of it (#1964) — stdout is the version and only the version,
# which is a pinned contract, and this function runs in a command substitution, so a
# global it sets would not survive to the caller.
# Where `resolve_served_version` leaves the reader's `$GITHUB_OUTPUT`. ONE spelling,
# because the function defaults to it and phase_merge reads the rest of the sweep out
# of it: two copies meant changing one silently pointed the function's own tests at a
# different file than production uses (#1964 review).
served_version_out() { printf '%s' "$RUN_DIR/logs/served-version.out"; }

resolve_served_version() {
  local version_out="${1:-$(served_version_out)}"
  mkdir -p "$RUN_DIR/logs" 2>/dev/null || true
  : > "$version_out" 2>/dev/null || true
  # GITHUB_STEP_SUMMARY is cleared as well as redirected: in Actions it is set for
  # every step, and the unit lane sources this file — so without it the VM tests
  # appended nine "### Langflow version … UNRESOLVED" blocks to the PR run summary,
  # which read as a real daily verdict. It also makes this function's contract true
  # of every surface, not just stdout and stderr.
  GITHUB_OUTPUT="$version_out" GITHUB_STEP_SUMMARY="" \
    node scripts/resolve-served-version.mjs \
      --dir "$RUN_DIR/all-tokens" --expect-shards "${SHARD_TOTAL:-}" >&2 || true
  gh_out "$version_out" version || true
}

# --- The ledger ------------------------------------------------------------------

# Does THIS run keep the three series? Asked in three places, answered once.
#
# `schedule` mirrors the workflow, where all three steps carry
# `if: github.event_name == 'schedule'`, and the reason is the one #1183 already
# states for the token series: a manual run's scope is whatever grep was typed, while
# every reader of these files assumes one full @stable sweep per entry. Such a line
# does not read as noise — it reads as a bad day, and the anomaly baseline moves with
# it. KEEP_LEDGER=0 is for the runs that ARE schedule-shaped and still must not be
# recorded, a smoke through the real systemd unit being exactly that.
ledger_active() {
  [ "$KEEP_LEDGER" = "1" ] && [ "$EVENT_NAME" = "schedule" ] && [ -n "$LEDGER_DIR" ]
}

# Refuses a ledger inside the clone, which is the one way this change could defeat its
# own purpose. Both sides go through `pwd -P`, so a symlink pointing back into the
# working tree is caught too — the question is where the bytes land, not how the path
# is spelled.
#
# It answers for a path that does not exist yet, by resolving the nearest ancestor that
# does and carrying the remainder back on. That is what lets preflight refuse BEFORE
# creating anything: a rejected ledger must not leave its own directory behind inside
# the clone as the trace of the check that rejected it.
ledger_dir_is_outside_repo() {
  local probe="$1" rest="" real repo
  while [ ! -d "$probe" ]; do
    case "$probe" in
      */*) rest="/${probe##*/}$rest"; probe="${probe%/*}"; [ -n "$probe" ] || probe="/" ;;
      # No slash left: a relative path, and this script runs from $REPO_DIR.
      *)   rest="/$probe$rest"; probe="."; break ;;
    esac
  done
  real="$(cd "$probe" && pwd -P)$rest"
  repo="$(cd "$REPO_DIR" && pwd -P)"
  case "$real/" in "$repo"/*) return 1 ;; *) return 0 ;; esac
}

# The Actions series is what this one continues, so a ledger file that does not exist
# yet is seeded from the tracked one instead of starting empty. Day zero is not free:
# the durations file is what balances the matrix, and the token summary's anomaly
# baseline is a median over recent entries — both answer badly from three lines, and
# answer badly in the direction of looking fine. One-way and once; after the copy the
# tracked file is never read again, and it is never written.
ledger_seed() {
  local ledger="$1" tracked="$2"
  [ -n "$ledger" ] || return 0
  if [ -e "$ledger" ]; then return 0; fi
  if [ ! -f "$tracked" ]; then return 0; fi
  # Fail-soft, like every other step in phase_publish. A seed that cannot be copied
  # costs this series its baseline and nothing else, while aborting would take the
  # day's verdict down with it — the run has already happened, and the verdict is what
  # this lane exists to produce.
  if cp "$tracked" "$ledger"; then
    info "ledger: seeded ${ledger##*/} from $tracked"
  else
    warn "could not seed ${ledger##*/} from $tracked — this series starts from nothing."
  fi
  return 0
}

# Settles the ledger BEFORE the run rather than at publish time, and split out of
# phase_preflight so the decision is testable without ssh. A ledger that cannot be
# written is a day of data lost, and if the first write is also the first check the
# loss is found at 08:50, after the whole hour has been spent — while here it is still
# the cheapest failure in this script to fix, one variable.
preflight_ledger() {
  if ledger_active; then
    # Placement is settled before creation, so a refused ledger leaves nothing behind.
    ledger_dir_is_outside_repo "$LEDGER_DIR" \
      || die "LEDGER_DIR ($LEDGER_DIR) is inside the clone. The three series live outside it precisely so that a run cannot leave the tree dirty — and a dirty tree is what the wrapper's next \`git pull --ff-only\` refuses, every morning, without saying why."
    mkdir -p "$LEDGER_DIR" || die "cannot create the ledger directory ($LEDGER_DIR)."
    [ -w "$LEDGER_DIR" ] || die "the ledger directory is not writable ($LEDGER_DIR)."
    info "ledger: $LEDGER_DIR"
  elif [ "$KEEP_LEDGER" = "1" ] && [ "$EVENT_NAME" = "schedule" ]; then
    # Reached only with LEDGER_DIR empty, which means neither XDG_STATE_HOME nor HOME
    # was set — the systemd shape of #1715, where what a unit inherits is not what a
    # login shell has. Fatal rather than a warning: a scheduled run that quietly keeps
    # no series is indistinguishable, months later, from a machine that was down.
    die "LEDGER_DIR is unset and neither XDG_STATE_HOME nor HOME is set, so this run has nowhere to keep the three series. Set LEDGER_DIR, or KEEP_LEDGER=0 for a run that must not be recorded."
  else
    info "ledger: not kept for this run (KEEP_LEDGER=$KEEP_LEDGER, event=$EVENT_NAME)"
  fi
}

# Which duration table balances the matrix. A switch that is ON and finds nothing must
# say so: falling back in silence is how a run comes to be balanced by numbers nobody
# chose, and the symptom — shards of uneven length — looks like the suite's own drift.
# The listing-completeness verdict out of the partitioner's own output, as one
# KEY=VALUE per line (#1812/#1818). A function so the composition is testable rather
# than read — the same reason `tokens_history_env` below is one.
#
# The lists stay JSON, the exact string the Actions lane publishes as a step output, so
# the two lanes' gates read identically (`!= "[]"`) and the rows they append are the
# same shape. A space-separated variant for display would be a second format the two
# sides have to agree about, which is the shape this lane keeps finding defects in.
#
# `verified` is stringified `true`/`false` and read FAIL-CLOSED by `phase_verdict`, so
# every way this can fail to answer — an unreadable matrix, a shape change that dropped
# the block — yields the empty string, which is not `true`.
listing_verdict_from() {
  local matrix="$1" out
  out="$(node -p '
    const l = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).listing || {};
    [
      "LISTING_VERIFIED=" + (l.verified === true),
      "LISTING_MISSING=" + JSON.stringify(l.missing || []),
      "LISTING_UNEXPECTED=" + JSON.stringify(l.unexpected || []),
    ].join("\n");
  ' "$matrix" 2>/dev/null)" || out=""
  printf '%s\n' "$out"
}

durations_table() {
  if [ "$USE_LEDGER_DURATIONS" = "1" ]; then
    if [ -n "$LEDGER_DURATIONS" ] && [ -f "$LEDGER_DURATIONS" ]; then
      printf '%s\n' "$LEDGER_DURATIONS"
      return 0
    fi
    warn "USE_LEDGER_DURATIONS=1 but the ledger has no durations table yet (${LEDGER_DURATIONS:-<no ledger>}) — this run balances on the tracked one instead."
  fi
  printf '%s\n' "reports/spec-durations.json"
}

# Where this run's spend line goes, as one KEY=VALUE per line. A function so the
# composition is testable rather than read: the two outcomes are mutually exclusive by
# construction, and neither label can be dropped while the history path is set.
#
# WORKFLOW, because without it the summarizer writes `workflow: "unknown"`, which reads
# as an Actions row that lost its label rather than as a VM one. GITHUB_RUN_ID because
# the summarizer takes the run's identity from the environment, which in Actions is
# simply there and here is not: a smoke found the spend row landing with
# `run_id: null` while the history row for the SAME run carried the id, and a row that
# cannot be joined back to its run is dropped by every consumer that groups by run.
tokens_history_env() {
  if ledger_active; then
    printf '%s\n' "TOKENS_HISTORY=$LEDGER_TOKENS" "WORKFLOW=$WORKFLOW_ID" "GITHUB_RUN_ID=$RUN_ID"
  else
    printf '%s\n' "TOKENS_SUPPRESS_HISTORY=1"
  fi
}

HELD_SESSIONS=()

# What `localhost` resolves to on the target: one address per line, first field. The
# backend is what resolves it, so it is asked on the target and not here, and through
# Python's getaddrinfo, which is what the backend calls. One verdict line, never an exit
# code: the caller only reports.
#
# Both loopback families are required, and the IPv6 one is the one that goes missing.
# Ubuntu's default /etc/hosts maps ::1 to `ip6-localhost ip6-loopback` and NOT to
# `localhost`, so on such a host `localhost` is 127.0.0.1 alone -- and
# model-provider-base-url-ssrf, which requires the SSRF refusal to name both legs of the
# loopback, goes red on the environment. The QA VM was that host until 2026-09-20, and the
# fix was one line made by hand (#1998). Nothing else would say so: the red reads as a
# product regression.
localhost_verdict() {
  local addrs
  addrs=" $(printf '%s\n' "$1" | awk 'NF { print $1 }' | sort -u | tr '\n' ' ')"
  if [ "$addrs" = " " ]; then
    echo "UNKNOWN: the target's python3 answered nothing for localhost, so whether it resolves to both loopback families is not known (#1998)."
  elif [[ "$addrs" != *" ::1 "* ]]; then
    echo "MISSING ::1: localhost resolves to${addrs% } only on the target. model-provider-base-url-ssrf will fail on the environment, not the product: add \`::1 localhost\` to the target's /etc/hosts (#1998)."
  elif [[ "$addrs" != *" 127.0.0.1 "* ]]; then
    echo "MISSING 127.0.0.1: localhost resolves to${addrs% } only on the target. Add \`127.0.0.1 localhost\` to the target's /etc/hosts (#1998)."
  else
    echo "ok: localhost resolves to both loopback families on the target (127.0.0.1, ::1)"
  fi
}

# Asks the target, records the verdict in the run directory, and reports it. Never fails:
# see the call site in phase_preflight for why this one is fail-soft.
#
# NOT `getent ahosts localhost`, which the first version used and which was wrong in the
# field: getent filters by the families the host has configured, and a VM with no global
# IPv6 address gets 127.0.0.1 alone even with `::1 localhost` in /etc/hosts. Measured on
# the QA VM: getent said 127.0.0.1 with the file fixed, while getaddrinfo said
# 127.0.0.1 and ::1 with it fixed and 127.0.0.1 alone with Ubuntu's default -- the exact
# difference the ssrf spec sees.
LOCALHOST_PROBE='python3 -c "import socket; print(chr(10).join(sorted({a[4][0] for a in socket.getaddrinfo(\"localhost\", None)})))"'
check_target_localhost() {
  local out line
  out="$(target_ssh "$LOCALHOST_PROBE" 2> /dev/null)" || out=""
  line="$(localhost_verdict "$out")"
  printf '%s\n' "$line" > "$RUN_DIR/logs/target-localhost.log" \
    || warn "could not write $RUN_DIR/logs/target-localhost.log"
  case "$line" in
    ok:*) info "$line" ;;
    *)    warn "$line" ;;
  esac
  return 0
}

# What `lf-self.localhost` resolves to on the target, the same way. mcp-server.spec.ts
# registers Langflow as its own MCP server under that name (tests/helpers/mcp/
# self-mcp-url.ts), because from 1.13.1 a loopback MCP destination is admitted only by an
# explicit LANGFLOW_SSRF_ALLOWED_HOSTS entry (#16041) and the suite cannot list
# `localhost` or `127.0.0.1`. `*.localhost` resolves with no file on a host whose nsswitch
# has `myhostname` or `resolve` (macOS, the nightly image); the QA VM's has neither
# (`files mymachines dns`), so the name must be in its /etc/hosts. Missing, the two specs
# fail with "Connection failed: … unhandled errors in a TaskGroup", which names no cause.
self_mcp_host_verdict() {
  local addrs
  addrs=" $(printf '%s\n' "$1" | awk 'NF { print $1 }' | sort -u | tr '\n' ' ')"
  if [ "$addrs" = " " ]; then
    echo "UNKNOWN: the target's python3 answered nothing for lf-self.localhost, so whether mcp-server.spec.ts's self-registration host resolves is not known."
  elif [ "$addrs" = " UNRESOLVED " ]; then
    echo "MISSING: lf-self.localhost does not resolve on the target. mcp-server.spec.ts's two self-registration tests will fail on the environment, not the product: add lf-self.localhost to the target's \`127.0.0.1 localhost\` line in /etc/hosts (ops/systemd/README.md)."
  elif [[ "$addrs" != *" 127.0.0.1 "* ]]; then
    echo "WRONG: lf-self.localhost resolves to${addrs% } on the target, not 127.0.0.1, where Langflow listens. Map it to 127.0.0.1 in the target's /etc/hosts (ops/systemd/README.md)."
  else
    echo "ok: lf-self.localhost resolves to 127.0.0.1 on the target"
  fi
}

# UNRESOLVED on a resolver error, so "the name is missing" and "the target could not be
# asked" (no output at all) stay two verdicts.
SELF_MCP_HOST_PROBE='python3 -c "
import socket
try: print(chr(10).join(sorted({a[4][0] for a in socket.getaddrinfo(\"lf-self.localhost\", None)})))
except socket.gaierror: print(\"UNRESOLVED\")"'
check_target_self_mcp_host() {
  local out line
  out="$(target_ssh "$SELF_MCP_HOST_PROBE" 2> /dev/null)" || out=""
  line="$(self_mcp_host_verdict "$out")"
  printf '%s\n' "$line" > "$RUN_DIR/logs/target-self-mcp-host.log" \
    || warn "could not write $RUN_DIR/logs/target-self-mcp-host.log"
  case "$line" in
    ok:*) info "$line" ;;
    *)    warn "$line" ;;
  esac
  return 0
}

# Which of the given ports have no local listener. `ssh -L` opens its listener as soon
# as it connects, so this is answerable before anything else starts.
#
# The probe runs in a SUBSHELL, and that is the whole point: the descriptor it opens
# dies with the subshell, so the caller needs no `exec 3>&-` to clean up. The version
# that did have one carried `2>/dev/null` with it — and `exec` with no command applies
# its redirections to THE SHELL, which sent stderr to /dev/null for the rest of the
# run. Every warn and every err after preflight vanished, including the verdict's own
# explanation of why it failed: the exit code stayed right and the reason stopped
# existing. A smoke run found it; two reviews had not.
ports_without_listener() {
  local port
  for port in "$@"; do
    if ! (exec 3<> "/dev/tcp/127.0.0.1/${port}") 2> /dev/null; then
      printf '%s\n' "$port"
    fi
  done
}

cleanup() {
  local code=$?
  if [ "$KEEP_BACKENDS" = "1" ]; then
    warn "KEEP_BACKENDS=1 — the target's services were left running for inspection."
    return $code
  fi
  log "Stopping the target's services"
  local i port
  for i in $(seq 1 "${SHARD_TOTAL:-$SHARDS}"); do
    port=$((BASE_PORT + i - 1))
    target_ssh "$(backend_stop_env "$port") bash -s" < "$(backend_stopper)" > /dev/null 2>&1 || true
  done
  if lane_enabled serving || lane_enabled background; then
    target_ssh "LANGFLOW_PORT=$LANE_PORT bash -s" < scripts/stop-langflow-worker.sh > /dev/null 2>&1 || true
    target_ssh "$(backend_stop_env "$LANE_PORT") bash -s" < "$(backend_stopper)" > /dev/null 2>&1 || true
  fi
  [ "$WITH_ECHO" = "1" ] && target_ssh "ECHO_PORT=$ECHO_PORT bash -s" < scripts/stop-echo-source.sh > /dev/null 2>&1 || true
  [ "$WITH_OLLAMA" = "1" ] && target_ssh "OLLAMA_PORT=$OLLAMA_PORT bash -s" < scripts/stop-ollama-source.sh > /dev/null 2>&1 || true
  # The holders last, and only after the stop scripts have had their turn: killing
  # one is what makes its Langflow die by hangup, which is the ungraceful path.
  local pid
  for pid in "${HELD_SESSIONS[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  return $code
}

# ---------------------------------------------------------------------------
# HYGIENE — what a fresh Actions runner gave for free
# ---------------------------------------------------------------------------
# A full disk and a leftover backend both produce failures that look like product
# bugs, and on the comparison this etapa exists to produce they would be filed as
# environment divergences and chased as ghosts. Cheaper to refuse up front.

phase_hygiene() {
  log "Hygiene"

  local free_gb
  free_gb="$(df -Pk "$REPO_DIR" | awk 'NR==2 {printf "%d", $4/1024/1024}')"
  info "runner host: ${free_gb} GB free"
  [ "$free_gb" -ge "$MIN_FREE_GB" ] || die "only ${free_gb} GB free here, and a run needs at least ${MIN_FREE_GB} (blobs, reports, one tree copy per shard)."

  free_gb="$(target_ssh "df -Pk /" | awk 'NR==2 {printf "%d", $4/1024/1024}')"
  info "target host: ${free_gb} GB free"
  [ "$free_gb" -ge "$MIN_FREE_GB" ] || die "only ${free_gb} GB free on the target."

  # Leftovers from a run that was killed rather than finished. Stopping through the
  # stop scripts (not pkill) keeps this honest: they only touch what a starter of
  # ours recorded a PID file for, so a Langflow somebody else is using survives.
  #
  # Only THIS run's kind, on purpose (#2089 review). The official lane and the image
  # shadow run on the same machine on DISJOINT port ranges, so a killed run's leftovers
  # sit on ports only its own kind uses, and the next run of that kind clears them here.
  # Clearing the other kind as well was tried and reverted: with no lock between the
  # lanes, a shadow starting while the official run was still going would have killed
  # the official run's live backends.
  log "Clearing leftovers on the target"
  local i port
  for i in $(seq 1 "$SHARDS"); do
    port=$((BASE_PORT + i - 1))
    target_ssh "$(backend_stop_env "$port") bash -s" < "$(backend_stopper)" 2>&1 | sed 's/^/    /' || true
  done
  if lane_enabled serving || lane_enabled background; then
    target_ssh "LANGFLOW_PORT=$LANE_PORT bash -s" < scripts/stop-langflow-worker.sh 2>&1 | sed 's/^/    /' || true
    target_ssh "$(backend_stop_env "$LANE_PORT") bash -s" < "$(backend_stopper)" 2>&1 | sed 's/^/    /' || true
  fi
  target_ssh "ECHO_PORT=$ECHO_PORT bash -s" < scripts/stop-echo-source.sh 2>&1 | sed 's/^/    /' || true
  target_ssh "OLLAMA_PORT=$OLLAMA_PORT bash -s" < scripts/stop-ollama-source.sh 2>&1 | sed 's/^/    /' || true

  # Old run directories. Retention is the only thing standing between a daily cron
  # and a disk that fills up in a month of tree copies.
  if [ -d "$RUNS_ROOT" ]; then
    local old
    old="$(find "$RUNS_ROOT" -mindepth 1 -maxdepth 1 -type d | sort | head -n -"$RUNS_KEEP" || true)"
    if [ -n "$old" ]; then
      info "removing $(echo "$old" | wc -l | tr -d ' ') run director(ies) beyond the last $RUNS_KEEP"
      echo "$old" | while read -r d; do [ -n "$d" ] && rm -rf "$d"; done
    fi
  fi
}

# ---------------------------------------------------------------------------
# PREFLIGHT
# ---------------------------------------------------------------------------

# The umbrella's credential, as a function so the DECISION can be exercised without a
# real run: `ISSUE_CREDENTIAL_BIN` points the check at a stub. Refusal is fatal, and
# everything else warns — see the caller for why the asymmetry.
# The App's mint at the preflight, and what each outcome costs (#2518). A configured App
# that is refused (3) or broken (2: a key that cannot be read, an id that is not one)
# stops the run, as a refused static token does (#1950): the static token is gone once
# the App is installed, so falling through would leave the check below with no token,
# which only warns, and the day would pass with no umbrella. No answer (4) and an
# incomplete App (5) only warn, as an unanswered static check does.
preflight_destination_token() {
  local rc=0
  destination_token_refresh "$REPO_DIR" || rc=$?
  case "$rc" in
    0) ;;
    2 | 3) die "the GitHub App credential for the destination is $( [ "$rc" = 3 ] && echo refused || echo broken) (mint exit $rc, cause above): the umbrella could not open. Fix it, or run with CREATE_ISSUE=0, which runs without the umbrella." ;;
    *) warn "the destination token could not be minted from the GitHub App (exit $rc, see above); the credential check below decides." ;;
  esac
}

verify_issue_credential() {
  local rc=0 log="$RUN_DIR/logs/issue-credential.log"
  # No pipe, and that is not style. `node … | tee … || true` was the first version and
  # the fatal branch was DEAD CODE: `|| true` runs a command, every command resets
  # `PIPESTATUS`, so the status read afterwards was always 0. Measured, not reasoned.
  if [ -n "${ISSUE_CREDENTIAL_BIN:-}" ]; then
    "$ISSUE_CREDENTIAL_BIN" > "$log" 2>&1 || rc=$?
  else
    node scripts/check-issue-credential.mjs > "$log" 2>&1 || rc=$?
  fi
  cat "$log"

  case "$rc" in
    0) return 0 ;;
    3)
      die "the credential that opens the umbrella was refused — see the line above. A run whose red day cannot be reported is a run that reports nothing (#1950). Fix the token, or set CREATE_ISSUE=0 to run without consequence."
      ;;
    *)
      # Through `warn`, which is how every other preflight concern surfaces: printed on
      # stdout it was one line among thousands, and the notice whose only job is being
      # noticed would not be. Exit 1 lands here too — that is node crashing, not the
      # server refusing, and a broken script must not abort the daily blaming the token.
      warn "the umbrella credential could not be confirmed (exit $rc) — see $log. If it has lapsed, a red day will pass in silence (#1950)."
      return 0
      ;;
  esac
}

# The removal's push credential, shaped like verify_issue_credential above and stubbed
# the same way (`PUSH_CREDENTIAL_BIN`). The difference is the refusal: it WARNS. The
# umbrella's credential is fatal because without it a red day reports nothing; without
# this one the umbrella still opens and says the removal was made and not pushed, so
# stopping here would give up the day's verdict to protect the smaller thing (#2028).
verify_push_credential() {
  local rc=0 log="$RUN_DIR/logs/push-credential.log"
  # No pipe, for the reason verify_issue_credential gives.
  if [ -n "${PUSH_CREDENTIAL_BIN:-}" ]; then
    "$PUSH_CREDENTIAL_BIN" > "$log" 2>&1 || rc=$?
  else
    node scripts/check-push-credential.mjs > "$log" 2>&1 || rc=$?
  fi
  cat "$log"

  case "$rc" in
    0) return 0 ;;
    3)
      warn "the credential that pushes to the source (@stable removals, history rows) was refused — see the line above. The run goes on; a removal today would be reported as made and not pushed (#2028), and the history rows stay in the ledger (#2164)."
      ;;
    *)
      warn "the push credential (@stable removals, history rows) could not be confirmed (exit $rc) — see $log (#2028, #2164)."
      ;;
  esac
  return 0
}

# What this run's target SHOULD serve, into TARGET_EXPECTED_* and TARGET_RESOLUTION.
# Split out of phase_preflight so the choice between a DECLARED target and upstream's
# resolution is testable: a declared run must never ask the registry or github, and
# that is a behaviour, not a spelling.
resolve_expected_target() {
  # What the CI will be testing today, resolved by upstream's own rule. Informational
  # here and compared after the run: asking now means the operator sees the gap before
  # spending an hour producing a comparison that a version difference already spoiled.
  TARGET_EXPECTED_VERSION=""; TARGET_EXPECTED_REF=""; TARGET_EXPECTED_SHA=""; TARGET_RESOLUTION=""
  TARGET_EXPECTED_BRANCH=""
  if target_is_declared; then
    # Declared by the caller, and already checked in preflight (an image against its
    # label). Upstream's nightly is not asked: it answers what the CI tests today, which
    # is not the branch or the published version this run was asked to measure.
    apply_declared_target
    if [ -n "$TARGET_EXPECTED_SHA" ]; then
      info "target should be: $TARGET_EXPECTED_VERSION (ref ${TARGET_EXPECTED_REF:-<none>}, commit ${TARGET_EXPECTED_SHA:0:10}, by $TARGET_RESOLUTION)"
    else
      info "target should be: $TARGET_EXPECTED_VERSION (the $(declared_form | tr '-' ' '), by $TARGET_RESOLUTION)"
    fi
  elif [ "$CHECK_TARGET_VERSION" = "1" ]; then
    local vlog="$RUN_DIR/logs/target-version.log" verr="$RUN_DIR/logs/target-version.err"
    # The registry listing is optional and its absence is survivable — the resolver
    # falls back to the refs and says so — so a failure here warns and continues.
    curl -sfS --max-time 20 "$NIGHTLY_TAGS_URL" -o "$RUN_DIR/nightly-tags.json" 2>> "$vlog" \
      || warn "could not read the published nightly image listing; the expected version will come from the git refs, which can run ahead of what actually shipped."
    # Both inputs are best-effort, and NEITHER gates the other. The registry answers
    # the question — which version — and the refs only add which commit that version
    # was built from. Gating the whole resolution on the git fetch (as this did) hands
    # github.com a veto over an answer it does not provide: github unreachable at
    # 08:00, registry fine, and the run would report an unperformed check — fatal
    # under REQUIRE_TARGET_VERSION. github is also the flakier of the two here, since
    # the suite's own origin is the internal mirror and this is the only reach out.
    : > "$RUN_DIR/upstream-refs.txt"
    git ls-remote --heads --tags "$UPSTREAM_REPO_URL" > "$RUN_DIR/upstream-refs.txt" 2>> "$vlog" \
      || warn "could not reach $UPSTREAM_REPO_URL for the ref listing; the expected VERSION can still come from the registry, but the commit behind it will be unknown."
    local decision
    decision="$(node scripts/resolve-target-version.mjs \
        --refs-file "$RUN_DIR/upstream-refs.txt" \
        --image-tags-file "$RUN_DIR/nightly-tags.json" 2> "$verr" || true)"
    # The resolver's warnings are the difference between "same commit" and "same
    # cycle". Shown, not just filed: a run that silently downgraded its own claim
    # is how a comparison starts meaning less than the reader thinks.
    if [ -s "$verr" ]; then cat "$verr" >&2; cat "$verr" >> "$vlog"; fi
    if [ -n "$decision" ] && [ "$(node -p "try{JSON.parse(process.argv[1]).ok===true?'true':'false'}catch{'false'}" "$decision")" = "true" ]; then
      TARGET_EXPECTED_VERSION="$(node -p "JSON.parse(process.argv[1]).version||''" "$decision")"
      TARGET_EXPECTED_REF="$(node -p "JSON.parse(process.argv[1]).ref||''" "$decision")"
      TARGET_EXPECTED_SHA="$(node -p "JSON.parse(process.argv[1]).sha||''" "$decision")"
      TARGET_RESOLUTION="$(node -p "JSON.parse(process.argv[1]).strategy||''" "$decision")"
      # Carried for the preparer, not for the report: when the nightly tag has been
      # recreated, the commit is only reachable through the branch it lives on.
      TARGET_EXPECTED_BRANCH="$(node -p "JSON.parse(process.argv[1]).branch||''" "$decision")"
      info "target should be: $TARGET_EXPECTED_VERSION (ref $TARGET_EXPECTED_REF, commit ${TARGET_EXPECTED_SHA:0:10}, by $TARGET_RESOLUTION)"
    else
      # Quote the resolver rather than inventing a reason: it distinguishes "no
      # release branch in the listing" from "the file could not be read", and the
      # two send the reader to different places.
      local why
      why="$(node -p "try{JSON.parse(process.argv[1]).error||''}catch{''}" "${decision:-}" 2>/dev/null || true)"
      warn "could not resolve which Langflow this lane should test${why:+ — $why}"
      warn "The comparison will not know whether both sides ran the same product."
    fi
  fi
  return 0
}

phase_preflight() {
  log "Preflight"

  # The environment this lane will put on the instance under test, quoted exactly as it
  # will be sent — printed from the composer itself, so it cannot describe an
  # environment other than the one that crosses the ssh boundary.
  #
  # HERE, and not beside the metadata write in phase_merge, because a wrong mirrored
  # value is one of the likelier reasons the backend never comes up — and a run that
  # dies in prep or in a shard never reaches phase_merge. The run that most needs this
  # record would be exactly the one that produced none. First line of the first phase
  # costs nothing and survives every abort after it.
  #
  # The target's run command is printed from the same composer for the same reason, and
  # the reason is sharper for it than for the mirrored four: a wrong path there is a
  # backend that never answers, which reaches the operator as a shard timeout. Which
  # artifact was ASKED to serve has to be readable without waiting for a metadata file
  # the run may never write.
  info "target env: $(mirrored_target_env)$(target_cmd_env)$(target_image_env "$BASE_PORT")"
  check_target_kind
  check_declared_target
  check_declared_model
  check_stable_areas
  check_retries
  [ -n "$RETRIES" ] && info "retries: $RETRIES (the default is $CONFIG_CI_RETRIES)"
  [ -n "$STABLE_AREAS" ] && info "areas: @stable AND any of $STABLE_AREAS (the rest of @stable does not run)"
  info "target kind: $TARGET_KIND${LANGFLOW_IMAGE:+ ($LANGFLOW_IMAGE)}"
  [ -n "$TARGET_DECLARED_SHA" ] && info "target declared: ${TARGET_DECLARED_REF:-<no ref>} @ ${TARGET_DECLARED_SHA:0:10}, version $TARGET_DECLARED_VERSION"
  [ "$(declared_form)" = published-distribution ] && info "target declared: the published distribution langflow==$TARGET_DECLARED_VERSION"
  [ "$(declared_form)" = published-image ] && info "target declared: the published image $LANGFLOW_IMAGE, version $TARGET_DECLARED_VERSION"
  [ -n "$DECLARED_MODEL_PROVIDER" ] && info "provider declared: $DECLARED_MODEL_PROVIDER${DECLARED_MODEL_ID:+ / $DECLARED_MODEL_ID} (no rotation, no fallback)"
  warn_target_cmd_conflicts

  [ -n "$TARGET_SSH" ] || die "TARGET_SSH is required — this script drives the target and will not guess where it is. Name an ssh alias, or 'local' for this machine."
  command -v node > /dev/null || die "node is not on PATH."
  command -v npm  > /dev/null || die "npm is not on PATH."
  [ "$TARGET_IS_LOCAL" = "1" ] || command -v ssh > /dev/null || die "ssh is not on PATH."
  info "node $(node -v), npm $(npm -v)"


  if [ "$TARGET_IS_LOCAL" = "1" ]; then
    info "target: this machine — no ssh, no tunnel"
  else
    target_ssh true > /dev/null 2>&1 || die "cannot reach the target over ssh ($TARGET_SSH). With the VPN down this is the first thing that fails."
    info "target: reachable"
  fi

  # `uv` is the only thing that can build the Langflow source clone, and the trap is
  # PATH rather than absence: a non-interactive ssh does not load ~/.local/bin.
  #
  # An image target builds nothing and needs docker instead — asked through the same
  # blank-environment shell the starter will get, so a docker only an interactive PATH
  # finds (the snap's /snap/bin) is caught here and not as four shard timeouts.
  #
  # A provisioned target needs neither: the hook brings up the backends, and
  # check_target_kind has already refused one that is not an executable file.
  if [ "$TARGET_KIND" = "image" ]; then
    run_on_target_locally 'command -v docker && docker info --format "{{.ServerVersion}}"' > /dev/null 2>&1 \
      || die "docker is not usable from the starter's environment (env -i, login shell) — the image target cannot start."
  elif [ "$TARGET_KIND" = "provisioned" ]; then
    info "backends: brought up by $LANGFLOW_PROVISION_HOOK, one call per shard port"
  else
    target_ssh 'PATH=$HOME/.local/bin:$PATH command -v uv' > /dev/null 2>&1 \
      || die "uv is not reachable on the target even with ~/.local/bin on PATH — the Langflow starter cannot build the clone without it."
  fi

  mkdir -p "$RUN_DIR"/{logs,all-blobs,all-liveness,all-tokens}
  # What a previous run under the same RUN_ID recorded of its provider must not be
  # read as this one's: a rerun with fewer shards would turn "mixed" (#2226).
  rm -f "$RUN_DIR"/logs/shard-*.model-target "$RUN_DIR/model-used"
  info "run dir: $RUN_DIR"

  # Pulled ONCE, here. Left to the starter, four shards 10 s apart would pull the same
  # image at the same time inside their readiness budgets, and a registry hiccup would
  # read as four backends that never answered. Fatal, because an image run with no
  # image has nothing to measure; the pull's own output is filed, not printed.
  #
  # An image DECLARED by its commit is the exception, and is never pulled: it was built
  # on this machine, a registry holds nothing under its name, and one that did would be
  # someone else's build. It is checked instead — present, and labelled with the
  # declared commit. A published image declared by its version is named by its digest,
  # which no push can change: one already on the machine is those bytes, so it is used
  # without asking the registry again (a second request against Docker Hub's anonymous
  # limit, which a 429 would turn into a dead run); one that is not is pulled.
  TARGET_IMAGE_LABEL_SHA=""
  if [ "$TARGET_KIND" = "image" ] && [ -n "$TARGET_DECLARED_SHA" ]; then
    verify_declared_image
  elif [ "$(declared_form)" = published-image ] && run_on_target_locally "docker image inspect $(shq "$LANGFLOW_IMAGE")" > /dev/null 2>&1; then
    info "image: $LANGFLOW_IMAGE is on this machine, named by its digest; not pulled again"
  elif [ "$TARGET_KIND" = "image" ]; then
    local pull_log="$RUN_DIR/logs/image-pull.log" pull_start=$SECONDS
    run_on_target_locally "docker pull $(shq "$LANGFLOW_IMAGE")" > "$pull_log" 2>&1 \
      || { tail -n 20 "$pull_log" >&2; die "could not pull $LANGFLOW_IMAGE — see $pull_log."; }
    info "image: $LANGFLOW_IMAGE pulled in $((SECONDS - pull_start))s ($(run_on_target_locally "docker image inspect --format '{{index .RepoDigests 0}}' $(shq "$LANGFLOW_IMAGE")" 2>/dev/null || echo 'digest unknown'))"
  fi

  # A machine prerequisite that fails SILENTLY, which is why it is asked and `uv` above
  # is not a model for it: a missing uv stops the run with a message, a localhost without
  # ::1 turns one spec red and says nothing (see localhost_verdict). FAIL-SOFT, like the
  # mirror check below and for the same reason: it compromises one spec's verdict, and
  # dying here would trade a day of data for it. Written into the run directory so the
  # triage of a red ssrf spec finds the cause in the run's own evidence.
  check_target_localhost
  # The same kind of prerequisite, for the name the MCP self-registration specs use.
  check_target_self_mcp_host

  # The credential the umbrella needs, asked before the run spends anything. Expiry is
  # the rare silent failure that comes with a DATE, so it can be caught rather than
  # diagnosed: GitHub answers with `github-authentication-token-expiration`, and the
  # destination's token dies on 2026-12-19.
  #
  # The asymmetry is deliberate. REFUSED is fatal — the server said no, the lane cannot
  # report, and stopping now costs nothing that was going to be delivered. UNKNOWN and
  # EXPIRING only warn: a blip must not cost a day of data, and a credential with two
  # weeks left still works today.
  if [ "$CHECK_ISSUE_CREDENTIAL" = "1" ] && [ "$CREATE_ISSUE" = "1" ]; then
    preflight_destination_token
    verify_issue_credential
    # Out of the environment again until the umbrella: the suite and Langflow run in
    # between, and nothing there needs the destination's credential (#2518 review).
    destination_token_drop
  fi

  # The same question about the credential that pushes a removal to the source, which
  # also dies on a known date (2026-12-20). After the umbrella's, because that one can
  # stop the run and this one only warns (#2028).
  if [ "$CHECK_PUSH_CREDENTIAL" = "1" ] && { [ "$AUTO_REMOVE" = "1" ] || [ "$HISTORY_TO_SOURCE" = "1" ]; }; then
    verify_push_credential
  fi

  # The suite this run executes comes from a mirror that is pushed on a schedule, and
  # when that schedule stops the mirror does not fail — it stops following, and the run
  # compares an older suite against a moving one. It happened for two days in September
  # and was found by someone walking past.
  #
  # Asked AFTER the run directory exists, and tee'd into it, which is the whole point:
  # the first version asked earlier and wrote only to the console, so the evidence
  # directory a triage opens two days later held no verdict — the reconstruction this
  # check exists to prevent, reintroduced by the check itself.
  #
  # FAIL-SOFT, deliberately: a stale suite still produces a valid run of that suite. It
  # is the COMPARISON that is compromised, and the reader of the comparison is who this
  # sentence is for. Dying here would trade a day of data for a warning.
  if [ "$CHECK_MIRROR" = "1" ]; then
    # Captured and then written, rather than piped into `tee`: through a pipe the
    # verdict's exit status survives only because `pipefail` happens to be set, and a
    # check about silences should not hang its own reporting on a shell option set
    # three hundred lines away.
    local mirror_out mirror_rc=0
    mirror_out="$(node scripts/check-mirror-freshness.mjs 2>&1)" || mirror_rc=$?
    printf '%s\n' "$mirror_out" | tee "$RUN_DIR/logs/mirror-freshness.log"
    # Kept for the Slack message's mirror line (scripts/mirror-freshness-summary.mjs):
    # the alarm no longer posts every change, so the daily's message is where the
    # state at run time is written down.
    case "$mirror_rc" in
      0) MIRROR_RUN_STATE="current" ;;
      2) MIRROR_RUN_STATE="unknown" ;;
      *) MIRROR_RUN_STATE="behind" ;;
    esac
    if [ "$mirror_rc" != "0" ]; then
      warn "the suite this run will execute may not be what \`main\` holds — see $RUN_DIR/logs/mirror-freshness.log."
      warn "A comparison drawn from this run is MEASURED but may not be COMPARABLE (#1947)."
    fi
  fi

  preflight_ledger

  # The suite this run executes, recorded before anything else can move it. Without a
  # repository on the target this is also the only record of which starter version ran
  # over there, since the starters are piped in from here.
  git fetch --prune --quiet origin || warn "could not fetch from origin — running against whatever this clone already had."
  local sha branch
  sha="$(git rev-parse HEAD)"
  branch="$(git rev-parse --abbrev-ref HEAD)"
  local behind
  behind="$(git rev-list --count "HEAD..origin/$branch" 2>/dev/null || echo 0)"
  info "suite: $branch @ ${sha:0:10}${behind:+ ($behind commit(s) behind origin)}"

  resolve_expected_target

  # --- Obey the resolution: put the target ON that commit -------------------------
  # Failing an ATTEMPTED placement is the point. A run against the clone's old position
  # still produces a verdict, and that verdict goes into the divergence list as "a real
  # failure only Actions saw" — product changelog wearing an environment's clothes. A
  # lane whose output would be misleading is worth less than no output.
  #
  # Not placing at all is a different case and must not share that fate. When the
  # resolution names no commit, dying here costs the whole run — this is upstream of
  # phase_publish, so there is no report either — where the version gate at the end
  # produces the same red WITH the evidence. target_preparation_plan() draws that line.
  TARGET_PREPARED_SHA=""; TARGET_REBUILT=""; TARGET_REBUILD_REASON=""; TARGET_PREPARE_S=""
  local plan; plan="$(target_preparation_plan)"
  # What is demanded of the starter follows what preparation DID, not what was asked
  # for. The configured value above is the intent; this is the outcome.
  STAMP_REQUIRED="$(stamp_demand_for_plan "$plan")"
  if [ "$plan" = "prepare" ]; then
    log "Preparing the target's clone"
    local prep_out prep_rc=0 prep_log="$RUN_DIR/logs/prepare-target.log"
    # stderr is streamed AND filed: a rebuild is the longest thing this run does, and
    # a phase that prints nothing for half an hour is indistinguishable from a hang.
    #
    # The status is captured rather than branched on directly, so the summary is filed
    # on BOTH paths. On a failure the preparer has usually printed nothing to stdout —
    # it emits its key=value block only after everything succeeded, and every refusal
    # goes to stderr, which is tee'd — so this is insurance against a partial or
    # polluted capture, not a lost summary. A log the operator is pointed at should
    # not have a path on which it is silently short.
    prep_out="$(target_ssh \
        "TARGET_SHA=${TARGET_EXPECTED_SHA} TARGET_REF=${TARGET_EXPECTED_REF} TARGET_BRANCH=${TARGET_EXPECTED_BRANCH} \
         LANGFLOW_SRC_REPO=\${LANGFLOW_SRC_REPO:-\$HOME/langflow} \
         PREPARE_ALLOW_DIRTY=${PREPARE_TARGET_ALLOW_DIRTY} \
         PREPARE_SKIP_BUILD=${PREPARE_TARGET_SKIP_BUILD} bash -s" \
        < scripts/prepare-target-source.sh 2> >(tee -a "$prep_log" >&2))" || prep_rc=$?
    printf '%s\n' "$prep_out" >> "$prep_log"
    if [ "$prep_rc" != "0" ]; then
      err "could not put the target on ${TARGET_EXPECTED_REF:-${TARGET_EXPECTED_SHA}}."
      err "Refusing to run. The comparison this lane exists to produce is only about"
      err "the environment if both sides run the same product; against the clone's old"
      err "position it describes the product's changelog instead. See $prep_log."
      die "target preparation failed"
    fi
    TARGET_PREPARED_SHA="$(printf '%s\n' "$prep_out" | sed -n 's/^prepared_sha=//p')"
    TARGET_REBUILT="$(printf '%s\n' "$prep_out" | sed -n 's/^rebuilt=//p')"
    TARGET_REBUILD_REASON="$(printf '%s\n' "$prep_out" | sed -n 's/^rebuild_reason=//p')"
    TARGET_PREPARE_S="$(printf '%s\n' "$prep_out" | sed -n 's/^total_s=//p')"
    # The preparer verifies its own checkout; this checks that the machine it verified
    # is the one this run resolved. They differ if TARGET_SSH points somewhere else.
    if [ -n "${TARGET_EXPECTED_SHA}" ] && [ "${TARGET_PREPARED_SHA}" != "${TARGET_EXPECTED_SHA}" ]; then
      err "the target reports ${TARGET_PREPARED_SHA:-nothing} after being asked for ${TARGET_EXPECTED_SHA}."
      die "the prepared commit is not the resolved one"
    fi
    info "target clone: ${TARGET_PREPARED_SHA:0:10} (rebuilt=${TARGET_REBUILT:-?}${TARGET_PREPARE_S:+, ${TARGET_PREPARE_S}s})"
    [ "${TARGET_REBUILT}" = "yes" ] && info "  rebuilt because: ${TARGET_REBUILD_REASON}"
  elif [ "$plan" = "skip-no-commit" ]; then
    # The version is authoritative and the commit is not known — the registry decided
    # the version string by digest, while the commit is looked up by TAG NAME in the
    # git ref listing, and that lookup came back empty. Placing the clone on the tag
    # name anyway would ask for the tag the resolver just failed to find; placing it on
    # the branch head would build something nobody resolved and then fail the
    # exact-match gate below for a difference this run invented. So: do less, say more.
    warn "resolved ${TARGET_EXPECTED_VERSION} but not the commit behind it, so the clone was"
    warn "left where it is. The registry names the version; the commit comes from the git"
    warn "tag listing, which was empty for ${TARGET_EXPECTED_REF:-that version} — github"
    warn "unreachable, or the nightly tag deleted and not yet recreated."
    warn "The version check below still runs and will report the gap. To place it by hand:"
    warn "  git -C <clone> checkout ${TARGET_EXPECTED_BRANCH:-release-<cycle>}  # cycle parity, not the commit"
    warn "The build stamp is NOT demanded of the starter, because this run did not write one."
  elif [ "$plan" = "skip-unresolved" ]; then
    warn "no target version was resolved at all, so the clone was left where it is. The"
    warn "version check below cannot run either — treat a green run as unverified, not as"
    warn "evidence that both lanes tested the same product."
  fi

  log "Installing dependencies (npm ci)"
  npm ci

  # Same guard as the workflow's "Verify Playwright version matches the container
  # image", derived rather than copied: the tag in daily-stable.yml is the CI's
  # browser, and a mismatch kills every test at launch with a cryptic error.
  local pkg_version lane_version
  pkg_version="$(node -p "require('@playwright/test/package.json').version")"
  lane_version="$(grep -oE 'mcr\.microsoft\.com/playwright:v[0-9.]+' .github/workflows/daily-stable.yml | head -1 | sed 's/.*:v//')"
  [ -n "$lane_version" ] || die "could not read the Playwright image tag out of daily-stable.yml."
  [ "$pkg_version" = "$lane_version" ] || die "@playwright/test is $pkg_version but the CI lane runs v$lane_version — the VM would test a different browser than the comparison assumes."
  info "@playwright/test $pkg_version (matches the lane)"

  log "Ensuring the Chromium build"
  npx playwright install --with-deps chromium

  # The tunnel, checked before anything is started. `ssh -L` opens the local listener
  # as soon as it connects, so this is answerable now — and answering it later, from a
  # failed health probe, cannot tell "no tunnel" from "backend did not start".
  # A local target has nothing to tunnel TO, and needs nothing tunnelled: the backend
  # binds 127.0.0.1 on this very machine, so `localhost` already is the target and the
  # secure context the ten clipboard specs need is satisfied by construction. Skipped
  # rather than left to ALLOW_NO_TUNNEL, which would say the specs will fail and bind the
  # backend to a private address — both false here, and the second one gratuitous.
  if [ "$TARGET_IS_LOCAL" = "1" ]; then
    LANGFLOW_TUNNEL=0
    info "tunnel: not needed — the target is this machine, so the backend answers on localhost"
  elif [ "$LANGFLOW_TUNNEL" = "1" ]; then
    local missing
    missing="$(ports_without_listener $(seq "$BASE_PORT" $((BASE_PORT + SHARDS - 1))) | tr '\n' ' ')"
    missing="${missing% }"
    if [ -n "$missing" ]; then
      err "no local listener on port(s): ${missing}"
      err "The tunnel to the target is what makes the backend answer on localhost, and"
      err "Chromium treats ONLY localhost as a secure context: without it the ten"
      err "clipboard specs fail deterministically and this run's verdict differs from"
      err "the CI's for a reason that is not the product."
      err "Bring the tunnel up (one forward per shard port), or accept the cost with"
      err "ALLOW_NO_TUNNEL=1, which binds the backend to the target's private address."
      [ "$ALLOW_NO_TUNNEL" = "1" ] || exit 1
      warn "ALLOW_NO_TUNNEL=1 — continuing without the tunnel. The clipboard specs WILL fail."
      LANGFLOW_TUNNEL=0
    else
      info "tunnel: listeners present on $BASE_PORT..$((BASE_PORT + SHARDS - 1))"
    fi
  fi

  trap cleanup EXIT
}

# ---------------------------------------------------------------------------
# SERVICES — the `services:` block, natively, on the target
# ---------------------------------------------------------------------------

phase_services() {
  log "Starting the target's services"

  TARGET_ADDR=""
  ECHO_BASE_URL_RESOLVED=""

  if [ "$WITH_ECHO" = "1" ]; then
    local out
    out="$(target_ssh "ECHO_PORT=$ECHO_PORT bash -s" < scripts/start-echo-source.sh | tee "$RUN_DIR/logs/echo-start.log")"
    TARGET_ADDR="$(printf '%s\n' "$out" | awk -F= '/^ECHO_HOST_IP=/{print $2}')"
    [ -n "$TARGET_ADDR" ] || die "the echo starter did not report ECHO_HOST_IP."
    info "echo: $TARGET_ADDR:$ECHO_PORT"

    # The DECISION about what ECHO_BASE_URL becomes stays in the resolver, which is
    # unit-tested; this script only discovers. `--mode fail` because on this lane a
    # silent fallback to public httpbin.org is exactly the failure we are here to
    # avoid measuring as a product difference.
    local decision ok
    decision="$(node scripts/resolve-echo-endpoint.mjs --topology native \
      --service-port "$ECHO_PORT" --host-ips "$TARGET_ADDR" --mode fail 2>> "$RUN_DIR/logs/echo-start.log" || true)"
    ok="$(node -p "try{JSON.parse(process.argv[1]).ok===true?'true':'false'}catch{'false'}" "$decision" 2>/dev/null || echo false)"
    if [ "$ok" = "true" ]; then
      ECHO_BASE_URL_RESOLVED="$(node -p "JSON.parse(process.argv[1]).langflowUrl||''" "$decision")"
      info "echo endpoint for Langflow: $ECHO_BASE_URL_RESOLVED"
    else
      die "could not resolve the echo endpoint: $(node -p "try{JSON.parse(process.argv[1]).error||''}catch{''}" "$decision" 2>/dev/null)"
    fi
  fi

  if [ "$WITH_OLLAMA" = "1" ]; then
    local out addr
    out="$(target_ssh "OLLAMA_PORT=$OLLAMA_PORT bash -s" < scripts/start-ollama-source.sh | tee "$RUN_DIR/logs/ollama-start.log")"
    addr="$(printf '%s\n' "$out" | awk -F= '/^OLLAMA_HOST_IP=/{print $2}')"
    OLLAMA_MODEL_RESOLVED="$(printf '%s\n' "$out" | awk -F= '/^OLLAMA_MODEL=/{print $2}')"
    [ -n "$addr" ] || die "the Ollama starter did not report OLLAMA_HOST_IP."
    [ -n "$TARGET_ADDR" ] || TARGET_ADDR="$addr"
    info "ollama: $addr:$OLLAMA_PORT (model ${OLLAMA_MODEL_RESOLVED:-<none>})"
  fi

  if [ -z "$TARGET_ADDR" ]; then
    TARGET_ADDR="$(target_ssh "ip -4 -o addr show scope global | awk '{print \$4}' | cut -d/ -f1 | grep -E '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' | head -1")"
    [ -n "$TARGET_ADDR" ] || die "could not determine the target's private address."
  fi
  info "target address: $TARGET_ADDR"
}

# ---------------------------------------------------------------------------
# PREP — job `prep`: duration-balanced shard matrix
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# SCHEDULED LANES (#2142) — decided by scripts/lane-selection.mjs, run from here
# ---------------------------------------------------------------------------

lane_enabled() { case " $E2E_LANES " in *" $1 "*) return 0 ;; esac; return 1; }

# A field of a lane's verdict ($RUN_DIR/lane-<lane>.json), as a JS expression over `v`.
# Empty when the verdict is absent or unreadable: every caller reads empty as "unknown",
# never as "nothing to run" being verified.
lane_field() {
  node -e '
    let v; try { v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch { process.exit(0); }
    const out = (0, eval)("(v) => (" + process.argv[2] + ")")(v);
    process.stdout.write(typeof out === "string" ? out : JSON.stringify(out));
  ' "$RUN_DIR/lane-$1.json" "$2" 2>/dev/null || true
}

lane_tests() { local n; n="$(lane_field "$1" v.tests)"; [[ "$n" =~ ^[0-9]+$ ]] && printf '%s' "$n" || printf '0'; }

# What a lane will run, and whether its listing holds every file that declares a test for
# it: listed under the lane's own flag, declared on disk under the same flag and --grep,
# and compared. The same two halves the shards' check has (#1812), per lane.
lane_prep() {
  local lane="$1" flag filter areas="" alt
  flag="$(node scripts/lane-selection.mjs flag "$lane")" || die "could not read the $lane lane's flag."
  if [ -n "$STABLE_AREAS" ]; then
    # shellcheck disable=SC2086  # one tag per word, already checked by check_stable_areas
    alt="$(printf '%s\n' $STABLE_AREAS | sort -u | paste -sd '|' -)"
    areas="(?<!\S)(?:${alt})(?!\S)"
  fi
  filter="$(node scripts/lane-selection.mjs filter "$lane" ${areas:+"--grep=$areas"})" || die "could not compose the $lane lane's --grep."
  printf '%s' "$filter" > "$RUN_DIR/lane-$lane.grep"
  env "$flag=1" npx playwright test --grep "$filter" --list --pass-with-no-tests --reporter=json \
    > "$RUN_DIR/lane-$lane-list.json" 2> "$RUN_DIR/logs/lane-$lane-list.log" \
    || warn "the $lane lane's listing failed — its verdict will say it is unverified (see logs/lane-$lane-list.log)."
  npx ts-node scripts/declared-stable-specs.ts "--lane-env=$flag" "--grep=$filter" \
    > "$RUN_DIR/lane-$lane-declared.json" 2>> "$RUN_DIR/logs/lane-$lane-list.log" \
    || warn "could not derive the $lane lane's declared spec set — its verdict will say it is unverified."
  node scripts/lane-selection.mjs select "$lane" "$RUN_DIR/lane-$lane-list.json" "$RUN_DIR/lane-$lane-declared.json" \
    > "$RUN_DIR/lane-$lane.json" || warn "could not decide what the $lane lane runs."
  info "lane $lane: $(lane_tests "$lane") test(s) in $(lane_field "$lane" v.files.length) file(s)$( [ "$(lane_tests "$lane")" = 0 ] && printf ' — nothing promoted to @stable, nothing to start')"
  [ "$(lane_field "$lane" v.verified)" = "true" ] || warn "lane $lane: listing NOT verified — $(lane_field "$lane" v.reason)"
  [ "$(lane_field "$lane" 'v.unexpected.length')" = "0" ] \
    || warn "lane $lane: listed but not declared on disk: $(lane_field "$lane" "v.unexpected.join(', ')") — its missing list is a lower bound (#1812)."
}

# A round starts only when the lane's listing found tests, so it runs WITHOUT
# --pass-with-no-tests: a round that collects zero where the listing found N (#1764's
# shape, per lane — the round runs from a working copy, not from the listed clone)
# exits non-zero and is red, never a valid empty blob.
#
# One round of a lane run, in the CURRENT directory against PLAYWRIGHT_BASE_URL: the
# lane's flag and --grep over the run's files, its blob renamed lane-<lane>-<run>-* into
# all-blobs (outside the shards' count), and its exit status recorded for the merge and
# the verdict. Returns the round's status.
run_lane_round() {
  local lane="$1" run="$2" files="$3" log="$4" wd flag filter blobdir rc=0 blob found=0
  wd="$(pwd)"
  flag="$(node scripts/lane-selection.mjs flag "$lane")" || return 1
  filter="$(cat "$RUN_DIR/lane-$lane.grep")"
  blobdir="$wd/blob-lane-$lane-$run"
  rm -rf "$blobdir"
  info "lane $lane/$run: running $(lane_field "$lane" "(v.runs.find((r) => r.name === '$run') || {}).tests || 0") test(s)"
  # PW_SHARD_FILE_LEVEL is what makes playwright.config.ts write a blob at all; the
  # destructive round inherits it from its shard and a serving variant does not, so
  # it is set here, for every round (measured: the first serving round wrote JSON to
  # its log and no blob).
  # shellcheck disable=SC2086  # $files is a space-separated list of spec paths
  ( env "$flag=1" PW_SHARD_FILE_LEVEL=1 PLAYWRIGHT_RETRIES="$RETRIES" PLAYWRIGHT_BLOB_OUTPUT_DIR="$blobdir" \
    npx playwright test --grep "$filter" $files ) >> "$log" 2>&1 || rc=$?
  for blob in "$blobdir"/*.zip; do
    [ -e "$blob" ] || continue
    cp "$blob" "$RUN_DIR/all-blobs/lane-$lane-$run-$(basename "$blob")"
    found=1
  done
  [ "$found" = "1" ] || err "lane $lane/$run: produced no blob."
  printf '%s\n' "$rc" > "$RUN_DIR/logs/lane-$lane-$run.status"
  [ "$rc" = "0" ] && info "lane $lane/$run: OK" || warn "lane $lane/$run: FAILED (exit $rc, see $log)"
  return "$rc"
}

# The destructive lane on a shard's backend once its @stable round is over: runs only on
# DESTRUCTIVE_SHARD, and only when the lane selected something. Prints the shard's status
# after it — the round's own, or non-zero when the lane failed — so a destructive failure
# reaches phase_shards' TEST_JOB_FAILED like any test of the shard.
destructive_after_round() {
  local idx="$1" status="$2" log="$3" files
  if [ "$idx" = "$DESTRUCTIVE_SHARD" ] && lane_enabled destructive && [ "$(lane_tests destructive)" != "0" ]; then
    files="$(lane_field destructive "v.runs.length ? v.runs[0].files.join(' ') : ''")"
    run_lane_round destructive destructive "$files" "$log" >&2 || { [ "$status" != "0" ] || status=1; }
  fi
  printf '%s' "$status"
}

# The lanes with variants (serving, then background): each variant on LANE_PORT, one
# after the other, on the run's own served artifact with the variant's instance
# environment, and a `langflow worker` beside it when the variant asks for one. After
# the shards, so their backends never compete. A variant whose backend or worker does
# not come up records no blob, and the merge names it.
VARIANT_LANES="serving background"
phase_lanes() {
  local lane run env worker files rc
  for lane in $VARIANT_LANES; do
    lane_enabled "$lane" || continue
    [ "$(lane_tests "$lane")" != "0" ] || { info "lane $lane: nothing selected, no variant started"; continue; }
    log "Running the $lane lane"
    while IFS=$'\t' read -r run env worker files; do
      [ -n "$run" ] || continue
      rc=0
      [ "$env" = "-" ] && env=""
      # stdin from /dev/null: the loop reads its runs from stdin, and anything in a
      # variant that read it would swallow the next variants.
      ( run_variant "$lane" "$run" "$env" "$worker" "$files" ) < /dev/null || rc=$?
      [ "$rc" = "0" ] || TEST_JOB_FAILED=1
    done < <(node scripts/lane-selection.mjs runs "$RUN_DIR/lane-$lane.json")
  done
  cd "$REPO_DIR"
}

run_variant() {
  local lane="$1" run="$2" env="$3" worker="$4" files="$5" port="$LANE_PORT" host wd log status=0 kv extra=""
  host="$(target_reach_host)"
  wd="$RUN_DIR/shard-lane-$lane-$run"
  log="$RUN_DIR/logs/lane-$lane-$run.log"
  : > "$log"
  # The variant's switches, quoted for the far side's shell like every launch value.
  for kv in $env; do extra="$extra${kv%%=*}=$(shq "${kv#*=}") "; done
  BACKEND_EXTRA_ENV="$extra"
  start_backend_for_shard "lane-$lane-$run" "$port" || { printf '1\n' > "$RUN_DIR/logs/lane-$lane-$run.status"; return 1; }
  # Stopped on ANY exit of this subshell, a `set -e` abort included: a variant that
  # dies with its backend up leaves the port taken, and the next variant's starter
  # then refuses (measured on the first live run of the serving lane). The worker
  # first: it holds the instance's database. Expanded NOW: the trap fires after this
  # function returns, when its locals are gone.
  # shellcheck disable=SC2064
  trap "target_ssh $(shq "LANGFLOW_PORT=$port bash -s") < $(shq "$REPO_DIR/scripts/stop-langflow-worker.sh") >> $(shq "$log") 2>&1 || true; target_ssh $(shq "$(backend_stop_env "$port") bash -s") < $(shq "$REPO_DIR/$(backend_stopper)") >> $(shq "$log") 2>&1 || true" EXIT
  if [ "$worker" = "worker" ]; then
    # On the instance's own state and database, with the variant's switches and the
    # command that serves the instance (scripts/start-langflow-worker.sh derives the
    # worker's from it).
    if ! target_ssh "PATH=\$HOME/.local/bin:\$PATH $(target_cmd_env)${extra}LANGFLOW_PORT=$port bash -s" < "$REPO_DIR/scripts/start-langflow-worker.sh" >> "$log" 2>&1; then
      err "lane $lane/$run: the worker did not start (see logs/lane-$lane-$run.log)."
      printf '1\n' > "$RUN_DIR/logs/lane-$lane-$run.status"
      return 1
    fi
    info "lane $lane/$run: worker ready beside port $port"
  fi
  prepare_shard_workdir "lane-$lane-$run"
  cd "$wd"
  export CI=true PLAYWRIGHT_BASE_URL="http://${host}:${port}/"
  run_lane_round "$lane" "$run" "$files" "$log" || status=$?
  return "$status"
}

# The lanes' share of the merge's completeness: every run a lane selected must have left
# its blob. Sets LANES_COMPLETE and LANES_MISSING, and LANES_SUMMARY for the metadata.
lanes_merge_guard() {
  LANES_COMPLETE=true; LANES_MISSING=""; LANES_SUMMARY=""
  local lane run
  for lane in $E2E_LANES; do
    LANES_SUMMARY="${LANES_SUMMARY:+$LANES_SUMMARY }$lane=$(lane_tests "$lane")"
    for run in $(lane_field "$lane" "v.runs.map((r) => r.name).join(' ')"); do
      if ! compgen -G "$RUN_DIR/all-blobs/lane-$lane-$run-*.zip" > /dev/null; then
        LANES_COMPLETE=false
        LANES_MISSING="${LANES_MISSING:+$LANES_MISSING }$lane/$run"
      fi
    done
  done
  [ "$LANES_COMPLETE" = "true" ] || warn "lane blob(s) missing: $LANES_MISSING — those lane runs died before reporting."
  return 0
}

phase_prep() {
  log "Computing the duration-balanced shard matrix"

  case "$SHARDS" in '' | *[!0-9]*) SHARDS=4 ;; esac
  [ "$SHARDS" -ge 1 ] || SHARDS=4

  # WHICH SUITE THIS LISTING WILL SEE, said before it is partitioned (#1813).
  #
  # Run HERE — same shell, same working directory, immediately before the `--list` it
  # describes — and that placement is the whole contract. `.env` is read relative to the
  # working directory by the same `dotenv.config()` playwright.config.ts makes, so a
  # report produced anywhere else would describe an environment this listing does not
  # have. The report carries NAMES only; no key's value is ever read out.
  #
  # That placement has a COST, stated because it looks like an oversight next to
  # phase_hygiene's "cheaper to refuse up front": phase_services has already brought up
  # one Langflow per shard by the time this runs, so a REQUIRE_PROVIDER_KEYS=1 refusal
  # pays the full bring-up and teardown before aborting on something knowable at
  # preflight. It stays here anyway. Resolving earlier and listing later would leave two
  # points that must agree about one environment, and the day `--list` moves, an
  # adjacent resolver moves with it while a preflight one silently stops describing it.
  # The cost is one wasted bring-up, on a lane that has opted into refusing, on a day it
  # is already failing; the property is that this report cannot describe another run.
  local gate gate_rc=0
  gate="$(npx ts-node scripts/collection-gate-keys.ts)" || gate_rc=$?
  if [ "$gate_rc" != "0" ]; then
    # An unanswerable gate is worse than a narrow one: the run cannot state which suite
    # it partitioned, so every count it produces is uninterpretable next to the Actions
    # lane's. That is the comparison this whole script exists for, so it stops.
    die "could not resolve the collection-gating provider keys (exit $gate_rc) — this run cannot say which suite it is about to partition."
  fi
  COLLECTION_GATE_KEYS="$(printf '%s\n' "$gate" | sed -n 's/^present=//p')"
  COLLECTION_GATE_KEYS_ABSENT="$(printf '%s\n' "$gate" | sed -n 's/^absent=//p')"
  local gate_complete gate_summary
  gate_complete="$(printf '%s\n' "$gate" | sed -n 's/^complete=//p')"
  gate_summary="$(printf '%s\n' "$gate" | sed -n 's/^summary=//p')"

  # An exit code is not the only way this can fail to answer. The resolver guarantees
  # at least one key name on one side — it refuses to report an empty derivation at all
  # — so BOTH lists coming back empty means the parse missed, not that the environment
  # is bare. Left alone it fails in two directions at once: `gate_complete` is empty
  # too, which demotes a fully-keyed lane to `narrow` (or refuses it outright under
  # REQUIRE_PROVIDER_KEYS=1), and the row is appended with no block, so it reads as
  # "this run never measured its gate" — the exact state the two-variable pair exists to
  # distinguish from "measured and resolved nothing".
  if [ -z "${COLLECTION_GATE_KEYS}${COLLECTION_GATE_KEYS_ABSENT}" ]; then
    die "the collection-gate report named no key at all — its field names and this parse have drifted, so the gate is unknown rather than empty."
  fi
  info "$gate_summary"

  case "$(collection_gate_plan "$gate_complete")" in
    refuse)
      err "the listing would resolve ${COLLECTION_GATE_KEYS:-no provider key at all}; absent: ${COLLECTION_GATE_KEYS_ABSENT}."
      err "A spec file generated entirely from a missing key collects zero tests, leaves"
      err "the partition, and is run by no shard — not skipped, not red, absent. The"
      err "verdict would then differ from the Actions lane's for a reason that is not the"
      err "product, which is the one difference this lane must never produce silently."
      err "Put the key in this clone's .env (or export it), or accept the narrower"
      err "comparison with REQUIRE_PROVIDER_KEYS=0, which records what it costs."
      die "a collection-gating provider key is missing"
      ;;
    narrow)
      # Not a failure and not a footnote. The run declares what it is comparing, and the
      # key set travels into the metadata and the history row below, so the day a
      # test-count difference shows up the comparator can name this instead of
      # hypothesising a catalog — the mis-attribution #1764 records twice.
      warn "listing a NARROWER suite than a fully-keyed lane: ${COLLECTION_GATE_KEYS_ABSENT} absent."
      warn "Whole spec files generated from those keys collect zero tests and enter no"
      warn "shard, so this run's test counts are not comparable to a lane that has them"
      warn "unless the difference is read as this. The key set is recorded with the"
      warn "verdict. What it buys is a comparison whose COUNTS are not comparable to a"
      warn "fully-keyed lane — it is not a licence to report this lane green over specs it"
      warn "did not run: if a whole spec file is generated from an absent key, the"
      warn "completeness check at the end NAMES it and FAILS the run. Set the key, or"
      warn "accept a red verdict. REQUIRE_PROVIDER_KEYS=1 refuses up front instead."
      ;;
  esac

  # `--list` stdout is a machine contract: playwright.config.ts sends its warnings to
  # stderr precisely because of this (#1024).
  STABLE_GREP="$(stable_grep)" || die "could not compose the --grep for STABLE_AREAS='$STABLE_AREAS'."
  [ -n "$STABLE_AREAS" ] && info "grep: $STABLE_GREP"
  npx playwright test --grep "$STABLE_GREP" --list --reporter=json > "$RUN_DIR/stable-list.json"
  # How many spec files and tests the listing selected, and per area which select none.
  # Read from the listing itself, so it is what Playwright will run.
  local listed files tests empty_areas
  listed="$(node -e '
    const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const areas = (process.argv[2] || "").split(/\s+/).filter(Boolean);
    const files = new Set(); let tests = 0; const per = Object.fromEntries(areas.map((a) => [a, 0]));
    const walk = (s) => {
      for (const sp of s.specs || []) {
        const tags = new Set((sp.tags || []).map((t) => "@" + String(t).replace(/^@/, "")));
        // The partitioner counts a spec by its @stable TAG (partition-shards.mjs,
        // stableFilesFromReport); counting the same way keeps the shard count its own.
        if (!tags.has("@stable")) continue;
        files.add(sp.file); tests += (sp.tests || []).length;
        for (const a of areas) if (tags.has(a) || new RegExp("(?<!\\S)" + a + "(?!\\S)", "i").test(sp.title)) per[a] += (sp.tests || []).length;
      }
      for (const c of s.suites || []) walk(c);
    };
    for (const s of j.suites || []) walk(s);
    process.stdout.write([files.size, tests, areas.filter((a) => per[a] === 0).join(" ")].join("\t"));' \
    "$RUN_DIR/stable-list.json" "$STABLE_AREAS" 2>/dev/null || true)"
  IFS=$'\t' read -r files tests empty_areas <<< "$listed"
  if [ -n "$STABLE_AREAS" ]; then
    # A count that failed would drop a mistyped area silently and shard too wide.
    [[ "${files:-}" =~ ^[0-9]+$ ]] && [[ "${tests:-}" =~ ^[0-9]+$ ]] \
      || die "could not count what the areas $STABLE_AREAS select in $RUN_DIR/stable-list.json."
    # Areas that select nothing would run every shard green over zero tests, or quietly
    # drop the area named wrong. Said in these words, which the on-demand executor
    # reads as the request's fault.
    [ -n "$empty_areas" ] && die "the areas $empty_areas select no @stable test in this suite."
    info "areas select ${tests:-an unknown number of} @stable test(s) in ${files:-?} file(s)"
  fi
  # Never more shards than files: a shard with none is skipped, and its missing blob
  # would read as an INCOMPLETE run. Only a narrowed run gets that small; the whole
  # @stable has far more files than shards.
  local partition_shards
  partition_shards="$(shards_for_files "${files:-}" "$SHARDS")"
  [ "$partition_shards" = "$SHARDS" ] || info "only $files spec file(s): $partition_shards shard(s) instead of $SHARDS"

  # Which timings balance the matrix: the ledger's own with USE_LEDGER_DURATIONS=1
  # (the VM daily, since the Actions daily stopped, #2159), the tracked file otherwise.
  local durations
  durations="$(durations_table)"
  info "durations: $durations"
  # The table as it was read, kept with the run: the ledger's is rewritten at the end of
  # every run, so a lane that wants this run's partition later (the OpenShift lane, #2642)
  # has nothing else to read it from.
  cp -f "$durations" "$RUN_DIR/spec-durations.used.json" 2>/dev/null \
    || warn "could not keep the durations table with the run ($RUN_DIR/spec-durations.used.json)"

  # WHETHER THAT LISTING CONTAINED EVERY SPEC FILE THAT DECLARES ONE (#1812/#1818).
  #
  # The gate above says which suite this environment would list. It cannot say whether
  # the listing then produced it: a spec generated at COLLECTION time from something
  # the environment did not supply collects zero tests, leaves the partition and is run
  # by no shard — not skipped, not red, ABSENT, with `--pass-with-no-tests` keeping
  # every shard green and no row in the merged report to be missing from (#1764). The
  # declaration is the other half: every spec file under `tests/` that declares an
  # `@stable` test, read from the AST, diffed against what was actually listed.
  #
  # NOT fatal here, and the asymmetry with the gate three blocks up is deliberate
  # rather than an oversight. The gate is an INPUT to every count this run produces, so
  # an unanswerable one makes the whole comparison uninterpretable and the run stops.
  # This is an AUDIT of the listing, and `phase_verdict` — which runs last, after the
  # report, the metadata and the history row are all written — can fail the run on it
  # without throwing away the artefacts that make the day diagnosable. That is the same
  # placement the Actions lane chose for the same reason, and an audit that aborts the
  # run it audits is the shape #1812 spent a review round removing.
  #
  # The `if !` is what keeps a broken derivation from tripping `set -e`; it degrades to
  # UNVERIFIED instead. An empty or truncated file is refused by `compareListing`, so
  # the two failures land in the same place. (This said "`|| true`" until #1826 — the
  # Actions-side copy of the same sentence was corrected and this one was not, which is
  # the two-copies-drift shape the repo keeps recording.)
  # With areas, only the @stable files THEY select are owed to the listing; the rest of
  # @stable is left out on purpose, not lost.
  if ! npx ts-node scripts/declared-stable-specs.ts ${STABLE_AREAS:+"--grep=$STABLE_GREP"} > "$RUN_DIR/declared-specs.json"; then
    warn "could not derive the declared @stable spec set — this run cannot verify that its"
    warn "listing contained every spec file that declares one (#1812). The verdict fails on"
    warn "it at the end; the run continues so the day is still diagnosable."
  fi

  node scripts/partition-shards.mjs matrix \
    "$RUN_DIR/stable-list.json" "$durations" "$partition_shards" \
    --declared "$RUN_DIR/declared-specs.json" > "$RUN_DIR/matrix.json"

  SHARD_TOTAL="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).shard_total" "$RUN_DIR/matrix.json")"
  info "$SHARD_TOTAL shard(s)"

  # Read back as three shell variables, because `phase_verdict` and the two records
  # below are the consumers and none of them should re-parse the matrix. `verified`
  # is stringified as `true`/`false` and read FAIL-CLOSED downstream, so a shape change
  # that dropped the field leaves the empty string — which is not `true`.
  local listing
  listing="$(listing_verdict_from "$RUN_DIR/matrix.json")"
  LISTING_VERIFIED="$(printf '%s\n' "$listing" | sed -n 's/^LISTING_VERIFIED=//p')"
  LISTING_MISSING="$(printf '%s\n' "$listing" | sed -n 's/^LISTING_MISSING=//p')"
  LISTING_UNEXPECTED="$(printf '%s\n' "$listing" | sed -n 's/^LISTING_UNEXPECTED=//p')"

  local lane
  for lane in $E2E_LANES; do lane_prep "$lane"; done
}

# ---------------------------------------------------------------------------
# SHARD — one job of the `test` matrix
# ---------------------------------------------------------------------------

# Where THIS machine reaches the backend. One answer, because it feeds three decisions
# that have to agree: the browser's base URL, the readiness probe, and whether the
# backend is told to bind wider than loopback. They were derived separately from
# LANGFLOW_TUNNEL, and a local target made them disagree — the probe said localhost, the
# browser said the private address, and the backend was listening on neither for the
# browser. That failure arrives as hundreds of product failures with a healthy probe in
# front of them, which is the shape this lane exists to never produce.
target_reach_host() {
  if [ "$TARGET_IS_LOCAL" = "1" ] || [ "$LANGFLOW_TUNNEL" = "1" ]; then
    printf '%s' localhost
  else
    printf '%s' "$TARGET_ADDR"
  fi
}

# The environment the starter is launched with, built in one place so it can be read
# without a machine. Everything in it is expanded by the shell on the TARGET side —
# local or remote, the same string either way.
backend_launch_env() {
  local port="$1"
  # The bind override exists for a backend reached from ANOTHER machine. Derived from the
  # same answer as the base URL and the probe, so the three cannot drift apart.
  local bind_env=""
  [ "$(target_reach_host)" = "localhost" ] || bind_env="LANGFLOW_BIND_HOST=$(target_reach_host) "
  # Since #1927 the starter needs no clone when the caller supplies the run command, and
  # naming one here would re-impose exactly what that change removed: a machine serving
  # the published distribution would still have to carry 4.9 GB of source it never runs.
  # Emptied rather than omitted, and that matters on the local path: ssh forwards no
  # environment, but a local child inherits the operator's. An exported LANGFLOW_SRC_REPO
  # would then put the starter back on the clone branch — build stamp and HEAD checks
  # against a tree that is not serving — which is exactly what #1927 removed. The
  # starter reads empty as "not given", so this neutralises an inherited value on both
  # paths without changing what a source run does.
  local repo_env="LANGFLOW_SRC_REPO= "
  [ -n "${LANGFLOW_SRC_RUN_CMD:-}" ] || repo_env="LANGFLOW_SRC_REPO=\${LANGFLOW_SRC_REPO:-\$HOME/langflow} "
  # BACKEND_EXTRA_ENV: a lane variant's instance switches (#2142), already quoted; empty
  # for every shard.
  printf '%s' "PATH=\$HOME/.local/bin:\$PATH ${repo_env}LANGFLOW_REQUIRE_BUILD_STAMP=$STAMP_REQUIRED $(mirrored_target_env)$(target_cmd_env)$(target_image_env "$port")${bind_env}${BACKEND_EXTRA_ENV:-}LANGFLOW_PORT=$port"
}

# Starts a backend on the target. A REMOTE one needs its ssh session HELD open, because
# the process does not survive a session that returns (see difference 2); a local one
# needs no holder at all. Either way the starter's stdout is the shard's log, so the
# readiness line and any failure land where the shard is read.
start_backend_for_shard() {
  local idx="$1" port="$2"
  local holder_log="$RUN_DIR/logs/shard-$idx-backend.log"
  local launch_env
  launch_env="$(backend_launch_env "$port")"
  if [ "$TARGET_IS_LOCAL" = "1" ]; then
    # No session to hold: the starter launches the server and returns, and a local child
    # outlives the shell that started it. The holder exists only because a remote process
    # dies with its ssh session.
    # Synchronous, so its exit status is the starter's own verdict — and it is READ.
    # Swallowing it would hand a backend the starter already killed to the probe loop
    # below, which would then spend its whole budget rediscovering that, doubling the
    # time to report and naming the wrong cause.
    if ! run_on_target_locally "$launch_env bash -s" < "$(backend_starter)" > "$holder_log" 2>&1; then
      err "shard $idx: the starter failed on this machine. Last lines:"
      tail -n 30 "$holder_log" >&2 || true
      return 1
    fi
  else
    # `sleep` outlives the run on purpose: the session must not close before the stop
    # script has run, and cleanup kills the holder afterwards.
    # shellcheck disable=SC2086
    ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 $TARGET_SSH_OPTS "$TARGET_SSH" \
      "$launch_env bash -s; sleep 86400" \
      < "$(backend_starter)" > "$holder_log" 2>&1 &
    HELD_SESSIONS+=("$!")
  fi

  local probe_host
  probe_host="$(target_reach_host)"
  local waited=0
  while [ "$waited" -lt "$BACKEND_START_TIMEOUT_S" ]; do
    if curl -sf --max-time 5 "http://${probe_host}:${port}/health_check" > /dev/null 2>&1; then
      info "shard $idx: backend ready on ${probe_host}:${port} after ${waited}s"
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  err "shard $idx: the backend did not answer in ${BACKEND_START_TIMEOUT_S}s. Last lines:"
  tail -n 30 "$holder_log" >&2 || true
  return 1
}

# One working copy per shard — see difference 4. node_modules is a symlink because
# copying hundreds of megabytes per shard buys nothing; everything else is a real
# copy because collect-models writes into it.
prepare_shard_workdir() {
  # Two statements, not one: `local` expands every argument before assigning any, so
  # `local idx="$1" wd=".../shard-$idx"` read the CALLER's idx — right for run_shard,
  # which has one, and `idx: unbound variable` for any other caller (#2142).
  local idx="$1"
  local wd="$RUN_DIR/shard-$idx"
  rm -rf "$wd"; mkdir -p "$wd"
  tar -cf - \
    --exclude=node_modules --exclude=.git --exclude=runs \
    --exclude=playwright-report --exclude=blob-report --exclude=test-results \
    -C "$REPO_DIR" . | tar -xf - -C "$wd"
  # A shard's provider health is its own sweep's, never the clone's (#1904). The file
  # is gitignored, so a copy left in "$REPO_DIR" by an earlier hand run would ride into
  # every shard and be read whenever that shard's collect-models fails before it
  # writes — an all-`active` record from days ago that now skips every provider spec
  # as stale, where Actions (a fresh checkout) has no file and fails open. Removed
  # after the copy rather than excluded from it: GNU and BSD tar match --exclude
  # differently, and this must behave the same on the VM and on a dev box.
  rm -f "$wd/tests/helpers/provider-setup/data/providers.json"
  ln -sfn "$REPO_DIR/node_modules" "$wd/node_modules"
}

run_shard() {
  local idx="$1" files="$2"
  local port=$((BASE_PORT + idx - 1))
  local host
  host="$(target_reach_host)"
  local base_url="http://${host}:${port}/"
  local wd="$RUN_DIR/shard-$idx"
  local pidfile="$RUN_DIR/logs/shard-$idx.pids"
  local log="$RUN_DIR/logs/shard-$idx.log"
  local status=0

  # First thing in the subshell, before anything that can fail: it inherited the
  # parent's EXIT trap, which stops every service of the run — one shard dying here
  # would take the others down with it. Replacing it also guarantees the background
  # recorders die with the shard even on a `set -e` abort.
  : > "$pidfile"
  trap 'while read -r p; do kill "$p" 2>/dev/null || true; done < "'"$pidfile"'"' EXIT

  start_backend_for_shard "$idx" "$port" || return 1
  prepare_shard_workdir "$idx"
  cd "$wd"

  local gh_env="$RUN_DIR/logs/shard-$idx.env"
  : > "$gh_env"

  export CI=true
  export PLAYWRIGHT_BASE_URL="$base_url"
  export PW_SHARD_FILE_LEVEL=1
  export PLAYWRIGHT_BLOB_OUTPUT_DIR="$wd/blob-report"
  export TOKENS_TIMEOUT_MS=8000 TOKENS_DETAIL_CAP=25 TOKENS_BUDGET_MS=15000
  # Both sides of the Ollama contract are the target's private address: the probe
  # runs here and reaches it over the network, and Langflow runs THERE and cannot use
  # loopback — its SSRF layer blocks it outright, whatever the allowlist says.
  if [ "$WITH_OLLAMA" = "1" ]; then
    export OLLAMA_BASE_URL="http://${TARGET_ADDR}:${OLLAMA_PORT}"
    export OLLAMA_BASE_URL_FROM_LANGFLOW="http://${TARGET_ADDR}:${OLLAMA_PORT}"
    export OLLAMA_TEST_MODEL="${OLLAMA_MODEL_RESOLVED:-llama3.2:1b}"
  fi
  # ABSENT, not empty. The specs resolve the endpoint with `??`, under which "" is a
  # value and does NOT fall through to the next link — the base stays empty and the
  # spec builds a broken URL that reads as a product failure.
  if [ -n "$ECHO_BASE_URL_RESOLVED" ]; then
    export ECHO_BASE_URL="$ECHO_BASE_URL_RESOLVED"
  else
    unset ECHO_BASE_URL
  fi

  # ---- Collect models ----------------------------------------------------
  # continue-on-error in the workflow (#980): a provider that will not configure is a
  # skip with a reason, not a red lane. Its outcome still feeds the gate below,
  # because it is what leaves the backend wedged (#922/#927).
  info "shard $idx: collect-models"
  local collect_outcome=success
  ( PLAYWRIGHT_RETRIES=0 PREFLIGHT_SKIP_CREDENTIALS=1 \
    npx playwright test tests/collect-models.spec.ts --reporter=line ) >> "$log" 2>&1 || collect_outcome=failure
  [ "$collect_outcome" = "success" ] || warn "shard $idx: collect-models failed (not blocking — see the log)."

  # ---- Health gate after collect-models ----------------------------------
  info "shard $idx: waiting for the backend to recover from the collect-models load"
  if ! WAIT_BASE_URL="$base_url" \
       WAIT_TIMEOUT_S="$RECOVER_TIMEOUT_S" \
       WAIT_NEXT_STEP_LABEL="the @stable round of shard $idx" \
       WAIT_ATTRIBUTION="NOT a test failure" \
       WAIT_COLLECT_MODELS_OUTCOME="$collect_outcome" \
       WAIT_PROBE_TIMEOUT_MS=8000 WAIT_INTERVAL_S=5 WAIT_HEARTBEAT_EVERY=6 \
       node scripts/wait-for-backend.mjs >> "$log" 2>&1; then
    err "shard $idx: the backend did not come back — aborting this shard (see logs/shard-$idx.log)."
    return 1
  fi

  # ---- Background recorders ----------------------------------------------
  WATCH_URL="http://${host}:${port}/api/v1/version" \
  WATCH_OUT="$wd/backend-liveness.jsonl" \
  WATCH_INTERVAL_MS=2000 WATCH_TIMEOUT_MS=4000 WATCH_MAX_SECONDS=3600 \
    nohup node scripts/watch-backend.mjs > "$RUN_DIR/logs/shard-$idx-liveness.log" 2>&1 &
  local liveness_pid=$!
  echo "$liveness_pid" >> "$pidfile"

  # Provider rotation by weekday (#1185), or the DECLARED provider when there is one.
  # Writes MODEL_TEST_ID/MODEL_TEST_PROVIDER. A refused declaration ends the shard
  # here: running the agent specs against some other provider is the silent swap the
  # declaration exists to rule out.
  pin_model_target "$idx" "$gh_env" "$log" || return 1
  # shellcheck disable=SC1090
  if [ -s "$gh_env" ]; then set -a; . "$gh_env"; set +a; fi
  # What this shard's agent specs run against, as they will read it: the pinned
  # provider and model, or both empty when nothing is pinned and every active provider
  # runs. Written before the round, so a shard that dies in it still says. The run's
  # one answer is model_used_target's (#2226).
  # Written whole and renamed, so a shard killed mid-write leaves no half line; and
  # guarded, because a diagnostic must never cost the shard its round.
  { printf '%s\t%s\n' "${MODEL_TEST_PROVIDER:-}" "${MODEL_TEST_ID:-}" > "$RUN_DIR/logs/shard-$idx.model-target.tmp" \
      && mv -f "$RUN_DIR/logs/shard-$idx.model-target.tmp" "$RUN_DIR/logs/shard-$idx.model-target"; } 2>/dev/null \
    || warn "shard $idx: could not record its provider (the run's will read as unknown or partial)"

  TOKENS_BASE_URL="http://${host}:${port}" \
  TOKENS_OUT="$wd/token-probes-${idx}.jsonl" \
  TOKENS_INTERVAL_MS=15000 TOKENS_MAX_SECONDS=3600 \
    nohup node scripts/watch-tokens.mjs > "$RUN_DIR/logs/shard-$idx-tokens.log" 2>&1 &
  local tokens_pid=$!
  echo "$tokens_pid" >> "$pidfile"

  # ---- The round ----------------------------------------------------------
  info "shard $idx: running @stable"
  # shellcheck disable=SC2086
  ( PLAYWRIGHT_RETRIES="$RETRIES" \
    TOKENS_ATTRIB="$wd/token-attrib-${idx}.jsonl" \
    npx playwright test --grep "$STABLE_GREP" --pass-with-no-tests $files ) >> "$log" 2>&1 || status=$?

  # ---- Collection (what upload-artifact did) ------------------------------
  kill "$liveness_pid" 2>/dev/null || true
  sleep 3
  mkdir -p "$RUN_DIR/all-liveness/liveness-$idx"
  WATCH_OUT="$wd/backend-liveness.jsonl" \
  WATCH_SUMMARY="$RUN_DIR/all-liveness/liveness-$idx/backend-liveness.json" \
  WATCH_LABEL="$idx" WATCH_FILES="$files" \
    node scripts/watch-backend.mjs --summarize >> "$log" 2>&1 || true
  cp "$wd/backend-liveness.jsonl" "$RUN_DIR/all-liveness/liveness-$idx/" 2>/dev/null || true

  kill "$tokens_pid" 2>/dev/null || true
  sleep 10
  cp "$wd/token-probes-${idx}.jsonl" "$RUN_DIR/all-tokens/" 2>/dev/null || true
  cp "$wd/token-attrib-${idx}.jsonl" "$RUN_DIR/all-tokens/" 2>/dev/null || true
  printf '%s' "${MODEL_TEST_PROVIDER:-}" > "$RUN_DIR/all-tokens/token-provider-${idx}.txt"

  # The version this shard's instance actually served, captured as the RAW body and
  # named the way the Actions lane names it, in the directory the Actions lane
  # collects the same per-shard facts into. One reader parses both (#1731).
  curl -sf --connect-timeout 5 --max-time 15 "http://${host}:${port}/api/v1/version" \
    > "$RUN_DIR/all-tokens/version-$idx.json" 2>/dev/null || true

  # Blobs renamed per shard: without --shard Playwright names them all alike, and the
  # merge reads the whole directory regardless of file name.
  local blob found=0
  for blob in "$wd/blob-report"/*.zip; do
    [ -e "$blob" ] || continue
    cp "$blob" "$RUN_DIR/all-blobs/shard-${idx}-$(basename "$blob")"
    found=1
  done
  [ "$found" = "1" ] || err "shard $idx: produced no blob."

  # The destructive lane (#2142), on this backend now that its own round is over: the
  # specs mutate instance-global state, so nothing else may share the instance.
  status="$(destructive_after_round "$idx" "$status" "$log")"

  target_ssh "$(backend_stop_env "$port") bash -s" < "$REPO_DIR/$(backend_stopper)" >> "$log" 2>&1 || true
  return $status
}

phase_shards() {
  log "Running $SHARD_TOTAL shard(s)"

  local pids=() idxs=() i files
  for i in $(seq 1 "$SHARD_TOTAL"); do
    files="$(node -p "
      const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));
      (m.include.find(s => String(s.shard) === process.argv[2]) || {}).files || ''
    " "$RUN_DIR/matrix.json" "$i")"
    if [ -z "$files" ]; then
      warn "shard $i has no files in the matrix — skipping."
      continue
    fi
    ( run_shard "$i" "$files" ) &
    pids+=("$!"); idxs+=("$i")
    # Staggered: four backends building and booting at once fight over the target's I/O.
    sleep 10
  done

  TEST_JOB_FAILED=0
  local n
  for n in "${!pids[@]}"; do
    if wait "${pids[$n]}"; then
      info "shard ${idxs[$n]}: OK"
    else
      TEST_JOB_FAILED=1
      warn "shard ${idxs[$n]}: FAILED"
    fi
  done
  cd "$REPO_DIR"
}

# ---------------------------------------------------------------------------
# MERGE — job `merge`
# ---------------------------------------------------------------------------

phase_merge() {
  log "Merging the shard reports"
  cd "$REPO_DIR"

  local outputs="$RUN_DIR/logs/merge-outputs.txt"
  : > "$outputs"

  # Guard 1 — did every expected shard produce a blob? (counts FILES)
  local found
  # The shards' blobs only: a scheduled lane's (lane-*.zip) would otherwise stand in for
  # a shard that died (#2142). Lanes have their own guard below.
  found="$(find "$RUN_DIR/all-blobs" -maxdepth 1 -name 'shard-*.zip' | wc -l | tr -d ' ')"
  SHARD_COMPLETE=true
  if [ "$found" -lt "$SHARD_TOTAL" ]; then
    warn "only $found/$SHARD_TOTAL blobs present — the merged report is INCOMPLETE (a shard died before reporting). Failures may be undercounted."
    SHARD_COMPLETE=false
  else
    info "$found/$SHARD_TOTAL blobs present"
  fi
  lanes_merge_guard

  # -c is not optional above one shard, and the reason is the per-shard working copy.
  # Each shard runs from its OWN copy of the tree (prepare_shard_workdir, because
  # collect-models writes into it), so Playwright records four different `testDir`
  # values and merge-reports refuses to combine them. The merge config names where the
  # tests actually live, so the merged report's paths are the repository's rather than
  # a per-shard copy's. See playwright.merge.config.ts. (#1726)
  local merge_log="$RUN_DIR/logs/merge.log"
  MERGE_OK=true
  if ! PLAYWRIGHT_JSON_OUTPUT_NAME="$RUN_DIR/results.json" \
       PLAYWRIGHT_HTML_REPORT="$RUN_DIR/playwright-report" \
       npx playwright merge-reports --reporter=html,json \
         -c "$REPO_DIR/playwright.merge.config.ts" "$RUN_DIR/all-blobs" > "$merge_log" 2>&1; then
    # NAMED, not left to `set -e`. Aborting here spent the whole test time and then
    # died at the last phase without a word: no verdict, nothing appended, and — since
    # phase_publish never ran — no Slack message either. The day ended in silence.
    #
    # It does not return. Guard 2 below is written for exactly this state ("there is
    # no readable report"), and letting it run is what turns a merge failure into a
    # red verdict that still reaches publish. Aborting bypassed the guard that exists
    # for the case. (#1726)
    MERGE_OK=false
    err "merge-reports FAILED with $found/$SHARD_TOTAL blob(s) present, so this run has NO merged report."
    err "The shards ran; what failed is combining them. Last lines of $merge_log:"
    tail -n 15 "$merge_log" >&2 || true
  fi

  # Secrets out of the merged report, BEFORE anything reads it (#2486). Playwright
  # redacts nothing: the report's traces carry every provider key a retried spec sent
  # or typed, and results.json carries error messages that can print request headers
  # (#2485). Everything downstream copies from these two: the evidence upload, the QA
  # Platform payload, the umbrella body on the destination, and the history row this
  # lane commits to the PUBLIC source repository. Scrubbing here covers all of them at
  # once; scrubbing at each consumer would leave the next one uncovered.
  #
  # The values come from the same place the shards got them: this clone's .env plus the
  # exported environment (see REQUIRE_PROVIDER_KEYS above for why there is no secrets
  # store). The two paths are scrubbed in separate runs, results.json FIRST: its
  # consumers run whatever happens here (a run without its results.json has no verdict
  # at all), so a crash while handling the much larger report must not leave it
  # unscrubbed. Only the evidence is withheld on a failure (phase_publish reads
  # SCRUB_REPORT_OK).
  #
  # No --require-secrets here, deliberately, unlike the Actions lanes: there the secrets
  # JSON always carries the run's token, so an empty set is a wiring fault; here the
  # scrubber reads the very sources the shards read their keys from, so "no secret
  # known" means the shards had none to leak.
  if [ -f "$RUN_DIR/results.json" ]; then
    node scripts/scrub-secrets.mjs --dotenv "$REPO_DIR/.env" "$RUN_DIR/results.json" \
      || err "secrets could not be removed from results.json — the history row, the payload and the umbrella are built from it. The scrubber's report is above this line."
  fi
  SCRUB_REPORT_OK=false
  if [ -d "$RUN_DIR/playwright-report" ]; then
    if node scripts/scrub-secrets.mjs --dotenv "$REPO_DIR/.env" "$RUN_DIR/playwright-report"; then
      SCRUB_REPORT_OK=true
    else
      err "secrets could not be removed from the HTML report — it will NOT be uploaded. The scrubber's report is above this line."
    fi
  fi

  # Guard 2 — does the report contain RESULTS? A valid, empty blob passes guard 1 and
  # reaches triage looking benign (#1012). It also answers for a merge that failed
  # outright: no results.json is "unreadable", never green.
  PLAYWRIGHT_JSON="$RUN_DIR/results.json" GITHUB_OUTPUT="$outputs" \
    node scripts/check-run-integrity.mjs || true
  RUN_EMPTY="$(gh_out "$outputs" empty)";     RUN_EMPTY="${RUN_EMPTY:-true}"
  RUN_PARTIAL="$(gh_out "$outputs" partial)"; RUN_PARTIAL="${RUN_PARTIAL:-false}"
  RUN_UNREADABLE="$(gh_out "$outputs" unreadable)"
  RUN_TESTS="$(gh_out "$outputs" tests_total)"
  RUN_ERRORS="$(gh_out "$outputs" report_errors)"
  RUN_FIRST_ERROR="$(gh_out "$outputs" first_error)"

  # Mid-run backend outages: the cause has to come BEFORE the per-test material, or
  # triage starts from the collateral specs (#1030).
  # OUTAGE_ATTEMPTS_OUT is the per-attempt half of the same measurement (#1763),
  # and it has to be written HERE because this is the only step that knows which
  # shard ran which spec. The history append below reads it back; without it the
  # row carries the per-shard aggregate only, and a triage recomputing recurrence
  # 30 days later has nothing per attempt to read (the liveness artifacts are
  # 7-day). Both lanes write the field or the comparator sits permanently on
  # UNVERIFIED, which reads like a check and is not one.
  LIVENESS_DIR="$RUN_DIR/all-liveness" PLAYWRIGHT_JSON="$RUN_DIR/results.json" \
  SHARD_TOTAL="$SHARD_TOTAL" GITHUB_OUTPUT="$outputs" \
  OUTAGE_ATTEMPTS_OUT="$RUN_DIR/outage-attempts.json" \
    node scripts/report-backend-outages.mjs || true
  LIVENESS_MEASURED="$(gh_out "$outputs" measured)"
  LIVENESS_WEDGED="$(gh_out "$outputs" wedged)"
  LIVENESS_MD="$(gh_out "$outputs" summary_md)"
  LIVENESS_OUTAGES="$(gh_out "$outputs" outages_total)"
  LIVENESS_DOWN_SECONDS="$(gh_out "$outputs" down_seconds_total)"

  # The version that actually served. Sweeping every shard avoids ending up without
  # one just because shard 1 was the one that died.
  # The version, and then the rest of what the sweep saw. One version is what the row
  # used to carry, and on a sharded run it need not describe the whole run: the shards
  # pull `:latest` independently, so a nightly published mid-run leaves two of them on
  # two builds and `compare-lane-verdicts.mjs` compared two single values for equality
  # (#1964). Both lanes write the sweep, or the comparator sits permanently on "one
  # lane does not measure this" — the reachability trap `langflow_version` itself
  # documents.
  # `|| true` on each read, for the reason `resolve_served_version` carries its own:
  # `gh_out` guards the file's EXISTENCE and then reads it unguarded, so a file that
  # exists and cannot be read (a root-owned leftover under a reused RUN_ID) throws
  # EACCES — and under `set -e` a command substitution's status becomes the
  # assignment's, which takes phase_merge, its metadata, the history row and the
  # publish with it. Measured on the first version of this block: `exit=1`, no
  # run-metadata.json, nothing after phase_merge ran. The function was written to
  # keep that from happening and then three of its lines were lifted OUT of it.
  local sweep_out
  sweep_out="$(served_version_out)"
  LANGFLOW_VERSION="$(resolve_served_version "$sweep_out")"
  LANGFLOW_VERSION_EXPECTED="$(gh_out "$sweep_out" expected || true)"
  LANGFLOW_VERSION_ANSWERED="$(gh_out "$sweep_out" answered || true)"
  LANGFLOW_VERSION_SILENT="$(gh_out "$sweep_out" silent || true)"
  LANGFLOW_VERSIONS="$(gh_out "$sweep_out" versions || true)"

  # The comparison this step exists for. A mismatch is now FATAL by default: the run
  # placed the clone itself a few phases ago, so the two sides disagreeing means
  # something actually went wrong — the placement did not take, or the target answered
  # for an instance this run did not start. Producing a comparison anyway would file
  # product changelog as an environment difference, which is the failure this whole
  # step exists to remove. REQUIRE_TARGET_VERSION=0 goes back to reporting only.
  TARGET_VERSION_MATCH="unchecked"; TARGET_VERSION_REASON=""
  if [ "$CHECK_TARGET_VERSION" = "1" ] && [ -n "$TARGET_EXPECTED_VERSION" ]; then
    local compared
    compared="$(node scripts/resolve-target-version.mjs --compare "$TARGET_EXPECTED_VERSION" "${LANGFLOW_VERSION:-}" "$TARGET_RESOLUTION" 2>/dev/null || true)"
    TARGET_VERSION_MATCH="${compared%%	*}"
    TARGET_VERSION_REASON="${compared#*	}"
    case "$TARGET_VERSION_MATCH" in
      yes | cycle) info "target version: $TARGET_VERSION_MATCH — $TARGET_VERSION_REASON" ;;
      no)
        warn "TARGET VERSION MISMATCH (by $TARGET_RESOLUTION) — $TARGET_VERSION_REASON"
        if [ "$TARGET_RESOLUTION" = "declared" ] && [ "$(declared_form)" = published-image ]; then
          warn "The image's tag names the declared version but it served another one, so the"
          warn "tag and the image disagree. Nothing this run measured can be read as a result"
          warn "about $LANGFLOW_IMAGE."
        elif [ "$TARGET_RESOLUTION" = "declared" ] && [ -z "$TARGET_EXPECTED_SHA" ]; then
          warn "The venv was installed as the declared version but served another one, so"
          warn "the instance is not the venv's. Nothing this run measured can be read as a"
          warn "result about langflow==$TARGET_EXPECTED_VERSION."
        elif [ "$TARGET_RESOLUTION" = "declared" ]; then
          warn "The image carries the declared commit's label but served another version, so"
          warn "the declaration or the build is wrong. Nothing this run measured can be read"
          warn "as a result about ${TARGET_EXPECTED_REF:-that branch}."
        else
          warn "Every product difference between those two lands in this run's verdict, and"
          warn "the comparison with the Actions daily will read it as an environment"
          warn "divergence. Move the clone to $TARGET_EXPECTED_REF and rebuild before"
          warn "treating today's differences as findings."
        fi
        ;;
      *) warn "target version: could not be compared — $TARGET_VERSION_REASON" ;;
    esac
  fi

  # The provider and model the run used (#2226), beside the declared ones below; and
  # the same line alone in model-used, for the on-demand executor, which reads plain
  # files from the run and parses no JSON.
  local model_used
  model_used="$(model_used_target)"
  MODEL_USED_PROVIDER="${model_used%%$'\t'*}"; MODEL_USED_ID="${model_used#*$'\t'}"
  MODEL_TARGETS_BY_SHARD="$(model_targets_by_shard)"
  if [ -n "$model_used" ]; then
    { printf '%s\n' "$model_used" > "$RUN_DIR/model-used"; } 2>/dev/null || warn "could not write $RUN_DIR/model-used"
  fi

  # Both versions in one place, because the whole point of this lane is comparing a
  # verdict with the CI's and neither number is guessable afterwards.
  #
  # merge_ok rides along for the same reason. Without it a run whose four shards all
  # passed but whose merge failed is byte-identical here to a run where nothing ran —
  # both carry tests_total 0 — and this file is the run's only record of which one it
  # was once the terminal is closed. Nothing reads it yet: `grep -rl run-metadata`
  # finds this script and its test and nothing else, so this is evidence for a human
  # and for the stage that will compare the lanes, not a field with a consumer today.
  # Stated rather than implied, because "the comparator reads it" would be a reason
  # that is not true yet. (#1726)
  #
  # The EFFECTIVE value of everything this file carries to the target — what was in
  # force, not the default it pins. On 2026-09-07 the instance under test ran with
  # tracing OFF against the workflow's `false`; the exception was an export in the
  # wrapper on the qa VM, deliberate and documented there, and it explained 16 of that
  # day's 20 divergences. Establishing that took a shell on the machine, because
  # nothing the run itself produced named the value actually used (#1748).
  #
  # A machine may hold a measured exception — that is how a VM records one. What it
  # may not do is hold it invisibly: scripts/check-vm-env-parity.mjs reads files in
  # this repository, so an override that lives outside every clone is outside its
  # reach by construction, and the run's own artifact is the only place that can
  # answer for it.
  local mirrored_kv=() name
  # shellcheck disable=SC2086  # deliberate word splitting: the list holds names, never values
  for name in $MIRRORED_TARGET_VARS; do mirrored_kv+=("$name" "${!name}"); done

  # The mirrored pairs are COUNTED and come first, not marked off by a sentinel. A
  # sentinel is a string the data could carry: langflow_prepared_reason below is parsed
  # out of the preparer output on the OTHER machine, so its content is not this script
  # to promise, and a value that happened to equal the marker would truncate the list
  # and mis-key every field after it — writing a wrong file, silently. A count cannot
  # collide with a value.
  node -e '
    const fs = require("fs");
    const [out, count, ...rest] = process.argv.slice(1);
    const n = Number(count);
    if (!Number.isInteger(n) || n < 0 || n > rest.length || n % 2 !== 0) {
      throw new Error("mirrored pair count is not usable: " + count);
    }
    const mirrored = rest.slice(0, n);
    const kv = rest.slice(n);
    const o = {};
    for (let i = 0; i < kv.length; i += 2) o[kv[i]] = kv[i + 1];
    o.mirrored_target_env = {};
    for (let i = 0; i < mirrored.length; i += 2) o.mirrored_target_env[mirrored[i]] = mirrored[i + 1];
    fs.writeFileSync(out, JSON.stringify(o, null, 2) + "\n");
  ' "$RUN_DIR/run-metadata.json" "${#mirrored_kv[@]}" "${mirrored_kv[@]}" \
    run_id "$RUN_ID" \
    suite_sha "$(git rev-parse HEAD)" \
    suite_branch "$(git rev-parse --abbrev-ref HEAD)" \
    langflow_version "${LANGFLOW_VERSION:-}" \
    langflow_expected_version "${TARGET_EXPECTED_VERSION:-}" \
    langflow_expected_ref "${TARGET_EXPECTED_REF:-}" \
    langflow_expected_sha "${TARGET_EXPECTED_SHA:-}" \
    langflow_version_resolution "${TARGET_RESOLUTION:-}" \
    langflow_version_match "${TARGET_VERSION_MATCH:-unchecked}" \
    langflow_version_expected_shards "${LANGFLOW_VERSION_EXPECTED:-}" \
    langflow_version_answered_shards "${LANGFLOW_VERSION_ANSWERED:-}" \
    langflow_version_silent_shards "${LANGFLOW_VERSION_SILENT:-}" \
    langflow_versions "${LANGFLOW_VERSIONS:-}" \
    langflow_prepared_sha "${TARGET_PREPARED_SHA:-}" \
    langflow_prepared_rebuilt "${TARGET_REBUILT:-no}" \
    langflow_prepared_reason "${TARGET_REBUILD_REASON:-}" \
    langflow_declared_ref "${TARGET_DECLARED_REF:-}" \
    langflow_image_label_sha "${TARGET_IMAGE_LABEL_SHA:-}" \
    stable_areas "${STABLE_AREAS:-}" \
    retries "${RETRIES:-$CONFIG_CI_RETRIES}" \
    model_declared_provider "${DECLARED_MODEL_PROVIDER:-}" \
    model_declared_id "${DECLARED_MODEL_ID:-}" \
    model_used_provider "${MODEL_USED_PROVIDER:-}" \
    model_used_id "${MODEL_USED_ID:-}" \
    model_targets_by_shard "${MODEL_TARGETS_BY_SHARD:-}" \
    langflow_prepare_seconds "${TARGET_PREPARE_S:-}" \
    langflow_target_run_cmd "${LANGFLOW_SRC_RUN_CMD:-}" \
    target_kind "$TARGET_KIND" \
    langflow_image "$(target_artifact)" \
    shards "$SHARD_TOTAL" \
    tunnel "$LANGFLOW_TUNNEL" \
    collection_gate_keys "${COLLECTION_GATE_KEYS:-}" \
    collection_gate_keys_absent "${COLLECTION_GATE_KEYS_ABSENT:-}" \
    listing_verified "${LISTING_VERIFIED:-}" \
    listing_missing "${LISTING_MISSING:-}" \
    lanes "${E2E_LANES:-}" \
    lanes_selected "${LANES_SUMMARY:-}" \
    lanes_complete "${LANES_COMPLETE:-true}" \
    lanes_missing "${LANES_MISSING:-}" \
    tests_total "${RUN_TESTS:-0}" \
    merge_ok "${MERGE_OK:-true}"

  info "tests: ${RUN_TESTS:-0} | top-level errors: ${RUN_ERRORS:-0} | empty: $RUN_EMPTY | partial: $RUN_PARTIAL"
  info "Langflow: ${LANGFLOW_VERSION:-<unknown>}"
}

# ---------------------------------------------------------------------------
# PUBLISH
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# THE @stable REMOVAL — the write half of the verdict (#1945)
# ---------------------------------------------------------------------------
#
# The tag decides WHAT the authoritative lane runs, and since the cut of 2026-09-20
# that lane is this one. daily-stable.yml stopped removing on the same day (#1943),
# so until this path exists NOTHING removes a tag: a genuinely broken spec keeps this
# lane red every morning, named by the umbrella, until a human takes the tag off in a
# PR. That is noise a person sees instead of coverage leaving quietly — acceptable as
# a gap, not as a destination.
#
# Reused unchanged, because every safeguard already lives there and none of it is
# lane-specific: `remove-stable-from-failures.ts` (mass-failure guard, infra-signature
# exemption #1031, corroborated earlier attempt #1589 — and it pushes nothing),
# `format-auto-remove-summary.mjs`, and `auto-remove-commit-paths.mjs` for staging and
# for verifying the commit against its own report.
#
# Fail-soft on the run, never silent on the umbrella. The three states are carried by
# the same env the Actions lane used (#1822), whose consumer is still live:
#   status=removed            + outcome=success  -> removed and pushed
#   status=none|guard_tripped + outcome=success  -> nothing removed, and it says so
#   status=removed            + outcome=failure  -> `arLost`: the umbrella relabels
# An EMPTY status means "not tracked" and never "failed", which is the distinction
# #1822 exists to keep.
auto_remove_stable() {
  AUTO_REMOVE_STATUS=""; AUTO_REMOVE_SUMMARY=""; AUTO_REMOVE_OUTCOME=""

  [ "$AUTO_REMOVE" = "1" ] || return 0
  [ "$EVENT_NAME" = "schedule" ] || return 0
  [ "$TEST_JOB_FAILED" = "1" ] || return 0

  # The removal writes to `main`; the umbrella is how anyone finds out. Turning this on
  # while CREATE_ISSUE is off leaves the three states with nowhere to go but the log.
  if [ "$CREATE_ISSUE" != "1" ]; then
    warn "AUTO_REMOVE is on with CREATE_ISSUE off: a removal would be reported to nobody."
  fi

  # A clean tree is a PRECONDITION, checked before anything is written. Measured in
  # the rehearsal of 2026-09-21: with a tracked file modified, the removal ran, the
  # commit landed and then `git rebase` refused — "cannot rebase: You have unstaged
  # changes" — so the day's removal was lost at the last step, after doing all the
  # work. Refusing here is also what makes the restores below safe: `reset --hard`
  # can only throw away what this function created if nothing else was in flight.
  if ! git -C "$REPO_DIR" diff --quiet || ! git -C "$REPO_DIR" diff --cached --quiet; then
    AUTO_REMOVE_STATUS="error"
    AUTO_REMOVE_SUMMARY="The \`@stable\` auto-removal did not run: the clone has uncommitted changes, and the removal needs a clean tree to replay its commit onto the source. Nothing was removed."
    AUTO_REMOVE_OUTCOME="failure"
    warn "the clone has uncommitted changes; the @stable removal did not run."
    return 0
  fi

  log "Auto-removing @stable from hard failures"
  local result="$RUN_DIR/auto-remove-result.json"

  # Wording only, and gated on `measured` exactly as the action's input documents:
  # report-backend-outages.mjs also answers "false" when no shard produced probes, so
  # forwarding it bare would claim a measurement this run never made (#1030).
  # An `if`, not `[ … ] && wedged=…`: under `set -e` that idiom ABORTS the run when
  # the test is false, which here is the ordinary unmeasured day.
  local wedged=""
  if [ "${LIVENESS_MEASURED:-}" = "true" ]; then wedged="${LIVENESS_WEDGED:-}"; fi

  # The per-attempt corroboration this lane has written since #1763. Absent or
  # unreadable degrades to #1031's last-attempt rule, which removes MORE, so it is
  # passed rather than left to the default.
  if ! PLAYWRIGHT_JSON="$RUN_DIR/results.json" \
       MAX_AUTO_REMOVE="$MAX_AUTO_REMOVE" \
       BACKEND_WEDGED="$wedged" \
       OUTAGE_ATTEMPTS="$RUN_DIR/outage-attempts.json" \
       npx ts-node scripts/remove-stable-from-failures.ts > "$result"; then
    # The remover writes file by file, so a throw partway through leaves EARLIER specs
    # already rewritten on disk. Nothing is committed on this path, and a dirty tree is
    # exactly what makes the wrapper's `git pull --ff-only` refuse tomorrow morning — so
    # the edits go back before anything else.
    git -C "$REPO_DIR" reset -q --hard HEAD || warn "could not restore the clone after the failed removal."
    # A status the umbrella can render. Leaving it empty would be indistinguishable from
    # "not tracked" (#1822) and a crashed remover would appear NOWHERE: this lane is
    # fail-soft, so unlike the Actions step it does not take the job down with it.
    AUTO_REMOVE_STATUS="error"
    AUTO_REMOVE_SUMMARY="The \`@stable\` auto-removal crashed before deciding anything. No tag was removed, nothing was pushed, and the partial edits were discarded."
    AUTO_REMOVE_OUTCOME="failure"
    warn "the @stable removal failed before deciding anything; no tag was removed."
    return 0
  fi

  AUTO_REMOVE_STATUS="$(node -p "require('$result').status" 2>/dev/null || echo "")"
  AUTO_REMOVE_SUMMARY="$(node scripts/format-auto-remove-summary.mjs "$result" 2>/dev/null || echo "")"
  AUTO_REMOVE_OUTCOME="success"
  info "removal status: ${AUTO_REMOVE_STATUS:-<unreadable>}"

  [ "$AUTO_REMOVE_STATUS" = "removed" ] || return 0
  auto_remove_commit "$result" || AUTO_REMOVE_OUTCOME="failure"
  return 0
}

# Everything up to `git commit` follows the Actions composite action this was ported
# from (retired with its last caller in #2171), for its reasons. The PUSH is where the
# two lanes differed, and the difference was structural.
#
# The action pushed bare and said why: its sibling history step had just pushed, so
# `main` hardly moved inside that window. Here the window is a whole MIRROR CYCLE —
# this clone reads from the destination, which trails the source by up to an hour — so
# the commit is replayed onto the source's `main` before it is sent.
#
# Fail-closed in both directions, and the local branch is put back exactly where it
# was on every failure. That last part is not tidiness: the wrapper does
# `git pull --ff-only` the next morning, and a commit that never reached the source
# would make it refuse — breaking the daily on a machine nobody is watching, which is
# the shape of failure this whole task exists to stop repeating.
auto_remove_commit() {
  local result="$1"
  local orig_head removed_count exempt_count msg auth target_sha
  # Checked one by one, because this function is invoked as `auto_remove_commit … ||`
  # and bash disables errexit for the whole body of a command on the left of `||`. An
  # empty `orig_head` would make every restore below a silent no-op, and an empty count
  # would ship "auto-remove @stable from  hard-failing test(s)" to `main` for good.
  if ! orig_head="$(git -C "$REPO_DIR" rev-parse HEAD)" || [ -z "$orig_head" ]; then
    err "could not read the clone's HEAD; nothing was committed."
    return 1
  fi
  if ! removed_count="$(node -p "require('$result').removed.length")" \
     || ! exempt_count="$(node -p "(require('$result').exempt || []).length")"; then
    err "the removal report is unreadable; nothing was committed."
    return 1
  fi

  # Removing @stable changes the generated blocks in QA-CHECKLIST.md — regenerate, or
  # the commit contradicts itself.
  if ! (cd "$REPO_DIR" && npm run coverage:summary >/dev/null); then
    # The remover has already rewritten the specs, and the regeneration may have
    # rewritten the checklist before failing. Same reason as every other exit here: a
    # dirty tree breaks tomorrow's `git pull --ff-only`, quietly.
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "coverage:summary failed; nothing was committed."
    return 1
  fi

  # Exactly the paths the report names, plus the checklist. Never `git add -A`:
  # results.json, payload.json and auto-remove-result.json are not git-ignored (#1822).
  if ! node scripts/auto-remove-commit-paths.mjs paths "$result" \
       | git -C "$REPO_DIR" add --pathspec-from-file=- --pathspec-file-nul; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "staging the reported removals failed; nothing was committed."
    return 1
  fi
  git -C "$REPO_DIR" add QA-CHECKLIST.md || true
  if git -C "$REPO_DIR" diff --cached --quiet; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the removal reported ${removed_count} removal(s) and staged nothing; no tag was removed (#1822)."
    return 1
  fi

  msg="chore(triage): auto-remove @stable from ${removed_count} hard-failing test(s) (vm daily ${RUN_ID}) [skip ci]"
  if [ "${exempt_count:-0}" != "0" ]; then
    # In the commit itself, or auditing it means reopening the run to discover the
    # wedge collateral (#1031).
    msg="${msg}"$'\n\n'"${exempt_count} further hard failure(s) kept @stable as non-attributable wedge collateral (#1031)."
  fi
  if ! git -C "$REPO_DIR" -c user.name="$AUTO_REMOVE_COMMITTER_NAME" \
       -c user.email="$AUTO_REMOVE_COMMITTER_EMAIL" commit -q -m "$msg"; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the removal could not be committed; nothing pushed."
    return 1
  fi

  # Verified in both directions (#1822): read the paths the commit actually contains
  # and fail naming any reported removal missing from it — BEFORE the push, so a
  # commit that does not match its own report never reaches the source.
  if ! git -C "$REPO_DIR" diff-tree -r --no-commit-id --name-only -z HEAD \
       | node scripts/auto-remove-commit-paths.mjs verify "$result"; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the commit does not match its own report; nothing pushed."
    return 1
  fi

  if [ -z "${SOURCE_PUSH_TOKEN:-}" ]; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "SOURCE_PUSH_TOKEN is unset, so the removal cannot reach the source; it was not kept locally either."
    return 1
  fi
  # The credential travels as a header, and the header is handed over through the
  # ENVIRONMENT (`GIT_CONFIG_*`), not `-c`: the URL form would be echoed back in git's
  # own error text, and the `-c` form would sit in `/proc/<pid>/cmdline` for any local
  # user to read for as long as the network call lasts.
  auth="Authorization: Basic $(printf 'x-access-token:%s' "$SOURCE_PUSH_TOKEN" | base64 | tr -d '\n')"

  if ! GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="$auth" \
       git -C "$REPO_DIR" fetch -q "$SOURCE_REMOTE_URL" "$SOURCE_PUSH_BRANCH"; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "could not read ${SOURCE_PUSH_BRANCH} on the source; nothing pushed."
    return 1
  fi

  # `FETCH_HEAD` is resolved ONCE, here, and every line below names the sha instead.
  # It is shared mutable state in this clone, and since #1947 a second process fetches
  # into the same one on a timer: a fetch landing between this point and the rebase
  # would replay the removal onto whatever THAT fetch brought — the destination's main,
  # in the worst case — and push it to the source. The window was two lines wide, which
  # is small and not zero, and the consequence is a wrong commit on `main`.
  if ! target_sha="$(git -C "$REPO_DIR" rev-parse FETCH_HEAD)" || [ -z "$target_sha" ]; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "could not resolve what the fetch brought; nothing pushed."
    return 1
  fi

  # The replay has to carry EXACTLY the commit just made. `git rebase` replays
  # everything from the merge base, so on a clone sitting on any branch the source does
  # not already contain — which is precisely the shape the provoked failure runs in —
  # it would lift that whole branch onto the target and the push would land all of it,
  # unreviewed, with `[skip ci]` on the tip so nothing would even look at it. The
  # commit's parent is `orig_head`, so requiring the source to already contain it is
  # what bounds the push to one commit.
  if ! git -C "$REPO_DIR" merge-base --is-ancestor "$orig_head" "$target_sha"; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the clone holds commits ${SOURCE_PUSH_BRANCH} does not (HEAD was ${orig_head}); replaying would push them too, so nothing was pushed."
    return 1
  fi

  # The identity travels with the rebase too: it RE-CREATES the commit, and without it
  # the committer on what reaches the source is whatever the machine happens to have —
  # or, on a machine with none, `unable to auto-detect email address` and a removal that
  # fails closed every morning for a reason nobody would connect to git config.
  if ! git -C "$REPO_DIR" -c user.name="$AUTO_REMOVE_COMMITTER_NAME" \
       -c user.email="$AUTO_REMOVE_COMMITTER_EMAIL" rebase -q "$target_sha"; then
    git -C "$REPO_DIR" rebase --abort >/dev/null 2>&1 || true
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the removal does not replay cleanly onto ${SOURCE_PUSH_BRANCH}; nothing pushed."
    return 1
  fi
  if ! GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="$auth" \
       git -C "$REPO_DIR" push -q "$SOURCE_REMOTE_URL" "HEAD:$SOURCE_PUSH_BRANCH"; then
    git -C "$REPO_DIR" reset -q --hard "$orig_head"
    err "the push to the source was refused; the removal did not land."
    return 1
  fi

  info "removal pushed to the source; it reaches this clone on the next mirror cycle."
  return 0
}

# The run's ledger rows, appended to the tracked history on the source's main (#2164).
#
# Built with plumbing on top of the source's main as it is NOW, never on this clone:
# a temporary index read from the fetched commit, the new file contents hashed in, a
# commit whose parent is that commit, and a plain push. HEAD, the branch and the
# working tree of this clone are never touched, so tomorrow's `git pull --ff-only` has
# nothing to refuse, and there is no rebase. That matters here more than for a
# removal: an append at the end of a file replayed onto a main whose file ends
# differently is a conflict, and that is exactly the state a lagging mirror produces
# (the clone misses yesterday's row; the source has it).
#
# The lines are the ones the ledger gained during this run, byte for byte, so the
# comparator's dedup on workflow|date|run_id holds and the exclusions are the ledger's.
# A row already on main (a rerun) is not written twice.
#
# Never changes the verdict: every outcome is one line in the log and in
# $RUN_DIR/logs/history-to-source.log, and the caller ignores the status. Checked one
# by one for the reason auto_remove_commit gives: it runs on the left of `||`.
# The private ref is per LANE, not shared: the shadow and on-demand runs work in
# worktrees of this same clone, so they share its refs, and on-demand holds its own lock,
# not the daily's. One name for all of them would let one lane's cleanup delete the ref
# another is between fetching and resolving (#2168 review). Per lane rather than per run
# so a ref a killed run left behind is overwritten by that lane's next fetch (`+`
# refspec) instead of piling up.
history_ref() { printf 'refs/e2e-history/%s' "$(printf '%s' "$WORKFLOW_ID" | tr -c 'A-Za-z0-9._-' '_')"; }
history_to_source() {
  local rc=0
  history_to_source_body || rc=$?
  # The private ref is this function's scratch, whatever the outcome.
  git -C "$REPO_DIR" update-ref -d "$(history_ref)" 2>/dev/null || true
  return "$rc"
}
history_to_source_body() {
  local log="$RUN_DIR/logs/history-to-source.log"
  history_say() { info "history: $*"; printf '%s\n' "$*" >> "$log"; }
  mkdir -p "$RUN_DIR/logs" 2>/dev/null || true
  [ "$HISTORY_TO_SOURCE" = "1" ] || return 0
  if ! ledger_active; then history_say "skipped: no ledger, so no row to send"; return 0; fi
  if [ -z "${SOURCE_PUSH_TOKEN:-}" ]; then history_say "NOT SENT: SOURCE_PUSH_TOKEN is unset; the rows stay in the ledger"; return 1; fi

  # What this run added, by the counts taken at the top of phase_publish.
  local pair path ledger before lines n_files=0 tmp="$RUN_DIR/history-to-source"
  rm -rf "$tmp" && mkdir -p "$tmp" || { history_say "NOT SENT: could not prepare $tmp"; return 1; }
  for pair in "daily-history:$LEDGER_HISTORY:${HISTORY_LINES_BEFORE:-}" "token-history:$LEDGER_TOKENS:${TOKENS_LINES_BEFORE:-}"; do
    path="reports/${pair%%:*}.jsonl"; ledger="${pair#*:}"; before="${ledger##*:}"; ledger="${ledger%:*}"
    if [ -z "$before" ] || [ ! -f "$ledger" ]; then continue; fi
    lines="$(wc -l < "$ledger" | tr -d ' ')"
    [ "$lines" -gt "$before" ] || continue
    # Exactly one new line per file, or nothing is sent: the appenders write one row,
    # and anything else (a second row, a blank line) is not this run's row to publish.
    if [ "$((lines - before))" != "1" ]; then
      history_say "NOT SENT: the ledger gained $((lines - before)) lines in ${pair%%:*}, not exactly one row for run $RUN_ID"
      return 1
    fi
    tail -n "+$((before + 1))" "$ledger" > "$tmp/${pair%%:*}.add"
    # Each line must be this run's own row, or something else wrote to the ledger.
    if ! node -e '
      const [file, wf, run] = process.argv.slice(1);
      const rows = require("fs").readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      if (rows.length !== 1 || rows[0].workflow !== wf || String(rows[0].run_id) !== run) process.exit(1);
    ' "$tmp/${pair%%:*}.add" "$WORKFLOW_ID" "$RUN_ID" 2>/dev/null; then
      history_say "NOT SENT: the ledger gained something other than exactly one ${pair%%:*} row for run $RUN_ID"
      return 1
    fi
    printf '%s\n' "$path" >> "$tmp/paths"
    n_files=$((n_files + 1))
  done
  if [ "$n_files" = "0" ]; then history_say "nothing to send: this run added no ledger row"; return 0; fi

  local auth attempt target_sha new_tree commit ref="$(history_ref)" idx="$tmp/index" blob msg
  auth="Authorization: Basic $(printf 'x-access-token:%s' "$SOURCE_PUSH_TOKEN" | base64 | tr -d '\n')"
  msg="chore(history): record vm daily ${RUN_ID} [skip ci]"
  for attempt in 1 2; do
    # Into a private ref, not FETCH_HEAD: the mirror-freshness timer fetches into this
    # clone on its own schedule (#1972), and nothing below reads shared state.
    if ! GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="$auth" \
         git -C "$REPO_DIR" fetch -q --no-write-fetch-head "$SOURCE_REMOTE_URL" "+refs/heads/$SOURCE_PUSH_BRANCH:$ref"; then
      history_say "NOT SENT: could not read $SOURCE_PUSH_BRANCH on the source"; return 1
    fi
    if ! target_sha="$(git -C "$REPO_DIR" rev-parse --verify -q "$ref^{commit}")" || [ -z "$target_sha" ]; then
      history_say "NOT SENT: could not resolve the fetched $SOURCE_PUSH_BRANCH"; return 1
    fi
    rm -f "$idx"
    if ! GIT_INDEX_FILE="$idx" git -C "$REPO_DIR" read-tree "$target_sha"; then
      history_say "NOT SENT: could not read the tree of $target_sha"; return 1
    fi
    local wrote=0
    while IFS= read -r path; do
      local base add
      add="$tmp/$(basename "$path" .jsonl).add"
      # Fail-closed for both files: a missing tracked file means the source is not the
      # repository this lane writes to, and half a write would be harder to read.
      if ! git -C "$REPO_DIR" cat-file -e "$target_sha:$path" 2>/dev/null; then
        history_say "NOT SENT: $path does not exist on the source's $SOURCE_PUSH_BRANCH"; return 1
      fi
      base="$tmp/$(basename "$path").base"
      git -C "$REPO_DIR" cat-file -p "$target_sha:$path" > "$base" || { history_say "NOT SENT: could not read $path"; return 1; }
      if grep -qxFf "$add" "$base"; then continue; fi
      # The tracked file always ends in a newline; a file that does not gets one, so
      # the row never fuses with the line before it.
      [ ! -s "$base" ] || [ -z "$(tail -c 1 "$base")" ] || printf '\n' >> "$base"
      cat "$add" >> "$base"
      if ! blob="$(git -C "$REPO_DIR" hash-object -w "$base")" \
         || ! GIT_INDEX_FILE="$idx" git -C "$REPO_DIR" update-index --cacheinfo "100644,$blob,$path"; then
        history_say "NOT SENT: could not stage $path"; return 1
      fi
      wrote=$((wrote + 1))
    done < "$tmp/paths"
    if [ "$wrote" = "0" ]; then
      history_say "already on $SOURCE_PUSH_BRANCH: run $RUN_ID's rows were written before"; return 0
    fi
    if ! new_tree="$(GIT_INDEX_FILE="$idx" git -C "$REPO_DIR" write-tree)" \
       || ! commit="$(GIT_AUTHOR_NAME="$AUTO_REMOVE_COMMITTER_NAME" GIT_AUTHOR_EMAIL="$AUTO_REMOVE_COMMITTER_EMAIL" \
                       GIT_COMMITTER_NAME="$AUTO_REMOVE_COMMITTER_NAME" GIT_COMMITTER_EMAIL="$AUTO_REMOVE_COMMITTER_EMAIL" \
                       git -C "$REPO_DIR" commit-tree "$new_tree" -p "$target_sha" -m "$msg")"; then
      history_say "NOT SENT: could not build the commit"; return 1
    fi
    if GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="$auth" \
         git -C "$REPO_DIR" push -q "$SOURCE_REMOTE_URL" "$commit:refs/heads/$SOURCE_PUSH_BRANCH"; then
      history_say "sent: $wrote file(s) to $SOURCE_PUSH_BRANCH as ${commit:0:12} on top of ${target_sha:0:12}"
      return 0
    fi
    # Refused: main moved between the fetch and the push. Once more, from the new tip.
  done
  history_say "NOT SENT: the push to the source was refused twice; the rows stay in the ledger"
  return 1
}

# The machine the umbrella names as holding the evidence (#2036). The issue creator
# reads VM_HOSTNAME || HOSTNAME, and HOSTNAME is a bash variable that is NOT exported,
# so every VM umbrella said "on the QA VM" — the one line that exists to say where the
# run directory lives. Read at run time, so no host is written into this repository;
# empty when `hostname` fails, which the creator turns back into its fallback.
evidence_host() {
  if [ -n "${VM_HOSTNAME:-}" ]; then
    printf '%s' "$VM_HOSTNAME"
  else
    hostname 2>/dev/null || true
  fi
}

# The triage dataset, rendered for the umbrella (#2031). On the Actions lane this
# reaches a reader through the triage-dispatch comment; its trigger is a workflow_run
# of the Actions daily, so for this lane it reached nobody, and on 2026-09-21 the
# triage rebuilt it by hand from the ledger. Deterministic: the skill's own builder
# over this machine's history, no model.
#
# ALWAYS writes the file, and never fails the run. When the dataset cannot be built the
# section says so and names the log — an umbrella without the section would read as a
# day with nothing recurrent, which is the claim #1012 exists to stop.
build_triage_summary() {
  local out="$RUN_DIR/triage-summary.md" ds="$RUN_DIR/triage-dataset.json"
  local log="$RUN_DIR/logs/triage-dataset.log"
  TRIAGE_MD_FILE="$out"
  mkdir -p "$RUN_DIR/logs"

  if ! ledger_active; then
    printf '%s\n' "### Triage dataset" "" \
      "_Not computed: this run keeps no history ledger, so there is no window to read recurrence from._" > "$out"
    return 0
  fi
  if node .claude/skills/langflow-e2e-triage/scripts/build-triage-dataset.mjs \
       --history "$LEDGER_HISTORY" --run "$RUN_ID" --results "$RUN_DIR/results.json" --no-issues \
       > "$ds" 2> "$log" \
     && node scripts/render-triage-summary.mjs "$ds" > "$out" 2>> "$log"; then
    info "triage dataset rendered for the umbrella: $out"
  else
    warn "the triage dataset could not be built — see $log. The umbrella says so (#2031)."
    printf '%s\n' "### Triage dataset" "" \
      "_Could not be built on this run — see \`$log\` on the VM. Read recurrence from the ledger by hand today._" > "$out"
  fi
  return 0
}

# How far the target venv sits from the lock of the Langflow it installed (#2063).
#
# The VM installs `langflow==X` into a fresh venv with no constraints, as `pip install
# langflow` does, and that is kept on purpose: it is the surface a pip user gets, and
# the image lane runs the lock. The cost is attribution — a red here and not there can
# come from a dependency that moved — so every run records what the venv holds
# (`target-freeze.txt`) and how it differs from `uv.lock` at the served version's tag.
#
# Only when TARGET_VENV names the venv, which the VM wrapper does; any other target
# has no venv to read. ALWAYS writes the section when it runs, and never fails the
# run: an input that cannot be read becomes a "not computed" line naming it, because
# a missing section would read as "no drift" (#1012).
#
# An image target is "any other target" even when TARGET_VENV is inherited — the VM
# wrapper exports it for the official pass, and a shadow started from the same shell
# would otherwise describe the venv as the image it served (#2088).
build_target_drift() {
  TARGET_DRIFT_MD_FILE=""
  [ "$TARGET_KIND" = "source" ] || return 0
  [ -n "${TARGET_VENV:-}" ] || return 0
  local out="$RUN_DIR/target-lock-drift.md" freeze="$RUN_DIR/target-freeze.txt"
  local lock="$RUN_DIR/target-uv.lock" log="$RUN_DIR/logs/target-lock-drift.log" ref=""
  TARGET_DRIFT_MD_FILE="$out"
  mkdir -p "$RUN_DIR/logs"
  : > "$freeze"
  : > "$lock"

  uv pip freeze --python "$TARGET_VENV/bin/python" > "$freeze" 2>> "$log" \
    || warn "could not freeze the target venv ($TARGET_VENV) — see $log. The drift section says so."
  # The SERVED version's tag, not the expected one: the lock has to describe what was
  # installed, and the version gate is what says whether the two agreed. When no shard
  # answered there is no served version, and that is the day this section matters
  # most: a dependency that moved can stop the backend booting at all. The INSTALLED
  # version is then read off the freeze, which is what the lock describes anyway.
  if [ -n "${LANGFLOW_VERSION:-}" ]; then
    ref="v${LANGFLOW_VERSION}"
  else
    local installed
    installed="$(sed -n 's/^langflow==//p' "$freeze" | head -n 1)"
    [ -n "$installed" ] && ref="v${installed}"
  fi
  if [ -n "$ref" ]; then
    curl -sfS --max-time 30 "$UPSTREAM_RAW_URL/$ref/uv.lock" -o "$lock" 2>> "$log" \
      || { : > "$lock"; warn "could not fetch uv.lock for $ref — see $log. The drift section says so."; }
  fi

  if node scripts/target-lock-drift.mjs --freeze "$freeze" --lock "$lock" --ref "$ref" > "$out" 2>> "$log"; then
    info "target dependency drift written: $out"
  else
    warn "the dependency-drift section could not be rendered — see $log."
    printf '%s\n' "### Target dependencies against the lock" "" \
      "_Could not be rendered on this run — see \`$log\` on the VM. The venv's freeze is \`$freeze\`._" > "$out"
  fi
  return 0
}

phase_publish() {
  cd "$REPO_DIR"

  # What the ledger holds before this run writes to it, so history_to_source sends
  # exactly the rows this run added (#2164). Empty when the file is absent: a ledger
  # seeded during this run is not this run's row to send.
  HISTORY_LINES_BEFORE="" TOKENS_LINES_BEFORE=""
  if ledger_active; then
    [ ! -f "$LEDGER_HISTORY" ] || HISTORY_LINES_BEFORE="$(wc -l < "$LEDGER_HISTORY" | tr -d ' ')"
    [ ! -f "$LEDGER_TOKENS" ] || TOKENS_LINES_BEFORE="$(wc -l < "$LEDGER_TOKENS" | tr -d ' ')"
  fi

  # Built ALWAYS, even with every POST disabled: it is the only analysis of the merged
  # report into totals and failures, and the Slack notifier reads it rather than
  # carrying a second parser that can disagree with the first.
  #
  # SKIPPED when there is no report to analyse, rather than made fail-soft. This is
  # the line that made the merge fix incomplete: the script exits 1 with no
  # results.json and it was the one step in this phase without a `|| warn`, so under
  # `set -euo pipefail` a failed merge still killed main() here — one phase after
  # phase_merge stopped aborting, and with the same result: no issue, no Slack
  # message, no verdict. Worse than before, in fact: run-metadata.json now exists, so
  # the watchdog's "finished without run-metadata.json" case stops firing while
  # publish still dies. (#1726)
  #
  # SKIPPING rather than softening, because the two differ everywhere else. A
  # fail-soft `|| warn` tolerates EVERY payload failure, including one on a report
  # the guards were happy with — and that run then reported "Green run." with no
  # totals and no QA Platform record, which is #1012's failure pointed a third way.
  # Skipping changes behaviour only where there is nothing to build from; a build
  # that runs and fails still aborts, loudly, exactly as it always has. The condition
  # is the cause and the observation of it: the merge failed, or the guards could not
  # read what it produced.
  #
  # The notifier is already written for an absent payload ("reporting what the guards
  # saw instead"), and on the day the merge fails the guards' verdict is exactly what
  # has to reach a human.
  local stable_count total_count
  PAYLOAD_BUILT=false
  if [ "${MERGE_OK:-true}" = "false" ] || [ "${RUN_UNREADABLE:-false}" = "true" ]; then
    warn "no readable report — the run payload is NOT built, and the notifiers report what the guards saw instead."
  else
    log "Building the run payload"
    # Both numbers come from the SAME parser the workflow uses, and that is the point
    # of the second line rather than a tidy-up. `--count-oss` exists because the
    # workflow retired exactly the `grep -rE '^\s*test\s*\('` that used to stand here:
    # it counts the `@enterprise` lane no nightly can execute (#1010), and it read the
    # denominator off a regex while the numerator beside it came from the AST parser
    # (#985). This path kept the retired form, so the 2026-09-14 pair reported 811 here
    # against the workflow's 723 — a coverage band nine points low, on the lane being
    # prepared to become the record.
    stable_count="$(npx ts-node scripts/stable-tests.ts --count || echo "")"
    total_count="$(npx ts-node scripts/stable-tests.ts --count-oss || echo "")"
    # #1012 applied to this lane's own numbers. `build-run-payload.mjs` omits the
    # `coverage` block entirely when BOTH counts are empty, so a parser that failed and
    # a run with nothing to report build the same payload; with one of the two empty it
    # publishes a half band instead. The `2>/dev/null` that used to stand here threw
    # away the one thing that tells those apart — and letting the parser's stderr
    # through is the parity too, since the workflow prints it in its step log.
    if [ -z "$stable_count" ] || [ -z "$total_count" ]; then
      warn "the coverage counts are incomplete (stable='${stable_count}', total='${total_count}') — the payload's coverage band is dropped or half-filled. The parser's own error is above this line."
    fi

    # `langflow_image` is REQUIRED by the platform — validatePayload rejects a
    # non-string or an empty one — and this lane has no image to name: it installs a
    # published distribution into a venv (PREPARE_TARGET=0, LANGFLOW_SRC_RUN_CMD).
    # Left unset, build-run-payload.mjs emits `langflow_image: null`, the endpoint
    # answers 400, and the POST is fail-soft: the run stays green and records nothing.
    # That is #1012's shape, and it is why the field is derived here rather than left
    # to the caller.
    #
    # The derivation says what actually ran instead of borrowing the image the version
    # was resolved FROM: naming `langflowai/langflow-nightly:<tag>` would read as an
    # image this lane never pulled, and a day where the venv and the image diverge
    # would be invisible in exactly the field a reader consults to explain a
    # divergence. The platform renders this as text (`MetaCell … mono`), so the
    # `pypi:` form costs no UI change.
    #
    # The value comes from target_artifact, which the history row uses too, and there
    # the KIND decides: an inherited LANGFLOW_IMAGE does not win on a source run
    # (#2089). No workflow runs this script, so there is no caller override to keep.
    PLAYWRIGHT_JSON="$RUN_DIR/results.json" \
    WORKFLOW="$WORKFLOW_ID" \
    GITHUB_RUN_ID="$RUN_ID" \
    RUN_URL="$REPORT_URL" \
    LANGFLOW_VERSION="$LANGFLOW_VERSION" \
    LANGFLOW_IMAGE="$(target_artifact)" \
    STABLE_COUNT="$stable_count" \
    TOTAL_COUNT="$total_count" \
    SUITE_SHA="$(suite_revision)" \
    EVIDENCE_URL="$REPORT_URL" \
      node scripts/build-run-payload.mjs > "$RUN_DIR/payload.json"
    PAYLOAD_BUILT=true
    info "payload: $RUN_DIR/payload.json"
  fi

  # The evidence, BEFORE the record that links to it. The order is the only thing that
  # keeps the link honest: the platform stores `evidence_artifact_url` as given and
  # never fetches it, so a record written first would advertise a report that may never
  # arrive. Uploading first means a failure here is visible in this log while the
  # record still carries a URL that resolves for whatever did upload.
  #
  # Gated on the same switch as the POST: with no record to attach it to, a report in
  # the bucket is 31 MB nothing references.
  if [ "$POST_QA_PLATFORM" = "1" ] && [ -n "${EVIDENCE_UPLOAD_BASE:-}" ]; then
    if [ "${SCRUB_REPORT_OK:-false}" != "true" ] && [ -d "$RUN_DIR/playwright-report" ]; then
      # Fail-closed: an unset flag means the scrub never ran, which is not "clean" (#2486).
      warn "the HTML report was not verified free of secrets — it is NOT uploaded, so the run record's report link will not resolve. See the scrub lines in phase_merge."
    elif [ -d "$RUN_DIR/playwright-report" ]; then
      log "Uploading the evidence"
      node scripts/upload-evidence.mjs \
        --dir "$RUN_DIR/playwright-report" \
        --base "$EVIDENCE_UPLOAD_BASE" \
        --run-id "$RUN_ID" \
        --prefix "${EVIDENCE_PREFIX:-vm}" \
        || warn "the evidence upload did not complete — the run record's report link may be broken. This does not fail the run."
    else
      warn "no playwright-report/ to upload — the run record's report link will not resolve."
    fi
  fi

  if [ "$POST_QA_PLATFORM" = "1" ]; then
    if [ "$PAYLOAD_BUILT" != "true" ]; then
      warn "there is no payload to POST — the QA Platform record is skipped for this run."
    elif [ -z "${QA_PLATFORM_ENDPOINT:-}" ] || [ -z "${QA_E2E_AUTOMATION_TOKEN:-}" ]; then
      warn "QA_PLATFORM_ENDPOINT/QA_E2E_AUTOMATION_TOKEN are not set — POST skipped."
    else
      # `|| true` because curl exits non-zero when nothing answers (DNS, refused,
      # timeout), and under `set -e` that assignment aborted phase_publish — taking the
      # token POST, the history, the @stable removal, the issue, Slack and the verdict
      # with it, under a warning promising the POST "does not fail the run" (#2020).
      # The status curl printed is kept (a 201 whose body stalled is still a recorded
      # run); only an absent one — curl missing or killed before `-w` ran — becomes 000.
      # --max-time because a platform that accepts and never answers would otherwise
      # hold the run with no bound; 60 s is a generous bound for one JSON POST, not a
      # measured one.
      local code
      code="$(curl -s --max-time 60 -o "$RUN_DIR/logs/qa-platform-response.json" -w '%{http_code}' \
        -X POST "$QA_PLATFORM_ENDPOINT" \
        -H "Authorization: Bearer $QA_E2E_AUTOMATION_TOKEN" \
        -H "Content-Type: application/json" \
        --data @"$RUN_DIR/payload.json")" || true
      code="${code:-000}"
      case "$code" in
        200 | 201) info "QA Platform: recorded (HTTP $code)" ;;
        *) warn "the QA Platform POST failed (HTTP $code) — this does not fail the run." ;;
      esac
    fi
  fi

  # The token consumption, as a SECOND POST (#2017). The total does not exist when the
  # run's own POST goes out: it is only known once every shard has finished and its
  # artifacts have been gathered, and delaying the verdict for a diagnostic would be the
  # wrong trade. The platform's ingest is idempotent on the run row, so this re-POSTs the
  # same payload with a `tokens` block added and only the token rows land.
  #
  # Until this line the lane CAPTURED and never sent: all-tokens/ holds a token-attrib
  # and a token-probes file per shard, and nothing read them. Invisible while the Actions
  # lane still posts, and a silent stop the day it is retired.
  #
  # The reporting lives in the script rather than here because there are eight outcomes
  # that must stay distinguishable — four from the merge, four from the ingest, HTTP 200
  # being no verdict at all — and #1226 is the standing lesson about composing that kind
  # of message where nothing can assert on it.
  #
  # Never fatal, and no `|| warn` needed: every path in it returns 0 by design, because
  # telemetry is an attachment to a verdict. The `|| true` is belt and braces against a
  # crash in the interpreter itself, which under `set -e` would take the phase down.
  local tokens_env=() kv
  while IFS= read -r kv; do tokens_env+=("$kv"); done < <(tokens_history_env)
  # TOKENS_SUMMARY_OUT is what makes the summariser WRITE the block, and without it the
  # token POST downstream has nothing to attach: it reported `block_missing` — "the run
  # captured nothing" — on a run whose four shards had captured plenty (#2017 shipped
  # with this gap; measured on 20260924T080023Z, where all-tokens/ held four
  # token-attrib files and tokens-block.json was ENOENT).
  #
  # The summariser has always run here, for the LEDGER. Two consumers, one pass: the
  # history row it already wrote, and now the block the platform ingests.
  #
  # LANGFLOW_IMAGE and TESTS_TOTAL are the other two values the workflow passes the same
  # script (#2020). The image labels the spend line, through target_artifact like the
  # payload and the history row, so the three records of one run name one build;
  # without it the line read `langflow_image: null`. TESTS_TOTAL is how the summariser
  # tells a zero-test abort from a run that spent nothing — without it an abort was
  # priced and its line entered the anomaly baseline.
  #
  # But a report the guards could not READ is UNKNOWN, never zero (#1012), so it is
  # passed EMPTY there. check-run-integrity answers `tests_total: 0` for a missing
  # results.json, and that is the #1726 day: every shard ran and spent, only the merge
  # failed. Passed through, the "0" sends the summariser down its infra-abort branch and
  # the spend line and the block are lost under a message saying no test ran. The cost
  # is intended: the ledger can hold a spend line for a run the history records as
  # `report_missing`, because the spend was real.
  #
  # GITHUB_STEP_SUMMARY is cleared for resolve_served_version's reason: this lane has no
  # step summary, but the unit lane sources this file under Actions, where the token
  # tables would land on the PR's run page and read as a real spend report.
  local tests_total="${RUN_TESTS:-}"
  if [ "${MERGE_OK:-true}" = "false" ] || [ "${RUN_UNREADABLE:-false}" = "true" ]; then
    tests_total=""
  fi
  env "${tokens_env[@]}" TOKENS_DIR="$RUN_DIR/all-tokens" GITHUB_STEP_SUMMARY="" \
    TOKENS_SUMMARY_OUT="$RUN_DIR/tokens-block.json" \
    LANGFLOW_IMAGE="$(target_artifact)" \
    TESTS_TOTAL="$tests_total" \
    node scripts/watch-tokens.mjs --summarize \
    > "$RUN_DIR/logs/token-summary.log" 2>&1 || warn "the token summary failed (not blocking)."

  # TOKENS_SHARD_TOTAL is SHARD_TOTAL — what the partitioner produced — and never SHARDS,
  # which is only what was asked for. The merge counts every expected shard without a
  # provider file as "never reported", so a matrix smaller than the request read as a
  # partial run and dropped the provider label of a run whose every shard pinned one
  # (#2020).
  if [ "$POST_QA_PLATFORM" = "1" ] && [ "$PAYLOAD_BUILT" = "true" ]; then
    log "Posting the token consumption"
    TOKENS_DIR="$RUN_DIR/all-tokens" \
    TOKENS_SUMMARY_OUT="$RUN_DIR/tokens-block.json" \
    PAYLOAD_IN="$RUN_DIR/payload.json" \
    PAYLOAD_OUT="$RUN_DIR/payload-with-tokens.json" \
    TOKENS_SHARD_TOTAL="${SHARD_TOTAL:-}" \
      node scripts/post-token-payload.mjs || true
  fi

  # The durations series. Empty and partial are excluded for the workflow's own reason:
  # `extract` merges onto what it is given, and a sweep that ran a fraction of the
  # specs would rewrite the balance of the whole matrix from a fraction of the evidence.
  if ledger_active && [ "$RUN_EMPTY" = "false" ] && [ "$RUN_PARTIAL" = "false" ]; then
    log "Recording the spec durations"
    ledger_seed "$LEDGER_DURATIONS" reports/spec-durations.json
    local next="$RUN_DIR/spec-durations.next.json"
    # The PREVIOUS file is the ledger's own, never the tracked one: reading the tracked
    # copy every day would re-merge Actions timings into this lane's series forever and
    # the VM's own numbers would never take over.
    if node scripts/partition-shards.mjs extract "$RUN_DIR/results.json" "$LEDGER_DURATIONS" > "$next"; then
      mv "$next" "$LEDGER_DURATIONS" || warn "could not replace $LEDGER_DURATIONS — the table is left as it was."
    else
      warn "duration extraction FAILED — $LEDGER_DURATIONS is left as it was (#1252)."
    fi
  fi

  # The spend series. It was suppressed until now for a reason that has since been
  # removed, not because this lane has nothing to record: the summarizer's default
  # target is reports/token-history.jsonl, tracked, inside a clone this run does not
  # own, and the line it appends is an uncommitted change the next `git pull --ff-only`
  # refuses every morning. Pointed at the ledger it is neither, and #1183's argument
  # turns around — that one excludes the PR and manual lanes because their scope is not
  # the daily's sweep, and this lane's scope IS the daily's sweep. What must not happen
  # is the two ending up in one series, and WORKFLOW is what prevents it: without it
  # the summarizer writes `workflow: "unknown"`, which is indistinguishable from an
  # Actions row that lost its label.
  if ledger_active; then
    ledger_seed "$LEDGER_TOKENS" reports/token-history.jsonl
  fi

  # The run series — one line per scheduled sweep, into the ledger. The old switch here
  # implied a commit and only ever wrote a file; it is gone, and the commit it implied
  # now exists as its own path, history_to_source, behind HISTORY_TO_SOURCE (#2164).
  #
  # LIVENESS_DIR and SHARD_TOTAL are passed for the same reason the workflow passes
  # them: without the expected count a shard that died before writing its summary
  # vanishes from the row instead of reading as a gap (#1012), and the wedge this lane
  # is measuring (#1720) is exactly what those fields carry.
  #
  # COLLECTION_GATE_KEYS carries the listing's provider gate onto the row, and BOTH
  # halves travel because only the pair distinguishes "measured, nothing resolved" from
  # "not measured at all" — the empty-versus-absent distinction this lane keeps having
  # to make. Without it the comparator can only guess at a test-count difference, which
  # is how the missing invalid-auth pair was filed as a catalog problem twice (#1764).
  #
  # SUITE_SHA is the revision this clone ran, the same value run-metadata.json keeps.
  # The Actions daily runs hours earlier, so a merge in between puts the two lanes on
  # different suites, and the row is where the comparator reads that from (#2060).
  if ledger_active; then
    log "Recording the daily history"
    ledger_seed "$LEDGER_HISTORY" reports/daily-history.jsonl
    PLAYWRIGHT_JSON="$RUN_DIR/results.json" \
    HISTORY_FILE="$LEDGER_HISTORY" \
    WORKFLOW="$WORKFLOW_ID" \
    GITHUB_RUN_ID="$RUN_ID" \
    SUITE_SHA="$(suite_revision)" \
    LANGFLOW_VERSION="${LANGFLOW_VERSION:-}" \
    LANGFLOW_IMAGE="$(target_artifact)" \
    LANGFLOW_VERSION_EXPECTED="${LANGFLOW_VERSION_EXPECTED:-}" \
    LANGFLOW_VERSION_ANSWERED="${LANGFLOW_VERSION_ANSWERED:-}" \
    LANGFLOW_VERSION_SILENT="${LANGFLOW_VERSION_SILENT:-}" \
    LANGFLOW_VERSIONS="${LANGFLOW_VERSIONS:-}" \
    LIVENESS_DIR="$RUN_DIR/all-liveness" \
    SHARD_TOTAL="${SHARD_TOTAL:-}" \
    OUTAGE_ATTEMPTS="$RUN_DIR/outage-attempts.json" \
    COLLECTION_GATE_KEYS="${COLLECTION_GATE_KEYS:-}" \
    COLLECTION_GATE_KEYS_ABSENT="${COLLECTION_GATE_KEYS_ABSENT:-}" \
    LISTING_VERIFIED="${LISTING_VERIFIED:-}" \
    LISTING_MISSING="${LISTING_MISSING:-}" \
      node scripts/append-weekly-history.mjs || warn "history append failed (not blocking)."
  fi

  # On every run, not only a red one: the freeze is the record of which product this
  # run tested, and a green day is the baseline a red one is read against (#2063).
  build_target_drift

  # Before the issue, deliberately: the umbrella reports what the removal did, so the
  # removal has to have happened by the time the body is built. The same ordering the
  # Actions lane had between its step and its issue step.
  auto_remove_stable

  # After the removal, so the history commit sits on top of it on main rather than
  # racing it. Never the verdict: the status is ignored, the log says what happened.
  history_to_source || true

  # Off in this etapa, by design: while the VM daily runs beside the Actions one, only
  # the Actions verdict has consequence. Two issues for one day would be worse than
  # none, and the comparison is the product here — not the alert.
  if [ "$CREATE_ISSUE" = "1" ] && [ "$EVENT_NAME" = "schedule" ] \
    && { [ "$TEST_JOB_FAILED" = "1" ] || [ "$RUN_EMPTY" = "true" ]; }; then
    log "Opening the failure issue"
    build_triage_summary
    # MERGE_OK travels with the guards' flags, and it has to. A failed merge sets
    # RUN_EMPTY and RUN_UNREADABLE true, and both consumers keyed only off those —
    # so the issue's title said "executed ZERO tests" and its body said "find why
    # nothing ran, not which test broke" on a run whose every shard had finished.
    # That is the sentence phase_verdict was changed to stop saying; the change only
    # reaches a reader if it reaches the surfaces a reader opens. (#1726)
    #
    # Minted again here (#2518): an App installation token lives one hour, and the
    # umbrella is written at the END of a run that can take about that long.
    destination_token_refresh "$REPO_DIR" \
      || warn "the destination token could not be minted from the GitHub App (see above); with the App configured there is no token left (the preflight's was dropped), so the umbrella will not open."
    RUN_ID="$RUN_ID" RUN_DIR="$RUN_DIR" \
    RUN_EMPTY="$RUN_EMPTY" RUN_UNREADABLE="$RUN_UNREADABLE" RUN_PARTIAL="$RUN_PARTIAL" \
    MERGE_OK="${MERGE_OK:-true}" \
    RUN_ERRORS="$RUN_ERRORS" RUN_FIRST_ERROR="$RUN_FIRST_ERROR" RUN_TESTS="$RUN_TESTS" \
    LIVENESS_MD="$LIVENESS_MD" \
    TRIAGE_MD_FILE="$TRIAGE_MD_FILE" \
    TARGET_DRIFT_MD_FILE="$TARGET_DRIFT_MD_FILE" \
    VM_HOSTNAME="$(evidence_host)" \
    PLAYWRIGHT_JSON="$RUN_DIR/results.json" \
    IMAGE="${IMAGE:-$LANGFLOW_VERSION}" \
    AUTO_REMOVE_STATUS="$AUTO_REMOVE_STATUS" AUTO_REMOVE_SUMMARY="$AUTO_REMOVE_SUMMARY" \
    AUTO_REMOVE_OUTCOME="$AUTO_REMOVE_OUTCOME" \
      node scripts/create-failure-issue.mjs || warn "issue creation failed (does not fail the run)."
  fi

  # The BAD half of this condition is the issue's, deliberately: the message and the
  # issue are two views of one verdict and must not disagree — which is why MERGE_OK is
  # passed to both, or the two views would have disagreed with the verdict and agreed
  # with each other. NOTIFY_SLACK_ALWAYS adds a day the issue does not have — a green
  # one — and that is not a disagreement: there is no issue to disagree with, and the
  # notifier renders it as its own shape rather than as a failure with a zero in it.
  # Fail-soft — a notifier is never allowed to be the reason a run reports failure.
  if [ "$NOTIFY_SLACK" = "1" ] && [ "$EVENT_NAME" = "schedule" ] \
    && { [ "$TEST_JOB_FAILED" = "1" ] || [ "$RUN_EMPTY" = "true" ] \
      || [ "$NOTIFY_SLACK_ALWAYS" = "1" ]; }; then
    log "Notifying Slack"
    local issue_url="" mirror_summary=""
    [ -f "$RUN_DIR/issue-url.txt" ] && issue_url="$(cat "$RUN_DIR/issue-url.txt")" || true
    # Only when the preflight asked: with CHECK_MIRROR=0 there is no state to report,
    # and a line built from the history alone would read as though it had been checked.
    if [ "$CHECK_MIRROR" = "1" ]; then
      mirror_summary="$(MIRROR_RUN_STATE="${MIRROR_RUN_STATE:-}" node scripts/mirror-freshness-summary.mjs 2>/dev/null)" || mirror_summary=""
    fi
    PAYLOAD_JSON="$RUN_DIR/payload.json" \
    RUN_EMPTY="$RUN_EMPTY" RUN_PARTIAL="$RUN_PARTIAL" RUN_UNREADABLE="$RUN_UNREADABLE" \
    MERGE_OK="${MERGE_OK:-true}" \
    RUN_ERRORS="$RUN_ERRORS" RUN_TESTS="$RUN_TESTS" RUN_FIRST_ERROR="$RUN_FIRST_ERROR" \
    LIVENESS_MEASURED="$LIVENESS_MEASURED" LIVENESS_WEDGED="$LIVENESS_WEDGED" \
    LIVENESS_OUTAGES="$LIVENESS_OUTAGES" LIVENESS_DOWN_SECONDS="$LIVENESS_DOWN_SECONDS" \
    ISSUE_URL="$issue_url" REPORT_URL="$REPORT_URL" RUN_ID="$RUN_ID" \
    LANGFLOW_VERSION="$LANGFLOW_VERSION" \
    SLACK_ANNOUNCE_GREEN="$NOTIFY_SLACK_ALWAYS" \
    TEST_JOB_FAILED="$TEST_JOB_FAILED" \
    MIRROR_SUMMARY="$mirror_summary" \
      node scripts/notify-slack.mjs || warn "the Slack notification failed (does not fail the run)."
  fi
}

# ---------------------------------------------------------------------------
# VERDICT — "Fail scheduled run on an incomplete, empty or partial report"
# ---------------------------------------------------------------------------

phase_verdict() {
  log "Verdict"
  info "report:   $RUN_DIR/playwright-report/index.html"
  info "results:  $RUN_DIR/results.json"
  info "metadata: $RUN_DIR/run-metadata.json"

  local failed=0
  # Ordered before the empty branch on purpose. A failed merge leaves no report, so
  # guard 2 reports it as empty — and "ZERO tests executed, find out why nothing ran"
  # would then be a true sentence pointing at the wrong repair. The shards ran; what
  # failed was combining them, and that is a different day's work. (#1726)
  if [ "${MERGE_OK:-true}" = "false" ]; then
    err "the shards RAN and the MERGE failed — there is no report to read, and the tests are not what broke."
    err "Triage: read $RUN_DIR/logs/merge.log; the blobs are in $RUN_DIR/all-blobs and can be merged again by hand."
    failed=1
  elif [ "${RUN_EMPTY:-true}" = "true" ]; then
    err "ZERO tests executed — an infrastructure abort, not a test failure. Triage: find out why nothing ran, not which test broke."
    [ -n "${RUN_FIRST_ERROR:-}" ] && err "first error: $RUN_FIRST_ERROR"
    failed=1
  elif [ "${RUN_PARTIAL:-false}" = "true" ]; then
    err "PARTIAL run — ${RUN_TESTS:-0} result(s) but ${RUN_ERRORS:-0} top-level error(s): a shard aborted before running its specs. The totals are UNDERCOUNTED."
    failed=1
  elif [ "${SHARD_COMPLETE:-true}" = "false" ]; then
    err "INCOMPLETE report — a shard blob is missing."
    failed=1
  fi
  if [ "${TEST_JOB_FAILED:-0}" = "1" ]; then
    err "at least one shard or scheduled lane had a failing test."
    failed=1
  fi
  if [ "${LANES_COMPLETE:-true}" = "false" ]; then
    err "INCOMPLETE report — scheduled lane run(s) left no blob: ${LANES_MISSING}."
    failed=1
  fi
  local lane
  for lane in $E2E_LANES; do
    if [ "$(lane_field "$lane" v.verified)" != "true" ]; then
      err "the $lane lane could not verify what it runs: $(lane_field "$lane" v.reason || true)"
      err "Whether a spec declaring @stable and ${lane}'s tag was left out is UNKNOWN (#1012)."
      err "Triage: $RUN_DIR/lane-$lane.json and logs/lane-$lane-list.log."
      failed=1
    elif [ "$(lane_field "$lane" 'v.missing.length')" != "0" ]; then
      err "spec file(s) declaring an @stable $lane test were ABSENT from that lane's listing: $(lane_field "$lane" "v.missing.join(', ')")"
      failed=1
    fi
  done
  # LISTING COMPLETENESS (#1812/#1818). Its own `if`, never an `elif` of the report
  # chain above: a file that never entered the matrix is a fact about this run's INPUT,
  # and the chain above is about its output. Both can be true, and on a day the report
  # also broke this is the only place the gap is stated at all.
  #
  # FAIL-CLOSED on `verified`: `true` is the only value that lets the run pass, so an
  # empty one — the derivation never ran, a shape change dropped the field — fails
  # rather than reading as agreement. That is the same reading the Actions gate uses,
  # and it is why `phase_prep` can afford to degrade instead of dying.
  if [ "${LISTING_MISSING:-[]}" != "[]" ]; then
    # FAILS ON EVERY GATE PLAN, and the first attempt at this made it conditional —
    # worth recording, because the conditional version is the tempting one.
    #
    # The contradiction it was answering is real: `REQUIRE_PROVIDER_KEYS=0` invites the
    # operator to "accept the narrower comparison", and a spec generated entirely from
    # an absent key is what that costs. So the first fix downgraded a missing file to a
    # report on the `narrow` plan. Measured, that killed the mechanism on the only lane
    # it was added for: `REQUIRE_PROVIDER_KEYS` DEFAULTS to 0 and this VM has no
    # GOOGLE_API_KEY on purpose, so `narrow` is not an opt-in here — it is the lane's
    # permanent state, and the downgrade would have applied to every cause, including
    # the ones #1812 exists to catch (a listing that dies halfway and exits 0, a spec
    # gating collection on something that is not a key at all). The same measurement
    # removes the motive: with only GOOGLE_API_KEY absent this clone loses NOTHING
    # — the narrowing that triggers the plan costs zero files — and it takes all three
    # keys blank to lose one. (Stated as the outcome, not as a count: it read "247 of
    # 247" and was 251 of 251 within the day, #1826.)
    #
    # What the narrowing buys is a comparison whose COUNTS are not comparable to a
    # fully-keyed lane. It was never a licence to report a lane as green over specs it
    # did not run: that is the green-all-skip #1010/#1012 exist to prevent, one level
    # down. So the contradiction is resolved in the PROSE — the `narrow` warning in
    # phase_prep now states this consequence instead of promising a passing run.
    err "spec file(s) declaring an @stable test were ABSENT from this run's listing:"
    err "${LISTING_MISSING}"
    err "No shard ran them and nothing in the report is missing on their account."
    err "Not skipped, not red — absent (#1764)."
    err "The usual cause is this clone's environment missing something a spec gates its"
    err "COLLECTION on; the listing gate above names what it could resolve."
    failed=1
  elif [ "${LISTING_VERIFIED:-}" != "true" ]; then
    err "this run could not verify that its listing contained every spec file declaring an"
    err "@stable test (listing_verified='${LISTING_VERIFIED:-unset}'), so whether a file left"
    err "the matrix is UNKNOWN — which is not the same as no (#1012/#1812)."
    err "Triage: the 'Computing the duration-balanced shard matrix' phase, and"
    err "$RUN_DIR/declared-specs.json."
    failed=1
  fi
  # Listed but NOT declared: coverage this run HAS and the predicate did not predict.
  # Never a failure — reddening a comparison for it inverts the trade — but never
  # silent either, because while it is non-empty the missing list above is a LOWER
  # BOUND: a file the predicate cannot see is a file whose later disappearance it
  # cannot report.
  if [ "${LISTING_UNEXPECTED:-[]}" != "[]" ]; then
    warn "listed but not declared on disk: ${LISTING_UNEXPECTED}"
    warn "No coverage is lost, but the completeness check is blind to these files, so its"
    warn "missing list is a lower bound (#1812)."
  fi
  # A declared provider that was refused: the shards ended before their round, so the
  # verdict would otherwise read as ordinary shard failures and hide the one reason.
  local model_refusal
  model_refusal="$(declared_model_refusal)"
  if [ -n "$model_refusal" ]; then
    err "the declared provider could not be used: $model_refusal"
    err "A declared provider is never swapped for another one, so the refused shard(s)"
    err "ended before their round and ran none of their @stable specs. Declare a provider"
    err "collect-models probes active, or leave it to the rotation."
    failed=1
  fi
  if [ "$REQUIRE_TARGET_VERSION" = "1" ]; then
    case "${TARGET_VERSION_MATCH:-unchecked}" in
      no)
        if [ "${TARGET_RESOLUTION:-}" = "published-image" ] || [ "${TARGET_RESOLUTION:-}" = "declared" ]; then
          # Both are authoritative: the registry says what shipped, and a declaration
          # names the commit that was built and was checked against the image's label.
          err "the target served the wrong Langflow — ${TARGET_VERSION_REASON:-no reason recorded}."
          err "REQUIRE_TARGET_VERSION=1 makes that fatal: a comparison between different"
          err "products describes the changelog, not the environments."
        else
          # The expectation came from the git refs, which run AHEAD of what shipped —
          # upstream tags before it builds. So this may not be a real mismatch, and
          # asserting one would be asserting something the source cannot support. It
          # still fails under REQUIRE, because an expectation that cannot be trusted is
          # not a guarantee either; what changes is the claim.
          err "the version check could not be established authoritatively: the expectation"
          err "came from ${TARGET_RESOLUTION:-an unknown resolution}, not from the published image, and that"
          err "source runs ahead of what shipped. Reported difference: ${TARGET_VERSION_REASON:-none recorded}."
          err "REQUIRE_TARGET_VERSION=1 asks for a guarantee the registry was silent about."
        fi
        failed=1
        ;;
      yes | cycle) ;;
      *)
        if [ -n "$model_refusal" ]; then
          # The refused shards ended before capturing the served version, so the check
          # had nothing to compare. Still a failure, but the remedy in the other branch
          # (turn the check on, fix the resolution) would send the reader after a cause
          # that is not there: the check was on and the resolution worked. (#2111 review)
          err "the version check had no served version to compare: the shards ended at the"
          err "declared provider's refusal above, before capturing it."
        else
          # "Require" has to require. Every way the check itself can fail — the registry
          # or github unreachable, the resolver erroring, the target reporting no version
          # — lands here, and passing green on those is passing green precisely when
          # nobody can tell whether the two lanes ran the same product.
          err "the version check could not be performed (${TARGET_VERSION_MATCH:-unchecked}${TARGET_VERSION_REASON:+: $TARGET_VERSION_REASON})."
          err "REQUIRE_TARGET_VERSION=1 asks for a guarantee, and an unperformed check is"
          err "not a weaker guarantee — it is none. Set CHECK_TARGET_VERSION=1 and make the"
          err "resolution work, or drop REQUIRE_TARGET_VERSION."
        fi
        failed=1
        ;;
    esac
  fi
  [ "$failed" = "0" ] && log "Green run." || true
  return $failed
}

# ---------------------------------------------------------------------------
# MAIN
# ---------------------------------------------------------------------------

main() {
  log "Daily @stable on the VMs — run $RUN_ID"
  info "shards: $SHARDS   tunnel: $LANGFLOW_TUNNEL   event: $EVENT_NAME"

  phase_preflight
  phase_hygiene
  phase_services
  phase_prep

  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN=1 — stopping after the partition."
    return 0
  fi

  phase_shards
  phase_lanes
  phase_merge
  phase_publish
  phase_verdict
}

# Sourcing guard: `source scripts/run-e2e.sh` exercises the functions in isolation.
# The exit-code contract of phase_verdict is tested that way, with no machines and no
# real run — which is the only way that contract gets covered at all.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
