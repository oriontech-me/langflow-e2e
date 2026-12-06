// The @enterprise lane's variants and the decisions over them (#2648), in one place, as
// scripts/lib/scheduled-lanes.mjs is for the lanes the VM daily schedules.
//
// An Enterprise instance is a CONTAINER configuration, not an API state: RBAC is a
// property of the database the bootstrap writes at startup, the superuser bypass and
// the declared catalog/model policy are environment variables read once, and the
// first-login rotation exists once per container. So the lane is a sequence of
// containers, each started by scripts/start-langflow-enterprise.sh with the variant's
// `start` environment, each running the spec files that assert that configuration.
//
// The specs SKIP on an instance that is not theirs (requireRbacInstance,
// requireBypassInstance, requireEnvironmentPolicy, requireNoEnterpriseLicence): skipping
// is the honest verdict for one spec pointed at the wrong instance, and the wrong
// verdict for a lane, which would then report green with nothing evaluated (#1010's
// all-skip). That is why summarize() calls a test skipped in every variant it ran in
// `unevaluated` and breaks the lane on it, where the serving lane relies on its specs
// throwing instead.
//
// Paths are relative to the Playwright rootDir (tests/), as a listing names them.

const ENT = "tests-automations/regression/enterprise";

/** The tag and flag the lane is listed and run under (tests/fixtures/lane.ts). */
export const ENTERPRISE_TAG = "@enterprise";
export const ENTERPRISE_FLAG = "PW_ENTERPRISE";

/**
 * The identity every variant is started and tested with, pinned rather than inherited:
 * the start script seeds the superuser with the bootstrap password and rotates it to
 * the lane password, and the specs log in with the same two (enterprise-auth.ts,
 * credential-lifecycle.spec.ts). A caller's exported value, or a `.env` one
 * (playwright.config.ts loads it without overriding the environment), would otherwise
 * split the two sides: a container rotated to one password and specs logging in with
 * another (#2648 review). A variant overrides these in its own `start`/`test`.
 */
export const LANE_BOOTSTRAP_PASSWORD = "langflow123";
export const LANE_PASSWORD = "Langflow123!";
export const LANE_IDENTITY = {
  LANGFLOW_SUPERUSER: "langflow",
  LANGFLOW_SUPERUSER_PASSWORD: LANE_BOOTSTRAP_PASSWORD,
  LANGFLOW_EE_PASSWORD: LANE_PASSWORD,
};

/**
 * Every knob the start script or the specs read that a variant does not set on
 * purpose: removed from the caller's environment before each start and each run, so a
 * leftover from a manual session (LANGFLOW_EE_RBAC=1, a blocklist, a TTL) cannot reach
 * a variant that did not ask for it. The executor sets the container names, ports,
 * image and ref itself.
 */
export const SCRUBBED_ENV = [
  "LANGFLOW_EE_RBAC",
  "LANGFLOW_EE_BYPASS",
  "LANGFLOW_EE_PASSWORD",
  "LANGFLOW_EE_NETWORK",
  "LANGFLOW_EE_PG_PORT",
  "LANGFLOW_SUPERUSER",
  "LANGFLOW_SUPERUSER_PASSWORD",
  "LANGFLOW_SECRET_KEY",
  "LANGFLOW_CATALOG_COMPONENT_BLOCKLIST",
  "LANGFLOW_CATALOG_TEMPLATE_BLOCKLIST",
  "LANGFLOW_MODEL_PROVIDER_ALLOWLIST",
  "LANGFLOW_MODEL_BLOCKLIST",
  "LANGFLOW_ENTERPRISE_ALLOW_UNLICENSED_TIER_GATES",
  "LANGFLOW_ALLOW_CUSTOM_COMPONENTS",
  "LANGFLOW_WORKERS",
  "LANGFLOW_ADD_PROJECTS_TO_MCP_SERVERS",
  "LANGFLOW_CLI_LOGIN_CODE_TTL_SECONDS",
  "LANGFLOW_EE_BUILD_ONLY",
];

/**
 * In order. `start` is the environment the container is started with (the start
 * script's knobs); `test` is the environment the specs run with, beside
 * PW_ENTERPRISE=1 and PLAYWRIGHT_BASE_URL, which the executor sets for every variant.
 * A spec may be mapped to more than one variant when its tests assert on more than one
 * configuration; each of its tests then has to run (not skip) in at least one of them.
 */
export const ENTERPRISE_VARIANTS = [
  {
    // The superuser's forced rotation is pending exactly once per container, and
    // credential-lifecycle consumes it (lesson 13 of the OpenShift runbook): a fresh
    // container started with the lane password equal to the bootstrap one, which leaves
    // the rotation pending. The spec then rotates to the lane password itself.
    name: "first-login",
    start: { LANGFLOW_EE_PASSWORD: LANE_BOOTSTRAP_PASSWORD },
    test: {},
    specs: [`${ENT}/auth/credential-lifecycle.spec.ts`],
  },
  {
    // The plain container: password-first, no RBAC, no declared policy, no licence.
    name: "default",
    start: {},
    test: {},
    specs: [
      `${ENT}/auth/cli-login-code-expiry.spec.ts`,
      `${ENT}/auth/cli-login-pkce.spec.ts`,
      `${ENT}/auth/entitlement-fail-closed.spec.ts`,
      `${ENT}/auth/login-surface.spec.ts`,
      `${ENT}/auth/self-service-password-reset.spec.ts`,
    ],
  },
  {
    // The deployment-declared policy the governance specs gate on
    // (requireEnvironmentPolicy): each test needs one part of it, and one container
    // declaring all four satisfies every one. The values are the specs' own constants.
    name: "governance",
    start: {
      LANGFLOW_CATALOG_COMPONENT_BLOCKLIST: "CombineText",
      LANGFLOW_CATALOG_TEMPLATE_BLOCKLIST: "saas_pricing",
      LANGFLOW_MODEL_PROVIDER_ALLOWLIST: "openai",
      LANGFLOW_MODEL_BLOCKLIST: "gpt-4o-mini",
    },
    test: {},
    specs: [
      `${ENT}/governance/admin-catalog-inventory.spec.ts`,
      `${ENT}/governance/admin-ui-read-only-policy.spec.ts`,
      `${ENT}/governance/declared-policy-provenance.spec.ts`,
      `${ENT}/governance/environment-policy-authority.spec.ts`,
    ],
  },
  {
    // Authorization enforced, superuser bypass off, audit on, its own Postgres.
    name: "rbac",
    start: { LANGFLOW_EE_RBAC: "1" },
    test: {},
    specs: [
      `${ENT}/admin-console/audit-log-filters-and-export.spec.ts`,
      `${ENT}/admin-console/console-tab-contract.spec.ts`,
      `${ENT}/admin-console/model-availability-terms.spec.ts`,
      `${ENT}/admin-console/provider-approval-terms.spec.ts`,
      `${ENT}/admin-console/users-groups-account-lifecycle.spec.ts`,
      `${ENT}/authz/access-control-ui.spec.ts`,
      `${ENT}/authz/admin-signal-and-grant-paths.spec.ts`,
      `${ENT}/authz/deny-matrix-and-decision-api.spec.ts`,
      `${ENT}/authz/guard-ladder-and-superuser-bypass.spec.ts`,
      `${ENT}/authz/inherited-access-and-deploy.spec.ts`,
      `${ENT}/authz/operator-surfaces.spec.ts`,
      `${ENT}/authz/ownership-team-and-api-key.spec.ts`,
      `${ENT}/authz/policy-reconcile-and-repair.spec.ts`,
      `${ENT}/authz/rbac-instance-baseline.spec.ts`,
      `${ENT}/authz/share-discovery.spec.ts`,
      `${ENT}/authz/shared-edit-ownership-bound-fields.spec.ts`,
    ],
  },
  {
    // The RBAC variant with LANGFLOW_AUTHZ_SUPERUSER_BYPASS on, and nothing else
    // different: the guard ladder's third test needs it, its first two need rbac.
    name: "bypass",
    start: { LANGFLOW_EE_BYPASS: "1" },
    test: {},
    specs: [`${ENT}/authz/guard-ladder-and-superuser-bypass.spec.ts`],
  },
];

/** The variant names, in order. */
export const VARIANT_NAMES = ENTERPRISE_VARIANTS.map((v) => v.name);

/** Every mapped spec file, once. */
export function mappedSpecs(variants = ENTERPRISE_VARIANTS) {
  return [...new Set(variants.flatMap((v) => v.specs))].sort();
}

// ---------------------------------------------------------------------------
// Reading Playwright JSON reports (a --list listing and a run report share the shape)
// ---------------------------------------------------------------------------

/**
 * Every test in a report, flattened: its file (as the report names it), a stable key
 * (file, the describe chain and title, project), its tags and, for a run report, its
 * status (expected | unexpected | flaky | skipped) and whether it was marked fixme.
 */
export function reportTests(report) {
  const out = [];
  const walk = (suite, inheritedFile, chain) => {
    const file = suite.file || inheritedFile;
    // The file-level suite is titled with the file's path; it is not a describe block.
    const own = suite.title && suite.title !== file && suite.title !== suite.file ? [...chain, suite.title] : chain;
    for (const spec of suite.specs || []) {
      const specFile = spec.file || file;
      for (const t of spec.tests || []) {
        const project = t.projectName || "";
        out.push({
          file: specFile,
          key: `${specFile} › ${[...own, spec.title].join(" › ")}${project ? ` [${project}]` : ""}`,
          tags: spec.tags || [],
          status: t.status || "",
          fixme: (t.annotations || []).some((a) => a && a.type === "fixme"),
        });
      }
    }
    for (const child of suite.suites || []) walk(child, file, own);
  };
  for (const s of report?.suites || []) walk(s, s.file, []);
  return out;
}

// ---------------------------------------------------------------------------
// select: what the lane runs, and whether the map agrees with the listing
// ---------------------------------------------------------------------------

/**
 * The lane's plan from its --list listing. `stable` says the listing was filtered to
 * @stable: a mapped spec with no @stable test is then legitimately absent, so `stale`
 * is reported but does not break the lane. Without it, every mapped file must be
 * listed, or the map names a spec that no longer exists or no longer loads.
 * `only` restricts the runs to some variants (a manual rerun); the map is still checked
 * whole.
 */
export function selectRuns(report, { stable = false, only = [], variants = ENTERPRISE_VARIANTS, resolve } = {}) {
  const base = { version: 1, tag: ENTERPRISE_TAG, flag: ENTERPRISE_FLAG, stable, tests: 0, files: [], unmapped: [], stale: [], unknownVariants: [], runs: [] };
  const root = report?.config?.rootDir;
  if (!report || typeof root !== "string" || !root) {
    return { ...base, verified: false, reason: "the lane's listing could not be read, or carries no config.rootDir" };
  }
  const abs = resolve || ((f) => (f.startsWith("/") ? f : `${root.replace(/\/+$/, "")}/${f}`));
  const listed = reportTests(report);
  const perFile = new Map();
  for (const t of listed) perFile.set(abs(t.file), (perFile.get(abs(t.file)) || 0) + 1);
  const files = [...perFile.keys()].sort();

  const mapped = new Map(mappedSpecs(variants).map((s) => [abs(s), s]));
  const unmapped = files.filter((f) => !mapped.has(f));
  const stale = [...mapped.keys()].filter((f) => !perFile.has(f)).map((f) => mapped.get(f));
  const unknownVariants = only.filter((n) => !variants.some((v) => v.name === n));
  // A spec mapped to several variants has tests each of them alone skips (the guard
  // ladder: two need rbac, one needs bypass). Running only some of its variants would
  // leave those tests unevaluated and the lane broken by construction, so it is refused
  // up front with the variants to add.
  const split = only.length
    ? variants
        .filter((v) => only.includes(v.name))
        .flatMap((v) => v.specs.map((spec) => ({ spec, missing: variants.filter((o) => o.specs.includes(spec) && !only.includes(o.name)).map((o) => o.name) })))
        .filter((x) => x.missing.length)
    : [];

  const runs = [];
  for (const v of variants) {
    if (only.length && !only.includes(v.name)) continue;
    const mine = v.specs.filter((s) => perFile.has(abs(s)));
    if (!mine.length) continue;
    runs.push({
      name: v.name,
      start: { ...LANE_IDENTITY, ...v.start },
      test: { ...LANE_IDENTITY, ...v.test },
      files: mine,
      tests: mine.reduce((a, s) => a + perFile.get(abs(s)), 0),
    });
  }

  const reasons = [
    unmapped.length ? `${unmapped.length} listed spec file(s) map to no variant: ${unmapped.join(", ")}` : "",
    !stable && stale.length ? `${stale.length} mapped spec file(s) are not in the listing: ${stale.join(", ")}` : "",
    unknownVariants.length ? `no variant named ${unknownVariants.join(", ")} (there are: ${variants.map((v) => v.name).join(", ")})` : "",
    split.length ? `the chosen variants split a spec from its other variants: ${split.map((x) => `${x.spec} also needs ${x.missing.join(", ")}`).join("; ")}` : "",
  ].filter(Boolean);
  return {
    ...base,
    verified: reasons.length === 0,
    reason: reasons.join("; "),
    tests: listed.length,
    files,
    unmapped,
    stale,
    unknownVariants,
    runs,
  };
}

/** One tab-separated line per run: name, start env, test env ("-" when empty), files. */
export function runLines(plan) {
  const kv = (o) => Object.entries(o || {}).map(([k, v]) => `${k}=${v}`).join(" ") || "-";
  return (plan?.runs || []).map((r) => [r.name, kv(r.start), kv(r.test), r.files.join(" ")].join("\t"));
}

// ---------------------------------------------------------------------------
// summarize: one verdict over the per-variant run reports
// ---------------------------------------------------------------------------

/**
 * `reports` maps a variant name to its run report (null when the variant produced
 * none: its container did not start, or Playwright died before writing). `starts` maps
 * a variant name to whether its container came up.
 *
 * A test's outcome across the variants it ran in: failed if it failed anywhere, else
 * flaky if it was flaky anywhere, else passed if it passed anywhere; fixme if it was
 * skipped everywhere under a fixme; otherwise `unevaluated`, which breaks the lane.
 */
export function summarize(plan, reports, starts = {}) {
  const variants = [];
  const byKey = new Map();
  for (const run of plan?.runs || []) {
    const report = reports[run.name] ?? null;
    const started = starts[run.name] !== false;
    const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
    if (report) {
      for (const t of reportTests(report)) {
        const entry = byKey.get(t.key) || { key: t.key, file: t.file, results: [] };
        entry.results.push({ variant: run.name, status: t.status, fixme: t.fixme });
        byKey.set(t.key, entry);
        if (t.status === "expected") counts.passed++;
        else if (t.status === "unexpected") counts.failed++;
        else if (t.status === "flaky") counts.flaky++;
        else counts.skipped++;
      }
    }
    variants.push({ name: run.name, started, report: !!report, ...counts });
  }

  const tests = { passed: [], failed: [], flaky: [], fixme: [], unevaluated: [] };
  for (const e of [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const has = (s) => e.results.some((r) => r.status === s);
    const where = (s) => e.results.filter((r) => r.status === s).map((r) => r.variant);
    if (has("unexpected")) tests.failed.push({ key: e.key, variants: where("unexpected") });
    else if (has("flaky")) tests.flaky.push({ key: e.key, variants: where("flaky") });
    else if (has("expected")) tests.passed.push({ key: e.key, variants: where("expected") });
    else if (e.results.every((r) => r.fixme)) tests.fixme.push({ key: e.key, variants: e.results.map((r) => r.variant) });
    else tests.unevaluated.push({ key: e.key, variants: e.results.map((r) => r.variant) });
  }

  const broken = [
    plan?.verified === false ? `the plan is not verified: ${plan.reason}` : "",
    ...variants.filter((v) => !v.started).map((v) => `variant ${v.name}: the instance did not start`),
    ...variants.filter((v) => v.started && !v.report).map((v) => `variant ${v.name}: no run report`),
    tests.unevaluated.length ? `${tests.unevaluated.length} test(s) skipped in every variant they ran in (unevaluated)` : "",
    (plan?.runs || []).length === 0 && plan?.verified !== false && !plan?.stable ? "nothing ran" : "",
  ].filter(Boolean);

  // --stable with nothing promoted runs nothing, honestly: `empty`, never `green`, so a
  // caller reading only the status cannot take "nothing evaluated" for a pass.
  const empty = !broken.length && plan?.stable && (plan?.runs || []).length === 0;
  const status = broken.length ? "broken" : empty ? "empty" : tests.failed.length ? "red" : "green";
  return {
    version: 1,
    status,
    reasons: broken,
    counts: Object.fromEntries(Object.entries(tests).map(([k, v]) => [k, v.length])),
    variants,
    failed: tests.failed,
    flaky: tests.flaky,
    fixme: tests.fixme,
    unevaluated: tests.unevaluated,
  };
}

/** The summary as text, for the run's log and summary.txt. */
export function renderSummary(s, meta = {}) {
  const lines = [];
  lines.push(`Enterprise lane: ${String(s.status).toUpperCase()}`);
  if (meta.eeRef || meta.eeCommit) lines.push(`  EE ${meta.eeRef || ""} ${meta.eeCommit ? `(${meta.eeCommit})` : ""}`.trimEnd());
  if (meta.langflowVersion) lines.push(`  Langflow ${meta.langflowVersion}${meta.ossRevision ? `, OSS ${meta.ossRevision}` : ""}`);
  const c = s.counts || {};
  lines.push(`  ${c.passed || 0} passed, ${c.failed || 0} failed, ${c.flaky || 0} flaky, ${c.unevaluated || 0} unevaluated, ${c.fixme || 0} fixme`);
  for (const r of s.reasons || []) lines.push(`  BROKEN: ${r}`);
  lines.push("");
  lines.push("Variants:");
  for (const v of s.variants || []) {
    const state = !v.started ? "did not start" : !v.report ? "no report" : `${v.passed} passed, ${v.failed} failed, ${v.flaky} flaky, ${v.skipped} skipped`;
    lines.push(`  ${v.name.padEnd(12)} ${state}`);
  }
  const block = (title, list) => {
    if (!list || !list.length) return;
    lines.push("");
    lines.push(`${title}:`);
    for (const t of list) lines.push(`  ${t.key}  (${t.variants.join(", ")})`);
  };
  block("Failed", s.failed);
  block("Unevaluated (skipped in every variant they ran in)", s.unevaluated);
  block("Flaky", s.flaky);
  block("Fixme", s.fixme);
  return `${lines.join("\n")}\n`;
}
