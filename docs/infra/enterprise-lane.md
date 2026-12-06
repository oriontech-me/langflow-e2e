# The @enterprise lane executor

`scripts/run-enterprise-lane.sh` runs the whole `@enterprise` lane against an
Enterprise build of one IBM-Langflow ref (#2648): it builds the image once, starts each
variant in turn, runs the spec files that assert it, and removes it. It is the first
step of the EE daily (a routine on the QA VM calls it, in a later PR); by hand it is the
way to run the lane end to end.

```bash
LANGFLOW_EE_REPO=/path/to/IBM-Langflow ENTERPRISE_FETCH_BRANCH=release-1.14.0 \
  ./scripts/run-enterprise-lane.sh
LANGFLOW_EE_REPO=/path/to/IBM-Langflow LANGFLOW_EE_REF=origin/main \
  ENTERPRISE_VARIANTS="rbac bypass" ./scripts/run-enterprise-lane.sh
```

The inputs, outputs and exit codes are in the script's header.

## Why the lane is a sequence of containers

An Enterprise configuration is a container, not an API state. RBAC is a property of
the database the bootstrap writes at startup. The superuser bypass and the declared
catalog and model policy are environment variables, read once. The superuser's forced
rotation is pending exactly once per container. So each configuration a spec asserts
is a container started by `scripts/start-langflow-enterprise.sh` with that variant's
knobs, all on one port, one at a time (two EE instances side by side have had the
kernel kill one, see the start script).

The variants, the knobs each is started with and the spec files each runs are in
`scripts/lib/enterprise-lane.mjs`:

| Variant | Started with | Runs |
|---|---|---|
| `first-login` | the lane password equal to the bootstrap one, so the rotation stays pending | `auth/credential-lifecycle`, which consumes it |
| `default` | nothing | the rest of `auth/` |
| `governance` | the four declared-policy knobs, set to the governance specs' constants | `governance/` |
| `rbac` | `LANGFLOW_EE_RBAC=1` (authorization enforced, bypass off, its own Postgres) | `admin-console/`, `authz/` |
| `bypass` | `LANGFLOW_EE_BYPASS=1` (the rbac variant with the superuser bypass on) | `authz/guard-ladder-and-superuser-bypass` |

A spec may run under more than one variant: the guard ladder's first two tests need
`rbac` and its third needs `bypass`.

## The login budget

EE allows 5 logins per minute per IP and counts failed attempts too. The start script
spends 2 or 3 of them on the superuser's rotation, so the executor waits
`ENTERPRISE_LOGIN_COOLDOWN_S` (60 s) after each variant starts, before its specs run.
Without the wait, the bypass variant's spec, which logs in several users at once, met a
`429` on the first run on the QA VM (2026-12-06). Retries spend the same budget, so the
lane runs with one (`ENTERPRISE_RETRIES`).

## Why a skipped test can break the lane

The specs skip on an instance that is not theirs (`requireRbacInstance`,
`requireBypassInstance`, `requireEnvironmentPolicy`, `requireNoEnterpriseLicence`).
For one spec pointed at the wrong instance that is the honest verdict. For a lane it is
the wrong one: a variant started with the wrong knobs, or never started, would report
green with nothing evaluated (#1010's all-skip). So the summary calls a test skipped in
every variant it ran in **unevaluated**, and an unevaluated test breaks the lane (exit
3). A test skipped in one variant and run in another is fine; a `test.fixme` is
reported apart.

The map is checked before anything is built. A listed `@enterprise` spec mapped to no
variant, or a mapped file the listing does not hold, breaks the lane: the first would
never run anywhere, the second claims coverage the listing does not have. With
`ENTERPRISE_STABLE=1` (only the tests carrying `@stable` too) a mapped spec with no
`@stable` test is legitimately absent, so it is reported and does not break it. The
unit test `scripts/lib/enterprise-lane.test.mjs` also checks the map against the
specs on disk.

## What the run leaves

The run directory (`runs/enterprise/<UTC stamp>` by default) holds the listing and the
plan, each variant's Playwright JSON report and logs, `run-metadata.json` (the EE ref
and commit, the OSS revision the image was built from, the Langflow version, the build
time) and the summary, as JSON and text.

The lane's containers (`langflow-ee-lane-<variant>`, `pg-ee-lane-<variant>`) are
removed after each variant and on any exit. `ENTERPRISE_PRUNE=1` also removes the image
and the build cache. `docker builder prune -af` is machine-wide, so run it under the
heavy-lane lock, as the on-demand executor does. One cold build of `release-1.14.0` on
the QA VM took 5 min 44 s and left about 13 GB of image and cache (2026-12-06).

## Credentials and the proxy

The executor never names a credential or a proxy. It fetches from the clone it is
pointed at, so the clone's own git config has to carry them. On the QA VM that is the
destination's credential helper and proxy, set on the clone when it was made, outside
this repository.

## Nothing leaks in from the caller

The superuser's identity is pinned for every start and every run (`LANE_IDENTITY`: user
`langflow`, bootstrap password `langflow123`, lane password `Langflow123!`; first-login
starts with the lane password equal to the bootstrap one). Every other knob the start
script or the specs read is removed from the caller's environment first (`SCRUBBED_ENV`,
printed by `node scripts/enterprise-lane.mjs scrub`). Without that, a variable a manual
session left exported reached every variant: a `LANGFLOW_EE_PASSWORD` rotated four
containers to a password the specs did not log in with, and a leftover
`LANGFLOW_EE_RBAC` or blocklist turned the default variant into another one. Pinning
also beats `.env`, which `playwright.config.ts` loads without overriding the
environment. A unit test fails when the start script grows a knob that is neither
scrubbed nor set by the executor.

Before building, the executor refuses three runs it could not trust: another Enterprise
container running beside the lane's, a variant subset that splits a spec from its other
variants (`ENTERPRISE_VARIANTS=rbac` alone would leave the guard ladder's bypass test
unevaluated, so add `bypass`), and a map that disagrees with the listing. With
`ENTERPRISE_STABLE=1` and nothing promoted, the run is `empty`, exits 0 and builds
nothing; a caller has to read the status, because `empty` is not `green`. The rbac and
bypass Postgres publish `ENTERPRISE_PG_PORT` (5460), apart from the start script's
defaults, which a hand-started variant uses.
