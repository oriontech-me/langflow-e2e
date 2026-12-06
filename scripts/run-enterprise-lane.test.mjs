// Unit tests for scripts/run-enterprise-lane.sh (#2648) and the build-only mode it adds
// to scripts/start-langflow-enterprise.sh.
// Run with: npm run test:scripts
//
// docker, curl, npx (Playwright) and the start script are stubbed through a PATH shim
// and ENTERPRISE_START_SCRIPT, so nothing is built, started or run; the variant map and
// the decisions are the real ones (scripts/enterprise-lane.mjs), and so is git, over a
// throwaway clone. What these protect:
//
//   - the image is built ONCE, at the resolved commit, before any variant starts, and a
//     failed build or an unresolvable ref stops the lane before it starts anything;
//   - each variant starts with its own knobs and container names, on one port, and
//     runs exactly its spec files under PW_ENTERPRISE=1, with LANGFLOW_EE_PASSWORD
//     unset whatever the caller's environment holds;
//   - a variant that does not start does not stop the others, and breaks the lane;
//   - a test skipped in every variant breaks the lane; a failed test makes it red;
//   - the map is checked before the build: an unmapped spec builds nothing;
//   - the lane's containers are removed, and with ENTERPRISE_PRUNE=1 the image and the
//     build cache too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";
import { mappedSpecs, VARIANT_NAMES } from "./lib/enterprise-lane.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const EXECUTOR = join(REPO, "scripts", "run-enterprise-lane.sh");
const STARTER = join(REPO, "scripts", "start-langflow-enterprise.sh");
const LADDER = "tests-automations/regression/enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts";
const BASELINE = "tests-automations/regression/enterprise/authz/rbac-instance-baseline.spec.ts";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).trim();

function listing(files) {
  return {
    config: { rootDir: "/fake/tests" },
    suites: files.map((file) => ({
      title: file,
      file,
      specs: [{ title: "t", file, tags: ["enterprise"], tests: [{ projectName: "chromium", status: "", annotations: [], results: [] }] }],
      suites: [],
    })),
  };
}

function setup({ listFiles = mappedSpecs() } = {}) {
  const dir = makeTempDir("ee-lane-exec-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const calls = join(dir, "calls.log");
  const containers = join(dir, "containers");
  writeFileSync(containers, "");
  writeFileSync(join(dir, "listing.json"), JSON.stringify(listing(listFiles)));

  // A source repository with a release branch, and the clone the executor builds from.
  const origin = join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  writeFileSync(join(origin, "Dockerfile"), "FROM scratch\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "one");
  git(origin, "checkout", "-q", "-b", "release-9.9.0");
  writeFileSync(join(origin, "RELEASE"), "9.9.0\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "release");
  git(origin, "checkout", "-q", "main");
  const ee = join(dir, "ee");
  execFileSync("git", ["clone", "-q", "--single-branch", "-b", "main", origin, ee]);

  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    "docker",
    `echo "docker $*" >> "${calls}"
case "$1" in
  ps) cat "${containers}" ;;
  rm) shift; [ "$1" = "-f" ] && shift; grep -vxF "$1" "${containers}" > "${containers}.t" || true; mv "${containers}.t" "${containers}" ;;
  exec) echo "oss-rev-123" ;;
esac
exit 0`,
  );
  stub("curl", `echo '{"version":"9.9.0.test"}'`);
  // Playwright: the listing for --list; otherwise one test per spec file passed, its
  // status chosen by FAKE_FAIL_FILE / FAKE_SKIP_FILE, written where the JSON reporter
  // is told to write.
  stub(
    "npx",
    `if printf '%s\\n' "$@" | grep -qx -- --list; then cat "${join(dir, "listing.json")}"; exit 0; fi
files=$(printf '%s\\n' "$@" | grep '\\.spec\\.ts$' | tr '\\n' ' ')
echo "pw PW_ENTERPRISE=$PW_ENTERPRISE base=$PLAYWRIGHT_BASE_URL retries=$PLAYWRIGHT_RETRIES eepw=\${LANGFLOW_EE_PASSWORD-unset} files=$files" >> "${calls}"
FILES="$files" node -e '
  const files = process.env.FILES.trim().split(/\\s+/).filter(Boolean);
  const st = (f) => (process.env.FAKE_FAIL_FILE && f.includes(process.env.FAKE_FAIL_FILE)) ? "unexpected"
    : (process.env.FAKE_SKIP_FILE && f.includes(process.env.FAKE_SKIP_FILE)) ? "skipped" : "expected";
  const r = { config: { rootDir: "/fake/tests" }, suites: files.map((file) => ({ title: file, file, suites: [],
    specs: [{ title: "t", file, tags: ["enterprise"], tests: [{ projectName: "chromium", status: st(file), annotations: [], results: [] }] }] })) };
  require("fs").writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(r));
  process.exit(files.some((f) => st(f) === "unexpected") ? 1 : 0);
'`,
  );
  const start = join(dir, "start.sh");
  writeFileSync(
    start,
    `#!/usr/bin/env bash
echo "start build_only=\${LANGFLOW_EE_BUILD_ONLY:-0} ref=$LANGFLOW_EE_REF image=$LANGFLOW_EE_IMAGE port=\${LANGFLOW_EE_PORT:-} container=\${LANGFLOW_EE_CONTAINER:-} pg=\${LANGFLOW_EE_PG_CONTAINER:-} rbac=\${LANGFLOW_EE_RBAC:-0} bypass=\${LANGFLOW_EE_BYPASS:-0} eepw=\${LANGFLOW_EE_PASSWORD:-} blocklist=\${LANGFLOW_CATALOG_COMPONENT_BLOCKLIST:-}" >> "${calls}"
if [ "\${LANGFLOW_EE_BUILD_ONLY:-0}" = "1" ]; then [ "\${FAKE_BUILD_FAIL:-0}" = "1" ] && exit 1; exit 0; fi
[ -n "\${FAKE_START_FAIL:-}" ] && [ "$LANGFLOW_EE_CONTAINER" = "langflow-ee-lane-$FAKE_START_FAIL" ] && exit 1
echo "$LANGFLOW_EE_CONTAINER" >> "${containers}"
exit 0`,
  );
  chmodSync(start, 0o755);
  return { dir, bin, calls, containers, ee, start, out: join(dir, "out") };
}

function run(ctx, env = {}) {
  const res = spawnSync("bash", [EXECUTOR], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${ctx.bin}:${process.env.PATH}`,
      LANGFLOW_EE_REPO: ctx.ee,
      LANGFLOW_EE_REF: "HEAD",
      ENTERPRISE_START_SCRIPT: ctx.start,
      ENTERPRISE_OUT: ctx.out,
      LANGFLOW_EE_PASSWORD: "from-the-caller",
      PLAYWRIGHT_JSON_OUTPUT_NAME: "",
      ...env,
    },
  });
  const calls = existsSync(ctx.calls) ? readFileSync(ctx.calls, "utf8").trim().split("\n") : [];
  const summary = existsSync(join(ctx.out, "summary.json")) ? JSON.parse(readFileSync(join(ctx.out, "summary.json"), "utf8")) : null;
  return { ...res, calls, summary, starts: calls.filter((l) => l.startsWith("start ")), pw: calls.filter((l) => l.startsWith("pw ")) };
}

test("a green run builds once at the resolved commit, then starts and runs every variant in order", () => {
  const ctx = setup();
  const r = run(ctx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const head = git(ctx.ee, "rev-parse", "HEAD");
  assert.match(r.starts[0], new RegExp(`^start build_only=1 ref=${head} image=langflow-enterprise:lane`));
  assert.equal(r.starts.filter((l) => l.includes("build_only=1")).length, 1, "the image is built once");
  const variantStarts = r.starts.slice(1);
  assert.deepEqual(variantStarts.map((l) => l.match(/container=langflow-ee-lane-(\S+)/)[1]), VARIANT_NAMES);
  for (const l of variantStarts) {
    assert.match(l, new RegExp(`build_only=0 ref=${head} `));
    assert.match(l, / port=7890 /);
  }
  assert.match(variantStarts[0], /eepw=langflow123/);
  assert.match(variantStarts.find((l) => l.includes("lane-rbac")), /rbac=1 bypass=0 .* pg=pg-ee-lane-rbac|pg=pg-ee-lane-rbac .*rbac=1 bypass=0/);
  assert.match(variantStarts.find((l) => l.includes("lane-bypass")), /bypass=1/);
  assert.match(variantStarts.find((l) => l.includes("lane-governance")), /blocklist=CombineText/);
  assert.equal(r.pw.length, VARIANT_NAMES.length);
  for (const l of r.pw) assert.match(l, /^pw PW_ENTERPRISE=1 base=http:\/\/localhost:7890\/ retries=1 eepw=unset /);
  assert.match(r.pw.at(-1), new RegExp(`files=${LADDER} $`), "bypass runs exactly its spec");
  assert.equal(r.summary.status, "green");
  const meta = JSON.parse(readFileSync(join(ctx.out, "run-metadata.json"), "utf8"));
  assert.equal(meta.eeCommit, head);
  assert.equal(meta.langflowVersion, "9.9.0.test");
  assert.equal(meta.ossRevision, "oss-rev-123");
  assert.equal(readFileSync(ctx.containers, "utf8").trim(), "", "every lane container is removed");
  assert.ok(!r.calls.some((l) => l.startsWith("docker builder prune")), "the build cache stays without ENTERPRISE_PRUNE");
});

test("a failed test is red (exit 1) and the summary names it", () => {
  const r = run(setup(), { FAKE_FAIL_FILE: "rbac-instance-baseline" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.summary.status, "red");
  assert.match(r.summary.failed[0].key, /rbac-instance-baseline/);
  assert.match(r.stdout, /Enterprise lane: RED/);
});

test("a test skipped in both variants it runs in breaks the lane (exit 3)", () => {
  const r = run(setup(), { FAKE_SKIP_FILE: "guard-ladder" });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(r.summary.status, "broken");
  assert.deepEqual(r.summary.unevaluated[0].variants, ["rbac", "bypass"]);
});

test("a variant that does not start breaks the lane, and the variants after it still run", () => {
  const r = run(setup(), { FAKE_START_FAIL: "governance" });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.summary.reasons.join(" "), /governance: the instance did not start/);
  assert.ok(r.starts.some((l) => l.includes("lane-bypass")), "bypass still started");
  assert.ok(!r.pw.some((l) => l.includes("governance/")), "nothing ran against the variant that did not start");
});

test("a failed build stops the lane before any variant starts", () => {
  const r = run(setup(), { FAKE_BUILD_FAIL: "1" });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(r.starts.length, 1);
  assert.equal(r.pw.length, 0);
  assert.match(r.summary.reasons[0], /did not build/);
});

test("a ref that does not resolve builds nothing", () => {
  const r = run(setup(), { LANGFLOW_EE_REF: "no-such-ref" });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(r.starts.length, 0);
  assert.match(r.summary.reasons[0], /does not resolve/);
});

test("a listed spec no variant runs breaks the lane before the build", () => {
  const r = run(setup({ listFiles: [...mappedSpecs(), "tests-automations/regression/enterprise/auth/brand-new.spec.ts"] }));
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(r.starts.length, 0);
  assert.match(r.summary.reasons[0], /brand-new\.spec\.ts/);
});

test("ENTERPRISE_VARIANTS runs only those variants", () => {
  const r = run(setup(), { ENTERPRISE_VARIANTS: "rbac,bypass" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.starts.slice(1).map((l) => l.match(/container=langflow-ee-lane-(\S+)/)[1]), ["rbac", "bypass"]);
  assert.ok(r.pw[0].includes(BASELINE));
});

test("ENTERPRISE_FETCH_BRANCH fetches the branch and builds its tip", () => {
  const ctx = setup();
  const tip = git(join(ctx.dir, "origin"), "rev-parse", "release-9.9.0");
  const r = run(ctx, { LANGFLOW_EE_REF: "", ENTERPRISE_FETCH_BRANCH: "release-9.9.0" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.starts[0], new RegExp(`ref=${tip} `));
  assert.equal(JSON.parse(readFileSync(join(ctx.out, "run-metadata.json"), "utf8")).eeRef, "origin/release-9.9.0");
});

test("ENTERPRISE_PRUNE=1 removes the image and the build cache on exit", () => {
  const r = run(setup(), { ENTERPRISE_PRUNE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.calls.includes("docker rmi langflow-enterprise:lane"));
  assert.ok(r.calls.includes("docker builder prune -af"));
});

test("usage errors exit 2 before anything runs", () => {
  const ctx = setup();
  for (const env of [{ LANGFLOW_EE_REPO: "" }, { LANGFLOW_EE_REPO: ctx.dir }, { LANGFLOW_EE_REF: "" }, { ENTERPRISE_PORT: "80" }, { ENTERPRISE_STABLE: "yes" }, { ENTERPRISE_FETCH_BRANCH: "a b" }]) {
    const r = run(ctx, env);
    assert.equal(r.status, 2, `${JSON.stringify(env)}: ${r.stderr}`);
    assert.equal(r.starts.length, 0);
  }
});

// ---------------------------------------------------------------------------
// start-langflow-enterprise.sh: LANGFLOW_EE_BUILD_ONLY
// ---------------------------------------------------------------------------

test("the starter's build-only mode builds the ref and starts nothing", () => {
  const ctx = setup();
  const log = join(ctx.dir, "starter.log");
  writeFileSync(
    join(ctx.bin, "docker"),
    `#!/usr/bin/env bash
echo "docker $*" >> "${log}"
case "$1" in
  image) exit 1 ;;   # no image yet: the starter must build
  build) cat > /dev/null; exit 0 ;;
esac
exit 0
`,
  );
  const head = git(ctx.ee, "rev-parse", "HEAD");
  const res = spawnSync("bash", [STARTER], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${ctx.bin}:${process.env.PATH}`, LANGFLOW_EE_REPO: ctx.ee, LANGFLOW_EE_REF: head, LANGFLOW_EE_IMAGE: "img:test", LANGFLOW_EE_BUILD_ONLY: "1" },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const calls = readFileSync(log, "utf8");
  assert.match(calls, new RegExp(`docker build -t img:test --label io.langflow-e2e.ee-revision=${head} -`));
  assert.doesNotMatch(calls, /docker (run|rm)/);
  assert.match(res.stdout, /nothing started/);
});
