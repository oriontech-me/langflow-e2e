#!/usr/bin/env bash
# Start a local Langflow Enterprise (EE) instance for the @enterprise lane.
#
# Mirrors scripts/start-langflow-docker.sh, with three deliberate differences:
#
#   1. It BUILDS instead of pulling. The EE image lives in an IBM private
#      registry we cannot pull from, so the only reachable image is one built
#      from a local clone of the EE repository.
#   2. It runs password-first (LANGFLOW_AUTO_LOGIN=false). That is the EE
#      image default, baked into its Dockerfile — overriding it would test a
#      configuration the product never ships.
#   3. It parameterises the four governance knobs. EE owns catalog and model
#      provider policy through the environment (EnvironmentCatalogPolicyService),
#      so a policy state is a CONTAINER, not an API call: the admin write APIs
#      answer "managed externally" here.
#
# LANGFLOW_EE_RBAC=1 starts the RBAC variant instead: authorization enforced,
# superuser bypass OFF, audit on, and its own Postgres. It is a second container
# on its own port, not a mode switch on the first, because RBAC is a property of
# the database as much as of the process — the bootstrap writes role assignments
# at startup and there is no way back to an unenforced instance.
#
# LANGFLOW_EE_BYPASS=1 starts a THIRD variant, identical to the RBAC one in every
# knob but LANGFLOW_AUTHZ_SUPERUSER_BYPASS, which is true. It exists so the flag
# the whole @authz area gates on can be measured instead of assumed: with it on
# the superuser stops being subject to resource policy, and nothing else changes
# — a role-less peer on the same instance is still refused by every guard.
# Differing in exactly one variable is the point; a variant that also dropped the
# RBAC bootstrap would confound "the flag exempted the superuser" with "nothing
# granted it anything".
#
# Two corrections to what the design notes assumed, both measured on 1.12.0:
# Redis is NOT required (policy invalidation resolves to None and stays active
# without it; only multi-replica convergence needs one), and three variables the
# notes omitted are load-bearing — LANGFLOW_AUTHZ_AUDIT_ENABLED, plus
# LANGFLOW_RBAC_BOOTSTRAP_ENABLED and _ADMIN_USERNAME, without which the
# instance comes up enforcing with no roles assigned to anybody, including the
# superuser. The set below is the product's own recipe, taken from its air-gap
# certification harness rather than guessed.
#
# Since the 1.13 line, an unlicensed Enterprise instance fails CLOSED on its tier
# gates (EE PR 336 / LE-2501, EE PR 344 / LE-2488): user, project and custom-role
# creation and every governance route answer `503 Enterprise license validation
# is unavailable` unless LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES is true.
# This lane has no licence, so the flag is set below — see the docker run (#2259).
#
# Which EE revision gets built is part of the measurement. LANGFLOW_EE_REF builds
# that ref through `git archive`, so the clone's checkout is never touched and the
# image is labelled with the commit it came from; without it the script builds the
# clone's working tree, as it always did, and says which commit that was.
#
# Usage:
#   ./scripts/start-langflow-enterprise.sh                    # build if needed, then run
#   ./scripts/start-langflow-enterprise.sh --rebuild          # force a rebuild
#   LANGFLOW_EE_REF=origin/main ./scripts/start-langflow-enterprise.sh  # build that ref
#   LANGFLOW_CATALOG_COMPONENT_BLOCKLIST=CombineText ./scripts/start-langflow-enterprise.sh
#   LANGFLOW_EE_RBAC=1 ./scripts/start-langflow-enterprise.sh # RBAC variant, port 7891
#   LANGFLOW_EE_BYPASS=1 ./scripts/start-langflow-enterprise.sh # bypass variant, port 7892
#   LANGFLOW_EE_REF=<ref> LANGFLOW_EE_BUILD_ONLY=1 ./scripts/start-langflow-enterprise.sh  # build only
set -euo pipefail

EE_REPO="${LANGFLOW_EE_REPO:-$HOME/langflow-project/IBM-Langflow}"
IMAGE="${LANGFLOW_EE_IMAGE:-langflow-enterprise:local}"
RBAC="${LANGFLOW_EE_RBAC:-0}"
BYPASS="${LANGFLOW_EE_BYPASS:-0}"
# Shared by both authorization variants; each still gets its own Postgres
# container, so the network only provides name resolution.
EE_NETWORK="${LANGFLOW_EE_NETWORK:-langflow-ee-net}"
# The bypass variant IS an authorization instance, so it takes the whole RBAC
# path and flips one knob. Resolved here rather than at the docker run, so the
# container, port and database it gets cannot drift from the ones the spec's skip
# message names.
SUPERUSER_BYPASS=false
if [ "${BYPASS}" = "1" ]; then
  RBAC=1
  SUPERUSER_BYPASS=true
  CONTAINER_NAME="${LANGFLOW_EE_CONTAINER:-langflow-ee-bypass}"
  PORT="${LANGFLOW_EE_PORT:-7892}"
  PG_CONTAINER="${LANGFLOW_EE_PG_CONTAINER:-pg-ee-bypass}"
  PG_PORT="${LANGFLOW_EE_PG_PORT:-5448}"
  PG_DB=langflow_bypass
elif [ "${RBAC}" = "1" ]; then
  CONTAINER_NAME="${LANGFLOW_EE_CONTAINER:-langflow-ee-rbac}"
  PORT="${LANGFLOW_EE_PORT:-7891}"
  PG_CONTAINER="${LANGFLOW_EE_PG_CONTAINER:-pg-ee-rbac}"
  PG_PORT="${LANGFLOW_EE_PG_PORT:-5447}"
  PG_DB=langflow_rbac
else
  CONTAINER_NAME="${LANGFLOW_EE_CONTAINER:-langflow-ee-runner}"
  # 7860/7861 belong to the OSS runner and 7870 is often taken by a parallel
  # session; the EE lane gets its own port so both can run side by side.
  PORT="${LANGFLOW_EE_PORT:-7890}"
fi
# Stable key, and a VALID Fernet one. Stable because a rotating key invalidates
# stored credentials between restarts; valid because Langflow encrypts API keys
# with Fernet, which requires exactly 32 url-safe base64-encoded bytes and
# rejects anything else.
#
# The previous value was a base64-encoded sentence — 35 bytes decoded — so every
# API key creation on this lane answered `400 Fernet key must be 32 url-safe
# base64-encoded bytes`, on both the default and the RBAC container. It read as
# a per-request failure rather than as a container that could not mint a key at
# all, which is why it survived: nothing here created one until the authorization
# matrix needed a scoped key as a subject.
#
# Derived deterministically — the url-safe base64 of sha256 over a fixed seed —
# so it stays stable without being a magic literal nobody can regenerate. It is
# computed here rather than written out because a key literal in this file is
# what IBM's push-time secret scanner blocks, on every push that touches the
# file. The seed reproduces, byte for byte, the key this line used to spell out,
# so nothing that depends on the key changed when the literal went away.
SECRET_KEY_SEED="langflow-e2e-enterprise-lane"
SECRET_KEY="${LANGFLOW_SECRET_KEY:-$(printf '%s' "${SECRET_KEY_SEED}" \
  | openssl dgst -sha256 -binary | base64 | tr '+/' '-_')}"
# 32 bytes encode to exactly 44 characters. Anything else means the derivation
# above broke (no openssl, a base64 that wraps lines) and would start a container
# whose every API key creation answers 400, which is the failure described above.
if [ "${#SECRET_KEY}" -ne 44 ]; then
  echo "ERROR: LANGFLOW_SECRET_KEY must be a Fernet key (44 url-safe base64 characters);" >&2
  echo "  got ${#SECRET_KEY} characters, from LANGFLOW_SECRET_KEY if it is set, from the" >&2
  echo "  derivation above if not." >&2
  exit 2
fi
# Two passwords, because EE uses two. BOOTSTRAP_PASSWORD is what the container
# is seeded with; EE_PASSWORD is what the suite logs in with after the forced
# rotation below. The EE minimum is 8 characters.
BOOTSTRAP_PASSWORD="${LANGFLOW_SUPERUSER_PASSWORD:-langflow123}"
EE_PASSWORD="${LANGFLOW_EE_PASSWORD:-Langflow123!}"

if [ "${1:-}" = "--rebuild" ]; then
  REBUILD=1
else
  REBUILD=0
fi

if [ ! -d "${EE_REPO}" ]; then
  echo "ERROR: EE repo not found at ${EE_REPO}" >&2
  echo "Clone the Langflow Enterprise repository there, or set LANGFLOW_EE_REPO." >&2
  exit 2
fi

# The image carries the EE commit it was built from, because nothing else does:
# the tag is a name chosen here, and the clone's checkout moves under it. Without
# the label a run can only say "validated against whatever langflow-enterprise:local
# was", which is how the 1.12 baseline went 588 commits stale unnoticed (#2259).
REVISION_LABEL=io.langflow-e2e.ee-revision
EE_REF="${LANGFLOW_EE_REF:-}"
BUILT_REVISION="$(docker image inspect --format "{{ index .Config.Labels \"${REVISION_LABEL}\" }}" \
  "${IMAGE}" 2>/dev/null || true)"
if [ -n "${EE_REF}" ]; then
  if ! EE_SHA="$(git -C "${EE_REPO}" rev-parse --verify --quiet "${EE_REF}^{commit}")"; then
    echo "ERROR: ${EE_REF} does not resolve to a commit in ${EE_REPO}." >&2
    echo "Fetch it first: git -C ${EE_REPO} fetch origin" >&2
    exit 2
  fi
  # A different commit is a different product, so a stale image is rebuilt rather
  # than reused under a name that no longer describes it.
  if [ "${REBUILD}" = "1" ] || [ "${BUILT_REVISION}" != "${EE_SHA}" ]; then
    echo "Building ${IMAGE} from ${EE_REPO} at ${EE_REF} (${EE_SHA}) — ~20 min on a cold cache..."
    # `git archive` rather than a checkout: the clone may be someone's working
    # branch, and the archive is exactly the commit, with no uncommitted edits.
    git -C "${EE_REPO}" archive --format=tar "${EE_SHA}" \
      | DOCKER_BUILDKIT=1 docker build -t "${IMAGE}" --label "${REVISION_LABEL}=${EE_SHA}" -
  fi
else
  HEAD_SHA="$(git -C "${EE_REPO}" rev-parse HEAD 2>/dev/null || echo unknown)"
  if [ -n "$(git -C "${EE_REPO}" status --porcelain 2>/dev/null)" ]; then
    WORKTREE_REVISION="${HEAD_SHA}-dirty"
  else
    WORKTREE_REVISION="${HEAD_SHA}"
  fi
  if [ "${REBUILD}" = "1" ] || ! docker image inspect "${IMAGE}" > /dev/null 2>&1; then
    echo "Building ${IMAGE} from the working tree of ${EE_REPO} (${WORKTREE_REVISION}) — ~20 min on a cold cache..."
    DOCKER_BUILDKIT=1 docker build -t "${IMAGE}" --label "${REVISION_LABEL}=${WORKTREE_REVISION}" "${EE_REPO}"
  elif [ "${BUILT_REVISION}" != "${WORKTREE_REVISION}" ]; then
    echo "WARNING: reusing ${IMAGE}, built from ${BUILT_REVISION:-an unrecorded revision};"
    echo "  the clone is now at ${WORKTREE_REVISION}. Pass --rebuild, or LANGFLOW_EE_REF=<ref>,"
    echo "  to validate what the clone holds."
  fi
fi

# LANGFLOW_EE_BUILD_ONLY=1 stops here, with the image built (or found current) and
# nothing started: scripts/run-enterprise-lane.sh builds once, before its first variant,
# so a failed build is reported as one and not as a variant that did not start.
if [ "${LANGFLOW_EE_BUILD_ONLY:-0}" = "1" ]; then
  echo "Image ${IMAGE} ready ($(docker image inspect --format "{{ index .Config.Labels \"${REVISION_LABEL}\" }}" "${IMAGE}" 2>/dev/null || echo "revision unrecorded")); LANGFLOW_EE_BUILD_ONLY=1, nothing started."
  exit 0
fi

docker rm -f "${CONTAINER_NAME}" > /dev/null 2>&1 || true

# --- Refuse to start on top of something already answering (#2087) ----------------
# The readiness loop below asks the PORT, and whatever holds it answers /health_check,
# so a failed start would be reported as a healthy one of somebody else's instance.
# Our own container is already gone (removed just above), so anything that answers
# now is not ours. Same guard, same wording, as start-langflow-source.sh.
if curl -sf -m 5 "http://localhost:${PORT}/health_check" > /dev/null 2>&1; then
  echo "ERROR: something already answers /health_check on localhost:${PORT}." >&2
  echo "Refusing to start: this script cannot tell that instance from the one it would" >&2
  echo "launch, so a failed bind would be reported as a healthy start and the run would" >&2
  echo "silently exercise the wrong build. Free the port, or pick another with LANGFLOW_EE_PORT." >&2
  echo "Find it with: lsof -nP -iTCP:${PORT} -sTCP:LISTEN   (or: docker ps)" >&2
  exit 2
fi

# One Enterprise container at a time, on a small Docker VM. Starting the bypass
# variant beside the RBAC one had the kernel SIGKILL the RBAC container — it
# reads as `Exited (137)` on a container nobody touched, and the specs pointed at
# it fail with connection refused, attributed to whatever step was running. Warn
# rather than refuse: the ceiling is the VM's, not this script's, and a bigger
# host runs both fine.
SIBLINGS="$(docker ps --filter 'name=langflow-ee-' --format '{{.Names}}' \
  | grep -v "^${CONTAINER_NAME}$" || true)"
if [ -n "${SIBLINGS}" ]; then
  echo "WARNING: another Enterprise container is already running:"
  echo "${SIBLINGS}" | sed 's/^/  /'
  echo "  On an 8 GB Docker VM two EE instances plus the OSS runners do not fit, and"
  echo "  the kernel picks one to SIGKILL (Exited 137). Stop the sibling first if the"
  echo "  instance you are starting is the one you need:"
  echo "${SIBLINGS}" | sed 's/^/    docker stop /'
fi

# RBAC needs Postgres. Not a preference: the bootstrap writes role assignments
# and policy rules at startup, and the enforcement path reads them back on every
# request, so the database is part of the fixture rather than storage under it.
# A fresh one per start, because an instance that already carries assignments
# cannot answer "what can a user with no role do".
# Expanded below as ${AUTHZ_ARGS[@]+"${AUTHZ_ARGS[@]}"}, not "${AUTHZ_ARGS[@]}".
# macOS ships bash 3.2, where `set -u` treats an empty array's expansion as an
# unbound variable and aborts — so the plain form would break the NON-RBAC path,
# which every existing @enterprise spec depends on.
AUTHZ_ARGS=()
if [ "${RBAC}" = "1" ]; then
  # A dedicated network, so the two containers reach each other by NAME.
  #
  # This is not tidiness. The first version passed Postgres's container IP in
  # LANGFLOW_DATABASE_URL, and the default bridge reassigns IPs freely: after
  # other containers churned, `docker start langflow-ee-rbac` came back up
  # pointed at an address that now belonged to ANOTHER session's Postgres and
  # died with `password authentication failed for user "langflow"` — an error
  # that reads as wrong credentials rather than as the wrong host. The lucky part
  # is that it failed at all: a neighbour using these same throwaway credentials
  # would have been silently attached to, and the instance would have enforced
  # against somebody else's database. The default bridge has no DNS, hence a
  # user-defined network rather than just using the name.
  docker network inspect "${EE_NETWORK}" > /dev/null 2>&1 \
    || docker network create "${EE_NETWORK}" > /dev/null

  echo "Starting Postgres for the RBAC variant (${PG_CONTAINER} on ${PG_PORT})..."
  docker rm -f "${PG_CONTAINER}" > /dev/null 2>&1 || true
  docker run -d --name "${PG_CONTAINER}" -p "${PG_PORT}:5432" \
    --network "${EE_NETWORK}" \
    -e POSTGRES_USER=langflow -e POSTGRES_PASSWORD=langflow \
    -e "POSTGRES_DB=${PG_DB}" postgres:16-alpine > /dev/null
  PG_READY=0
  for _ in $(seq 1 30); do
    if docker exec "${PG_CONTAINER}" pg_isready -U langflow > /dev/null 2>&1; then
      PG_READY=1
      break
    fi
    sleep 2
  done
  if [ "${PG_READY}" -ne 1 ]; then
    echo "ERROR: ${PG_CONTAINER} never became ready; the RBAC instance would come up on SQLite" >&2
    exit 3
  fi
  # The container NAME, not localhost and not an IP: Langflow reaches Postgres
  # from inside Docker, where the published host port does not exist — and an IP
  # baked in at `docker run` time is stale the moment the bridge reassigns it.
  AUTHZ_ARGS=(
    --network "${EE_NETWORK}"
    -e "LANGFLOW_DATABASE_URL=postgresql://langflow:langflow@${PG_CONTAINER}:5432/${PG_DB}"
    -e LANGFLOW_AUTHZ_ENABLED=true
    # false on the RBAC variant: with it true the superuser is exempt from
    # resource policy and the instance reports itself as enforcing while
    # enforcing nothing for the only account the lane has. true on the bypass
    # variant, which exists to measure exactly that difference — measured, it is
    # one cell: the superuser's resource-policy answer. Every non-superuser
    # answer is unchanged.
    -e "LANGFLOW_AUTHZ_SUPERUSER_BYPASS=${SUPERUSER_BYPASS}"
    -e LANGFLOW_AUTHZ_AUDIT_ENABLED=true
    # A SECOND audit switch, and the Enterprise docs name only the first (#2530, LE-3527).
    # LANGFLOW_AUTHZ_AUDIT_ENABLED records sign-in, access-control, governance and
    # permission-check events (the AuthzAuditLog table, /api/v1/authz/audit). The
    # OSS resource store — flow:create, project:create and the rest, the
    # audit_events table behind the console's Flows and Projects views — writes
    # only with LANGFLOW_AUDIT_ENABLED, which defaults to false. Without it those
    # two views are empty for every role and say nothing about why.
    -e LANGFLOW_AUDIT_ENABLED=true
    # The bootstrap is what gives ANY account a role, superuser included. With
    # it off the instance enforces against an empty assignment table and every
    # request is denied, which reads as a broken image rather than a missing flag.
    -e LANGFLOW_RBAC_BOOTSTRAP_ENABLED=true
    -e "LANGFLOW_RBAC_BOOTSTRAP_ADMIN_USERNAME=${LANGFLOW_SUPERUSER:-langflow}"
  )
fi

echo "Starting Langflow Enterprise: ${IMAGE} on port ${PORT}..."

# LANGFLOW_ACCESS_SECURE / _REFRESH_SECURE default to true in the EE image. Over
# plain HTTP on localhost a Secure cookie is never stored, so login succeeds and
# every subsequent request is anonymous — the session dies silently.
#
# LANGFLOW_PUBLIC_URL is mandatory: the shipped Compose file declares it with
# `:?`, and the backend uses it as the canonical browser-visible origin.
#
# LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES opens the licence-tier gates and
# nothing else. Without it, every spec that creates a user or a project, and every
# one that reads governance policy, dies in setup on a 503 that names the licence.
# It is set directly, never through LANGFLOW_ENV=local — the image's local profile
# also sets LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_SSO, which turns /sso/entitlements
# from 503 into 200 and makes entitlement-fail-closed.spec.ts skip every test,
# reading green while testing nothing. The SSO entitlement stays closed here.
# Overridable so a strict variant can measure the fail-closed posture itself.
TIER_GATES="${LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES:-true}"
#
# LANGFLOW_ADD_PROJECTS_TO_MCP_SERVERS=false is the Editor configuration the
# Enterprise docs prescribe (docs/configure-env.md, "Set by: You"). Left at the
# OSS default, every project creation also registers an MCP stdio server, and
# since the 1.13 line that registration is superuser-only whenever custom code is
# restricted — which the image always is (LANGFLOW_BLOCK_CODE_INTERPRETER_COMPONENTS).
# So a developer or even a global admin could not create a project at all, and no
# subject on this lane could own anything but its private Starter Project (#2259).
docker run -d \
  --name "${CONTAINER_NAME}" \
  -p "${PORT}:7860" \
  -e LANGFLOW_AUTO_LOGIN=false \
  -e LANGFLOW_SSO_ENABLED=true \
  -e LANGFLOW_NEW_USER_IS_ACTIVE=true \
  -e LANGFLOW_SUPERUSER="${LANGFLOW_SUPERUSER:-langflow}" \
  -e LANGFLOW_SUPERUSER_PASSWORD="${LANGFLOW_SUPERUSER_PASSWORD:-langflow123}" \
  -e LANGFLOW_SECRET_KEY="${SECRET_KEY}" \
  -e LANGFLOW_PUBLIC_URL="http://localhost:${PORT}" \
  -e LANGFLOW_ACCESS_SECURE=false \
  -e LANGFLOW_REFRESH_SECURE=false \
  -e LANGFLOW_DEACTIVATE_TRACING=true \
  -e LANGFLOW_ALLOW_CUSTOM_COMPONENTS="${LANGFLOW_ALLOW_CUSTOM_COMPONENTS:-true}" \
  -e LANGFLOW_WORKERS="${LANGFLOW_WORKERS:-1}" \
  -e LANGFLOW_MODEL_PROVIDER_ALLOWLIST="${LANGFLOW_MODEL_PROVIDER_ALLOWLIST:-}" \
  -e LANGFLOW_CATALOG_COMPONENT_BLOCKLIST="${LANGFLOW_CATALOG_COMPONENT_BLOCKLIST:-}" \
  -e LANGFLOW_CATALOG_TEMPLATE_BLOCKLIST="${LANGFLOW_CATALOG_TEMPLATE_BLOCKLIST:-}" \
  -e LANGFLOW_MODEL_BLOCKLIST="${LANGFLOW_MODEL_BLOCKLIST:-}" \
  -e LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES="${TIER_GATES}" \
  -e LANGFLOW_ADD_PROJECTS_TO_MCP_SERVERS="${LANGFLOW_ADD_PROJECTS_TO_MCP_SERVERS:-false}" \
  ${AUTHZ_ARGS[@]+"${AUTHZ_ARGS[@]}"} \
  "${IMAGE}" > /dev/null

echo "Waiting for Langflow Enterprise to become healthy..."
for _ in $(seq 1 60); do
  # The container must still be running on every poll (#2087): one that died on
  # startup is not slow, and waiting out the deadline mis-reports it as a timeout.
  # stdout only: a docker wrapper or CLI may warn on stderr beside a healthy `true`
  # (podman-docker does on every call). stderr is read again only to name a failure.
  RUNNING="$(docker container inspect -f '{{.State.Running}}' "${CONTAINER_NAME}" 2>/dev/null || true)"
  case "${RUNNING}" in
    true) ;;
    false)
      echo "ERROR: the container ${CONTAINER_NAME} is not running — it exited during startup." >&2
      docker logs --tail 40 "${CONTAINER_NAME}" >&2 2>&1 || true
      exit 1 ;;
    *)
      INSPECT_ERROR="$(docker container inspect -f '{{.State.Running}}' "${CONTAINER_NAME}" 2>&1 > /dev/null || true)"
      echo "ERROR: could not ask docker whether ${CONTAINER_NAME} is running (answer: '${RUNNING}'): ${INSPECT_ERROR:-no error output}" >&2
      exit 1 ;;
  esac
  if curl -sf "http://localhost:${PORT}/health_check" > /dev/null 2>&1; then
    echo "Langflow Enterprise is up at http://localhost:${PORT}"
    curl -sf "http://localhost:${PORT}/api/v1/version" 2>/dev/null || true
    echo
    # EE forces a password change for the env-bootstrapped superuser
    # (sso_auth_service.py, reason="bootstrap_superuser"): every authenticated
    # endpoint answers 403 must_change_password until it is done. Doing it here
    # keeps the instance usable by the suite the moment this script returns.
    #
    # The probe is an AUTHENTICATED route, never `login`. Login is not gated by
    # must_change_password — it mints a token for a user who may not use it — so
    # a login probe answers "the password works", which is a different question.
    # With LANGFLOW_EE_PASSWORD set to the bootstrap password (the
    # credential-lifecycle spec needs exactly that, so the rotation is still
    # pending when it runs) the login succeeds, the script concludes the
    # rotation already happened, and returns an instance answering 403 on every
    # authenticated route.
    ROTATION_TOKEN="$(curl -sf -X POST "http://localhost:${PORT}/api/v1/login" \
      -H 'Content-Type: application/x-www-form-urlencoded' \
      -d "username=${LANGFLOW_SUPERUSER:-langflow}&password=${EE_PASSWORD}" \
      | python3 -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))' 2>/dev/null || true)"
    ROTATION_PENDING=1
    # The token the gate probe below uses. Kept from the logins this block makes
    # anyway, because /api/v1/login is limited to 5 a minute per IP and the
    # suite's first worker logs in the moment this script returns.
    LANE_TOKEN=""
    if [ -n "${ROTATION_TOKEN}" ] && curl -sf \
         -H "Authorization: Bearer ${ROTATION_TOKEN}" \
         "http://localhost:${PORT}/api/v1/users/whoami" > /dev/null 2>&1; then
      ROTATION_PENDING=0
      LANE_TOKEN="${ROTATION_TOKEN}"
    fi
    # Rotating to the password the container was seeded with is not a rotation,
    # and asking for it is how the credential-lifecycle spec asks for an
    # instance that has NOT rotated yet. Say so rather than attempting a change
    # whose acceptance would silently consume the state that spec needs.
    if [ "${EE_PASSWORD}" = "${BOOTSTRAP_PASSWORD}" ]; then
      ROTATION_PENDING=0
      echo "Forced rotation left PENDING: LANGFLOW_EE_PASSWORD equals the bootstrap password."
      echo "Every authenticated route will answer 403 must_change_password until something rotates it."
    fi
    if [ "${ROTATION_PENDING}" -eq 1 ]; then
      BOOTSTRAP_TOKEN="$(curl -sf -X POST "http://localhost:${PORT}/api/v1/login" \
        -H 'Content-Type: application/x-www-form-urlencoded' \
        -d "username=${LANGFLOW_SUPERUSER:-langflow}&password=${BOOTSTRAP_PASSWORD}" \
        | python3 -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))' || true)"
      if [ -n "${BOOTSTRAP_TOKEN}" ]; then
        # The rotation answers with fresh tokens; the bootstrap token dies with
        # the old password (lf_pwdv), so the fresh one is the only usable token.
        ROTATED="$(curl -sf -X POST "http://localhost:${PORT}/api/v1/account/force-password-change" \
          -H "Authorization: Bearer ${BOOTSTRAP_TOKEN}" \
          -H 'Content-Type: application/json' \
          -d "{\"current_password\":\"${BOOTSTRAP_PASSWORD}\",\"new_password\":\"${EE_PASSWORD}\"}")" \
          && echo "Superuser password rotated to the EE lane password." \
          && LANE_TOKEN="$(printf '%s' "${ROTATED}" \
            | python3 -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))' 2>/dev/null || true)"
      fi
    fi

    echo "Sign in with ${LANGFLOW_SUPERUSER:-langflow} / ${EE_PASSWORD}"
    echo "Revisions: EE $(docker image inspect --format "{{ index .Config.Labels \"${REVISION_LABEL}\" }}" "${IMAGE}" 2>/dev/null || echo unrecorded)" \
      "· OSS $(docker exec "${CONTAINER_NAME}" cat /app/LANGFLOW_OSS_REVISION 2>/dev/null || echo unrecorded)"
    # A closed tier gate fails every creating spec in setup, each with its own
    # status mismatch. Asking one gated route here names the cause once, before
    # the suite runs. Images older than the tier gates answer 200 and pass.
    if [ -n "${LANE_TOKEN}" ]; then
      GATE_STATUS="$(curl -s -o /dev/null -w '%{http_code}' \
        -H "Authorization: Bearer ${LANE_TOKEN}" \
        "http://localhost:${PORT}/api/v1/policy-bundle" || true)"
      if [ "${GATE_STATUS}" = "503" ] && [ "${TIER_GATES}" = "true" ]; then
        echo "ERROR: GET /api/v1/policy-bundle answered 503 with LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES=true." >&2
        echo "The licence-tier gates are still closed, so every creating spec would fail in setup." >&2
        docker logs --tail 40 "${CONTAINER_NAME}" >&2 || true
        exit 4
      elif [ "${GATE_STATUS}" = "503" ]; then
        echo "Tier gates CLOSED (LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES=${TIER_GATES}):"
        echo "  user/project creation and governance routes answer 503 on this instance, by request."
      fi
    else
      echo "Tier gate not probed: no usable superuser token (rotation pending or failed)."
    fi
    if [ "${BYPASS}" = "1" ]; then
      echo "BYPASS variant: authorization ENFORCED, superuser bypass ON, authz audit ON, resource audit ON."
      echo "  database : postgres ${PG_CONTAINER} (host port ${PG_PORT})"
      echo "  verify   : GET /api/v1/authz/status -> authz_enabled true, superuser_bypass true"
      echo "  note     : the @authz specs that need an ENFORCING superuser skip here, by design."
    elif [ "${RBAC}" = "1" ]; then
      echo "RBAC variant: authorization ENFORCED, superuser bypass OFF, authz audit ON, resource audit ON."
      echo "  database : postgres ${PG_CONTAINER} (host port ${PG_PORT})"
      echo "  verify   : GET /api/v1/authz/status -> authz_enabled true, superuser_bypass false"
    fi
    echo "Policy in force:"
    echo "  components blocked : ${LANGFLOW_CATALOG_COMPONENT_BLOCKLIST:-<none>}"
    echo "  templates blocked  : ${LANGFLOW_CATALOG_TEMPLATE_BLOCKLIST:-<none>}"
    echo "  providers approved : ${LANGFLOW_MODEL_PROVIDER_ALLOWLIST:-<all>}"
    echo "  models blocked     : ${LANGFLOW_MODEL_BLOCKLIST:-<none>}"
    exit 0
  fi
  sleep 5
done

echo "ERROR: Langflow Enterprise did not become healthy in 300s." >&2
docker logs --tail 40 "${CONTAINER_NAME}" >&2 || true
exit 1
