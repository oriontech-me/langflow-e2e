// Unit tests for scripts/lib/enterprise-lane.mjs and its CLI, scripts/enterprise-lane.mjs.
// Run with: npm run test:scripts
//
// What these protect is a lane that reports green with nothing evaluated. The
// @enterprise specs skip on an instance that is not theirs, so the failures worth
// pinning are the ones that turn a mis-wired lane into a quiet one:
//
//   - an @enterprise spec on disk that no variant runs (it would never run anywhere);
//   - a mapped file that no longer exists or no longer loads (the map would claim
//     coverage the listing does not hold);
//   - a test skipped in every variant it ran in (the variant meant for it was wrong,
//     or never started), which must break the lane, not count as passed;
//   - a variant whose container did not start, or that wrote no report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENTERPRISE_VARIANTS,
  LANE_IDENTITY,
  SCRUBBED_ENV,
  VARIANT_NAMES,
  mappedSpecs,
  reportTests,
  selectRuns,
  runLines,
  summarize,
  renderSummary,
} from "./enterprise-lane.mjs";
import { makeTempDir } from "./tmp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const TESTS = join(REPO, "tests");
const CLI = join(REPO, "scripts", "enterprise-lane.mjs");
const ROOT = "/repo/tests";

// A listing or run report with one test per [file, title, status, extra] entry.
const report = (entries, root = ROOT) => ({
  config: { rootDir: root },
  suites: [...new Set(entries.map((e) => e[0]))].map((file) => ({
    title: file,
    file,
    specs: [],
    suites: [
      {
        title: "Enterprise area",
        file,
        specs: entries
          .filter((e) => e[0] === file)
          .map(([f, title, status = "", extra = {}]) => ({
            title,
            file: f,
            tags: ["enterprise"],
            tests: [{ projectName: "chromium", status, annotations: extra.fixme ? [{ type: "fixme" }] : [], results: [] }],
          })),
        suites: [],
      },
    ],
  })),
});

const fullListing = () => report(mappedSpecs().map((f) => [f, `a test of ${f}`]));

// ---------------------------------------------------------------------------
// The map against the repository
// ---------------------------------------------------------------------------

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));

test("every spec on disk that declares @enterprise is mapped to a variant", () => {
  const onDisk = walk(join(TESTS, "tests-automations"))
    .filter((f) => f.endsWith(".spec.ts") && /["'`]@enterprise["'`]/.test(readFileSync(f, "utf8")))
    .map((f) => relative(TESTS, f))
    .sort();
  assert.ok(onDisk.length >= 20, `expected the enterprise specs on disk, found ${onDisk.length}`);
  assert.deepEqual(onDisk.filter((f) => !mappedSpecs().includes(f)), [], "an @enterprise spec no variant runs would never run anywhere");
});

test("every mapped spec file exists", () => {
  assert.deepEqual(mappedSpecs().filter((f) => !existsSync(join(TESTS, f))), []);
});

test("variant names are unique, and their environments are single words the executor can pass", () => {
  assert.equal(new Set(VARIANT_NAMES).size, VARIANT_NAMES.length);
  for (const v of ENTERPRISE_VARIANTS) {
    for (const [k, val] of [...Object.entries(v.start), ...Object.entries(v.test)]) {
      assert.match(k, /^[A-Z][A-Z0-9_]*$/, `${v.name}: ${k}`);
      assert.doesNotMatch(String(val), /\s/, `${v.name}: ${k} has whitespace, which the runs line would split`);
      assert.notEqual(String(val), "", `${v.name}: ${k} is empty`);
    }
    assert.ok(v.specs.length > 0, `${v.name} runs nothing`);
  }
});

test("the guard ladder runs under both rbac and bypass, its two halves", () => {
  const ladder = "tests-automations/regression/enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts";
  const owners = ENTERPRISE_VARIANTS.filter((v) => v.specs.includes(ladder)).map((v) => v.name);
  assert.deepEqual(owners, ["rbac", "bypass"]);
});

test("the governance variant declares every value the governance specs gate on", () => {
  const gov = ENTERPRISE_VARIANTS.find((v) => v.name === "governance");
  const src = gov.specs.map((f) => readFileSync(join(TESTS, f), "utf8")).join("\n");
  const constants = [...src.matchAll(/^const (?:BLOCKED|DECLARED|APPROVED)_[A-Z_]+ = "([^"]+)";/gm)].map((m) => m[1]);
  // The template's display name is a constant too, and not a policy value.
  const values = new Set(Object.values(gov.start).flatMap((v) => v.split(",")));
  for (const c of constants.filter((c) => c !== "SaaS Pricing")) assert.ok(values.has(c), `the governance variant does not declare '${c}'`);
});

test("every knob the start script reads is either scrubbed from the caller or set by the executor", () => {
  const read = [...new Set([...readFileSync(join(REPO, "scripts", "start-langflow-enterprise.sh"), "utf8").matchAll(/\$\{(LANGFLOW_[A-Z_]+):-/g)].map((m) => m[1]))];
  const setByExecutor = readFileSync(join(REPO, "scripts", "run-enterprise-lane.sh"), "utf8");
  const leaks = read.filter((k) => !SCRUBBED_ENV.includes(k) && !new RegExp(`\\b${k}="`).test(setByExecutor));
  assert.deepEqual(leaks, [], "a knob neither scrubbed nor set would reach every variant from the caller's environment");
});

test("every variable a variant or the pinned identity sets is scrubbed first, so the variant's value is the only one", () => {
  const keys = new Set([...Object.keys(LANE_IDENTITY), ...ENTERPRISE_VARIANTS.flatMap((v) => [...Object.keys(v.start), ...Object.keys(v.test)])]);
  assert.deepEqual([...keys].filter((k) => !SCRUBBED_ENV.includes(k)), []);
});

test("credential-lifecycle runs alone, in a container whose rotation is still pending", () => {
  const first = ENTERPRISE_VARIANTS[0];
  assert.equal(first.name, "first-login");
  assert.deepEqual(first.specs, ["tests-automations/regression/enterprise/auth/credential-lifecycle.spec.ts"]);
  assert.equal(first.start.LANGFLOW_EE_PASSWORD, "langflow123");
  assert.equal(ENTERPRISE_VARIANTS.filter((v) => v.specs.includes(first.specs[0])).length, 1);
});

// ---------------------------------------------------------------------------
// selectRuns
// ---------------------------------------------------------------------------

test("a full listing is verified and runs every variant, in order", () => {
  const plan = selectRuns(fullListing());
  assert.equal(plan.verified, true, plan.reason);
  assert.deepEqual(plan.runs.map((r) => r.name), VARIANT_NAMES);
  assert.equal(plan.tests, mappedSpecs().length);
  assert.equal(plan.runs.find((r) => r.name === "bypass").tests, 1);
});

test("a listed spec mapped to no variant leaves the plan unverified, and names it", () => {
  const listing = report([...mappedSpecs().map((f) => [f, "t"]), ["tests-automations/regression/enterprise/auth/new-thing.spec.ts", "t"]]);
  const plan = selectRuns(listing);
  assert.equal(plan.verified, false);
  assert.deepEqual(plan.unmapped, [`${ROOT}/tests-automations/regression/enterprise/auth/new-thing.spec.ts`]);
  assert.match(plan.reason, /map to no variant/);
});

test("a mapped spec missing from a full listing is stale and breaks the plan; under --stable it is only reported", () => {
  const [gone, ...rest] = mappedSpecs();
  const listing = report(rest.map((f) => [f, "t"]));
  const full = selectRuns(listing);
  assert.equal(full.verified, false);
  assert.deepEqual(full.stale, [gone]);
  const stable = selectRuns(listing, { stable: true });
  assert.equal(stable.verified, true, stable.reason);
  assert.deepEqual(stable.stale, [gone]);
});

test("--stable with nothing promoted is verified and runs nothing", () => {
  const plan = selectRuns(report([]), { stable: true });
  assert.equal(plan.verified, true);
  assert.deepEqual(plan.runs, []);
});

test("--only restricts the runs and still checks the map whole", () => {
  const plan = selectRuns(fullListing(), { only: ["governance", "default"] });
  assert.equal(plan.verified, true, plan.reason);
  assert.deepEqual(plan.runs.map((r) => r.name), ["default", "governance"]);
  const typo = selectRuns(fullListing(), { only: ["rbca"] });
  assert.equal(typo.verified, false);
  assert.match(typo.reason, /no variant named rbca/);
});

test("--only that splits a spec from its other variants is refused: alone, each half would skip the other's tests", () => {
  for (const [only, needs] of [[["rbac"], "bypass"], [["bypass"], "rbac"]]) {
    const plan = selectRuns(fullListing(), { only });
    assert.equal(plan.verified, false, only.join());
    assert.match(plan.reason, new RegExp(`guard-ladder-and-superuser-bypass\\.spec\\.ts also needs ${needs}`));
  }
  assert.equal(selectRuns(fullListing(), { only: ["rbac", "bypass"] }).verified, true);
});

test("an unreadable listing, or one without a rootDir, is unverified", () => {
  assert.equal(selectRuns(null).verified, false);
  assert.equal(selectRuns({ suites: [] }).verified, false);
});

test("runs lines carry the pinned identity, the variant's own values winning, and '-' for an empty env", () => {
  const lines = runLines(selectRuns(fullListing()));
  const field = (name, i) => lines.find((l) => l.startsWith(`${name}\t`)).split("\t")[i].split(" ");
  // first-login: started with the lane password equal to the bootstrap one (rotation
  // pending), tested with the lane password the spec rotates to.
  assert.ok(field("first-login", 1).includes("LANGFLOW_EE_PASSWORD=langflow123"));
  assert.ok(!field("first-login", 1).includes("LANGFLOW_EE_PASSWORD=Langflow123!"));
  assert.ok(field("first-login", 2).includes("LANGFLOW_EE_PASSWORD=Langflow123!"));
  for (const name of ["default", "rbac"]) {
    assert.ok(field(name, 1).includes("LANGFLOW_EE_PASSWORD=Langflow123!"), name);
    assert.ok(field(name, 1).includes("LANGFLOW_SUPERUSER_PASSWORD=langflow123"), name);
    assert.ok(field(name, 2).includes("LANGFLOW_SUPERUSER=langflow"), name);
  }
  assert.equal(field("governance", 1).filter((kv) => /BLOCKLIST|ALLOWLIST/.test(kv)).length, 4);
  assert.equal(runLines({ runs: [{ name: "x", start: {}, test: {}, files: ["a"] }] })[0], "x\t-\t-\ta");
});

// ---------------------------------------------------------------------------
// summarize
// ---------------------------------------------------------------------------

const RBAC_FILE = "tests-automations/regression/enterprise/authz/rbac-instance-baseline.spec.ts";
const LADDER = "tests-automations/regression/enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts";
const plan2 = { verified: true, stable: false, runs: [{ name: "rbac" }, { name: "bypass" }] };

test("all passed is green", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "a", "expected"]]), bypass: report([[LADDER, "c", "expected"]]) });
  assert.equal(s.status, "green");
  assert.equal(s.counts.passed, 2);
});

test("a failed test is red, and names the variant it failed in", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "a", "unexpected"]]), bypass: report([[LADDER, "c", "expected"]]) });
  assert.equal(s.status, "red");
  assert.deepEqual(s.failed, [{ key: `${RBAC_FILE} › Enterprise area › a [chromium]`, variants: ["rbac"] }]);
});

test("a test that skips in one variant and passes in the other is passed, not unevaluated", () => {
  const s = summarize(plan2, {
    rbac: report([[LADDER, "bypass half", "skipped"]]),
    bypass: report([[LADDER, "bypass half", "expected"]]),
  });
  assert.equal(s.status, "green");
  assert.equal(s.counts.passed, 1);
});

test("a test skipped in every variant it ran in is unevaluated and breaks the lane", () => {
  const s = summarize(plan2, {
    rbac: report([[LADDER, "bypass half", "skipped"]]),
    bypass: report([[LADDER, "bypass half", "skipped"]]),
  });
  assert.equal(s.status, "broken");
  assert.deepEqual(s.unevaluated[0].variants, ["rbac", "bypass"]);
  assert.match(s.reasons.join(" "), /unevaluated/);
});

test("a fixme skipped everywhere is reported apart and does not break the lane", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "known", "skipped", { fixme: true }]]), bypass: report([[LADDER, "c", "expected"]]) });
  assert.equal(s.status, "green");
  assert.equal(s.counts.fixme, 1);
});

test("a broken lane outranks a failure: a run that cannot be trusted is never called red", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "a", "unexpected"]]), bypass: null }, { rbac: true, bypass: false });
  assert.equal(s.status, "broken");
  assert.match(s.reasons.join(" "), /bypass: the instance did not start/);
});

test("a variant that started and wrote no report breaks the lane", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "a", "expected"]]), bypass: null }, { rbac: true, bypass: true });
  assert.equal(s.status, "broken");
  assert.match(s.reasons.join(" "), /bypass: no run report/);
});

test("an unverified plan is broken whatever ran", () => {
  const s = summarize({ ...plan2, verified: false, reason: "x" }, { rbac: report([[RBAC_FILE, "a", "expected"]]), bypass: report([[LADDER, "c", "expected"]]) });
  assert.equal(s.status, "broken");
});

test("a full run that ran nothing is broken; a --stable run with nothing promoted is empty", () => {
  assert.equal(summarize({ verified: true, stable: false, runs: [] }, {}).status, "broken");
  assert.equal(summarize({ verified: true, stable: true, runs: [] }, {}).status, "empty", "nothing evaluated is never green");
});

test("the rendered summary names the status, each variant and each failed test", () => {
  const s = summarize(plan2, { rbac: report([[RBAC_FILE, "a", "unexpected"]]), bypass: report([[LADDER, "c", "expected"]]) });
  const text = renderSummary(s, { eeRef: "origin/release-1.14.0", eeCommit: "abc", langflowVersion: "1.14.0" });
  assert.match(text, /^Enterprise lane: RED/);
  assert.match(text, /origin\/release-1\.14\.0 \(abc\)/);
  assert.match(text, /rbac\s+0 passed, 1 failed/);
  assert.match(text, /Failed:\n {2}.*rbac-instance-baseline.*\(rbac\)/);
});

test("reportTests keys a test by file, describe chain, title and project", () => {
  const [t] = reportTests(report([[RBAC_FILE, "a", "expected"]]));
  assert.equal(t.key, `${RBAC_FILE} › Enterprise area › a [chromium]`);
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("CLI filter: @enterprise, or @stable AND @enterprise", () => {
  assert.equal(cli("filter").stdout.trim(), "@enterprise");
  const stable = cli("filter", "--stable").stdout.trim();
  for (const t of ["@stable", "@enterprise"]) assert.ok(new RegExp(stable).test(`x ${t === "@stable" ? "@enterprise @stable" : "@stable @enterprise"}`));
  assert.ok(!new RegExp(stable).test("x @enterprise"));
});

test("CLI select, runs and summarize read files and agree with the library", () => {
  const dir = makeTempDir("ee-lane-cli-");
  writeFileSync(join(dir, "list.json"), JSON.stringify(fullListing()));
  const sel = cli("select", join(dir, "list.json"), "--only=rbac,bypass");
  assert.equal(JSON.parse(sel.stdout).verified, true);
  assert.equal(sel.status, 0, sel.stderr);
  writeFileSync(join(dir, "plan.json"), sel.stdout);
  const runs = cli("runs", join(dir, "plan.json")).stdout.trim().split("\n");
  assert.deepEqual(runs.map((l) => l.split("\t")[0]), ["rbac", "bypass"]);

  const out = join(dir, "out");
  mkdirSync(out);
  writeFileSync(join(out, "rbac.json"), JSON.stringify(report([[RBAC_FILE, "a", "expected"]])));
  writeFileSync(join(out, "rbac.started"), "1\n");
  writeFileSync(join(out, "bypass.started"), "0\n");
  const sum = cli("summarize", join(dir, "plan.json"), out);
  assert.equal(sum.status, 0, sum.stderr);
  const s = JSON.parse(sum.stdout);
  assert.equal(s.status, "broken");
  assert.match(s.reasons.join(" "), /bypass: the instance did not start/);
});

test("CLI scrub prints the scrubbed variables", () => {
  assert.deepEqual(cli("scrub").stdout.trim().split(" "), SCRUBBED_ENV);
});

test("CLI refuses an unknown mode with exit 2", () => {
  assert.equal(cli("frobnicate").status, 2);
});
