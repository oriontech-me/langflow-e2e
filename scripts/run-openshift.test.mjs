// Unit tests for ops/vm/run-openshift.sh, the OpenShift shadow lane (#2642). Run with:
// npm run test:scripts
//
// The environment's hook, flock and systemctl are fakes; run-e2e.sh and the comparison
// are fakes committed into a throwaway clone, so the worktree the routine creates holds
// them. What these pin is what one quiet evening would not show: the cluster comes up
// only once the turn is taken and always goes down after it, a run that never took its
// turn touches nothing, the hook's verbs are cut off at their budgets, the run inherits
// no publishing credential, and the morning's safety stop works whoever left the cluster on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "ops", "vm", "run-openshift.sh");
const q = JSON.stringify;
const stub = (path, body) => writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
const kv = (text) =>
  Object.fromEntries(text.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const today = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * daily:        false = no daily today; else the metadata of today's daily (a second,
 *               later run with no version is always added, and must be passed over)
 * heavyBusy:    the heavy-lane lock never comes
 * hook:         false = none configured; "relative" = a relative path; "lane" = named in
 *               the lane file instead of the environment
 * upExit/downExit: what the hook's cluster-up / cluster-down exit with
 * upSleep:      seconds cluster-up takes
 * runExit:      what the fake run-e2e.sh exits with
 * compareExit:  what the fake comparison exits with; divergences, how many it reports
 * routineActive: what systemctl says of e2e-routine-openshift.service (safety stop)
 * env:          extra environment for the routine
 */
function lane({ daily = {}, heavyBusy = false, hook = "env", upExit = 0, downExit = 0, upSleep = 0, upOrphan = false, runSleep = 0, durations = true, usedDurations = false, secretsFile = true, runExit = 0, compareExit = 0, divergences = 2, routineActive = "inactive", env = {} } = {}) {
  const dir = makeTempDir("run-openshift-");
  const calls = join(dir, "calls.log");
  const runEnv = join(dir, "run-env.log");

  // The clone: routine.sh, and the two fakes run from the worktree, committed.
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "ops", "vm", "lib"), { recursive: true });
  copyFileSync(join(ROOT, "ops", "vm", "lib", "routine.sh"), join(repo, "ops", "vm", "lib", "routine.sh"));
  mkdirSync(join(repo, "scripts"));
  stub(
    join(repo, "scripts", "run-e2e.sh"),
    `echo "run-e2e" >> ${q(calls)}
{ echo "PWD=$PWD"; echo "HEAD=$(git rev-parse HEAD)"; echo "DURATIONS=$(cat "$LEDGER_DIR/spec-durations.json" 2>/dev/null)"; env | grep -E '^(NOT_EXPORTED|USE_LEDGER_DURATIONS|TARGET_|LANGFLOW_|BACKEND_|BASE_PORT|SHARDS|ECHO_PORT|OLLAMA_PORT|WORKFLOW_ID|LEDGER_DIR|RUNS_ROOT|CREATE_ISSUE|AUTO_REMOVE|HISTORY_TO_SOURCE|NOTIFY_|POST_QA_PLATFORM|CHECK_MIRROR|E2E_LANES|DECLARED_|GH_|GITHUB_|SLACK_|SOURCE_PUSH|SUPABASE|OPENAI_)' | sort; } > ${q(runEnv)}
${runSleep ? `trap 'sleep 1; echo "run-e2e cleanup" >> ${q(calls)}; exit 143' TERM
echo $$ > ${q(join(dir, "run.pid"))}
sleep ${runSleep} & wait $!` : ""}
exit ${runExit}`,
  );
  writeFileSync(
    join(repo, "scripts", "compare-lane-verdicts.mjs"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${q(calls)}, "compare " + process.argv.slice(2).join(" ") + "\\n");
if (process.argv.includes("--json")) console.log(JSON.stringify({ comparable: true, divergences: Array(${divergences}).fill({}) }));
else console.log(${compareExit ? q("the two rows could not be compared: no row for daily-stable-vm-openshift") : q("2 divergences")});
process.exit(${compareExit});
`,
  );
  writeFileSync(join(repo, "scripts", "routine-report.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync(${q(calls)}, "report\\n");\n`);
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "fixture");
  const sha = git(repo, "rev-parse", "HEAD");

  // Today's daily, then a later re-run that recorded no version.
  const runs = join(dir, "runs");
  if (daily) {
    const meta = { langflow_version: "1.14.0.dev47", suite_sha: sha, model_used_provider: "openai", model_used_id: "gpt-5-mini", ...daily };
    mkdirSync(join(runs, `${today()}T080014Z`), { recursive: true });
    writeFileSync(join(runs, `${today()}T080014Z`, "run-metadata.json"), JSON.stringify(meta));
    if (usedDurations) writeFileSync(join(runs, `${today()}T080014Z`, "spec-durations.used.json"), '{"a.spec.ts":7}');
    mkdirSync(join(runs, `${today()}T093000Z`), { recursive: true });
    writeFileSync(join(runs, `${today()}T093000Z`, "run-metadata.json"), JSON.stringify({ langflow_version: "" }));
  }

  // The machine's hook.
  const hookPath = join(dir, "machine", "openshift-hook");
  mkdirSync(dirname(hookPath));
  stub(
    hookPath,
    `echo "hook $1" >> ${q(calls)}
case "$1" in
  cluster-up) echo $$ > ${q(join(dir, "hook.pid"))}
    ${upOrphan ? `sleep 300 & echo $! > ${q(join(dir, "child.pid"))}` : ""}
    ${upSleep ? `exec sleep ${upSleep}` : `exit ${upExit}`} ;;
  cluster-down) echo "hook-term-disposition [$(perl -e 'print $SIG{TERM} // "DEFAULT"')]" >> ${q(calls)}; exit ${downExit} ;;
  *) exit 64 ;;
esac`,
  );

  const home = join(dir, "home");
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  stub(
    join(bin, "systemctl"),
    `echo "systemctl $*" >> ${q(calls)}
case "$*" in
  *"show -p ActiveState --value e2e-routine-openshift.service"*) echo ${routineActive} ;;
  "show "*) echo inactive ;;
esac
exit 0`,
  );
  stub(join(bin, "flock"), `case "$*" in *8) exit ${heavyBusy ? 1 : 0} ;; esac\nexit 0`);

  // The secrets file sets a provider key and every credential that can publish.
  const secrets = join(dir, "secrets");
  writeFileSync(secrets, ["OPENAI_API_KEY=sk-test", "SLACK_WEBHOOK_URL=https://hooks.example.invalid/x", "GH_TOKEN=ghp_x", "GITHUB_TOKEN=ghp_y", "SOURCE_PUSH_TOKEN=s", "SUPABASE_SERVICE_ROLE_KEY=k", "GITHUB_APP_ID=1"].map((l) => `export ${l}\n`).join("") + "NOT_EXPORTED=1\n");
  if (!secretsFile) rmSync(secrets);
  // The official ledger, with the durations the daily balances its shards on.
  const official = join(dir, "official-ledger");
  mkdirSync(official);
  if (durations) writeFileSync(join(official, "spec-durations.json"), '{"a.spec.ts":12}');
  const laneFile = join(dir, "lane");
  writeFileSync(laneFile, hook === "lane" ? `ISSUE_REPO=x/y\nexport OPENSHIFT_HOOK="${hookPath}"\n` : "ISSUE_REPO=x/y\n");

  const state = join(dir, "state");
  const lastEnv = join(state, "openshift", "last.env");
  const hookEnv = hook === "env" ? { OPENSHIFT_HOOK: hookPath } : hook === "relative" ? { OPENSHIFT_HOOK: "machine/openshift-hook" } : {};
  const baseEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    E2E_ROUTINE_REPO: repo,
    E2E_ROUTINE_STATE_ROOT: state,
    E2E_ROUTINE_LOG_ROOT: join(dir, "log"),
    E2E_HEAVY_LOCK: join(dir, "heavy.lock"),
    E2E_SHADOW_STATE: join(dir, "shadow"),
    E2E_ROUTINE_POLL_S: "0",
    // A Saturday noon: outside the daily's window, so only the lock decides.
    E2E_ROUTINE_NOW: "6 1200",
    E2E_ROUTINE_SECRETS: secrets,
    E2E_ROUTINE_LANE: laneFile,
    OPENSHIFT_DAILY_RUNS: runs,
    OPENSHIFT_WAIT_BUDGET_S: "1",
    XDG_STATE_HOME: join(dir, "xdg"),
    OPENSHIFT_OFFICIAL_LEDGER: official,
    ...hookEnv,
    ...env,
  };
  const read = () => ({
    result: existsSync(lastEnv) ? kv(readFileSync(lastEnv, "utf8")) : {},
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : [],
    runEnv: existsSync(runEnv) ? kv(readFileSync(runEnv, "utf8")) : null,
    log: (() => {
      const p = join(dir, "log", "e2e-openshift", "latest.log");
      return existsSync(p) ? readFileSync(p, "utf8") : "";
    })(),
  });
  const run = (args = []) => ({ r: spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: baseEnv }), ...read() });
  return { dir, sha, hookPath, state, run, read, baseEnv };
}

const hookCalls = (calls) => calls.filter((c) => c.startsWith("hook ")).map((c) => c.slice(5));

test("a quiet evening: the cluster comes up, the daily's suite runs on it, it is compared, and the cluster goes down", () => {
  const { run, sha, hookPath, state } = lane();
  const { r, result, calls, runEnv, log } = run();
  assert.equal(r.status, 0, log);
  assert.equal(result.STATUS, "green", log);
  assert.match(result.REASON, /run-e2e\.sh exit 0.*2 difference\(s\)/);
  assert.equal(result.DIVERGENCES, "2");
  assert.equal(result.TARGET, "1.14.0.dev47");
  assert.equal(result.SUITE, sha);
  assert.match(result.DAILY_RUN, /T080014Z$/, "the later re-run without a version must not replace the daily");
  // Up before the run, down after the comparison, nothing else of the hook's.
  const order = calls.filter((c) => /^(hook |run-e2e|compare)/.test(c)).map((c) => c.split(" ").slice(0, 2).join(" "));
  assert.deepEqual(order, ["hook cluster-up", "run-e2e", "compare --history", "compare --history", "hook cluster-down"]);
  assert.ok(result.CLUSTER_UP_S !== undefined && result.CLUSTER_DOWN_S !== undefined);

  // The run: from the routine's own worktree at the daily's commit, provisioned, on the
  // daily's ports, with the daily's pair declared and every publishing switch off.
  assert.equal(runEnv.PWD, join(state, "openshift", "wt"));
  assert.equal(runEnv.HEAD, sha);
  assert.equal(runEnv.TARGET_SSH, "local");
  assert.equal(runEnv.TARGET_KIND, "provisioned");
  assert.equal(runEnv.LANGFLOW_IMAGE, "langflowai/langflow-nightly:1.14.0.dev47");
  assert.equal(runEnv.LANGFLOW_PROVISION_HOOK, hookPath);
  assert.equal(runEnv.BACKEND_START_TIMEOUT_S, "1800");
  assert.equal(runEnv.BASE_PORT, "7870");
  assert.equal(runEnv.SHARDS, "4");
  assert.equal(runEnv.WORKFLOW_ID, "daily-stable-vm-openshift");
  assert.match(runEnv.LEDGER_DIR, /langflow-e2e-openshift$/);
  assert.equal(runEnv.DECLARED_MODEL_PROVIDER, "openai");
  assert.equal(runEnv.DECLARED_MODEL_ID, "gpt-5-mini");
  for (const k of ["CREATE_ISSUE", "AUTO_REMOVE", "HISTORY_TO_SOURCE", "NOTIFY_SLACK", "NOTIFY_SLACK_ALWAYS", "POST_QA_PLATFORM", "CHECK_MIRROR"]) {
    assert.equal(runEnv[k], "0", `${k} is not off`);
  }
  assert.equal(runEnv.E2E_LANES, "");
  // The provider key reaches the run; nothing that can publish does.
  assert.equal(runEnv.OPENAI_API_KEY, "sk-test");
  for (const k of ["SLACK_WEBHOOK_URL", "GH_TOKEN", "GITHUB_TOKEN", "SOURCE_PUSH_TOKEN", "SUPABASE_SERVICE_ROLE_KEY", "GITHUB_APP_ID"]) {
    assert.equal(runEnv[k], undefined, `${k} reached the run`);
  }
  assert.match(runEnv.GH_CONFIG_DIR, /no-gh-login$/);
  // Sourced, not auto-exported: what the file does not export stays out of the run.
  assert.equal(runEnv.NOT_EXPORTED, undefined);
  // The daily's partition: its ledger's durations, copied, and used.
  assert.equal(runEnv.USE_LEDGER_DURATIONS, "1");
  assert.equal(runEnv.DURATIONS, '{"a.spec.ts":12}');
  assert.match(result.PARTITION, /ledger's current table/);
  // The comparison: this lane against the official daily, on today's date.
  const cmp = calls.find((c) => c.startsWith("compare "));
  assert.match(cmp, /--vm-workflow daily-stable-vm-openshift/);
  assert.match(cmp, /--ci-workflow daily-stable-vm /);
  assert.match(cmp, new RegExp(`--date ${new Date().toISOString().slice(0, 10)}`));
  // No consequence: nothing is reported off the machine.
  assert.ok(!calls.includes("report"), "the routine reported a verdict");
});

test("a red suite is still a record, not a verdict: the daily's red is the product's", () => {
  const { result } = lane({ runExit: 1 }).run();
  assert.equal(result.STATUS, "green");
  assert.equal(result.RUN_EXIT, "1");
});

test("no daily today: skipped, before waiting for anything and without touching the cluster", () => {
  const { r, result, calls } = lane({ daily: false }).run();
  assert.equal(r.status, 2);
  assert.equal(result.STATUS, "skipped");
  assert.match(result.REASON, /no daily ran today/);
  assert.deepEqual(hookCalls(calls), []);
});

test("a daily with no full suite commit, or a version that is not one, fails before the turn", () => {
  for (const daily of [{ suite_sha: "abc123" }, { langflow_version: "1.14; rm -rf /" }]) {
    const { result, calls } = lane({ daily }).run();
    assert.equal(result.STATUS, "failed", JSON.stringify(daily));
    assert.deepEqual(hookCalls(calls), []);
  }
});

test("the partition is the daily's: the table it READ, kept with its run, wins over the ledger's rewritten one", () => {
  const { result, runEnv } = lane({ usedDurations: true }).run();
  assert.equal(runEnv.DURATIONS, '{"a.spec.ts":7}');
  assert.equal(result.PARTITION, "the daily's");
});

test("stopped mid-run as systemd stops a unit, its whole group: the run's cleanup ends before the cluster goes down", async () => {
  const l = lane({ runSleep: 60 });
  const child = spawn("bash", [SCRIPT], { env: l.baseEnv, stdio: "ignore", detached: true });
  const pid = join(l.dir, "run.pid");
  for (let i = 0; i < 200 && !existsSync(pid); i++) await new Promise((res) => setTimeout(res, 100));
  assert.ok(existsSync(pid), "the run never started");
  process.kill(-child.pid, "SIGTERM");
  const code = await new Promise((res) => child.on("exit", (c) => res(c)));
  const { result, calls } = l.read();
  assert.equal(code, 3);
  assert.equal(result.STATUS, "failed");
  const cleanup = calls.indexOf("run-e2e cleanup");
  const down = calls.indexOf("hook cluster-down");
  assert.ok(cleanup >= 0, `the run's cleanup never ran: ${calls.join(" | ")}`);
  assert.ok(down > cleanup, `the cluster went down before the run's cleanup ended: ${calls.join(" | ")}`);
});

test("no durations table in the official ledger: the run still goes, on the tracked table, and says so", () => {
  const { result, runEnv, log } = lane({ durations: false }).run();
  assert.equal(result.STATUS, "green");
  assert.equal(runEnv.DURATIONS, "");
  assert.match(log, /balanced on the tracked table/);
});

test("no secrets file: failed before the turn, and the cluster is not touched", () => {
  const { result, calls } = lane({ secretsFile: false }).run();
  assert.equal(result.STATUS, "failed");
  assert.match(result.REASON, /missing or unreadable/);
  assert.ok(!calls.includes("run-e2e"));
  assert.deepEqual(hookCalls(calls), []);
});

test("the machine busy: skipped, and a cluster that may be the holder's work is left alone", () => {
  const { r, result, calls } = lane({ heavyBusy: true }).run();
  assert.equal(r.status, 2);
  assert.equal(result.STATUS, "skipped");
  assert.match(result.REASON, /machine was busy/);
  assert.deepEqual(hookCalls(calls), [], "a run that never took its turn touched the cluster");
});

test("no hook, a relative one, or one that is not executable: failed, before the turn", () => {
  for (const [opts, re] of [
    [{ hook: false }, /no OPENSHIFT_HOOK/],
    [{ hook: "relative" }, /must be an absolute path/],
    [{ env: { OPENSHIFT_HOOK: "/nonexistent/openshift-hook" } }, /not an executable file/],
  ]) {
    const { r, result } = lane(opts).run();
    assert.equal(r.status, 3, JSON.stringify(opts));
    assert.equal(result.STATUS, "failed");
    assert.match(result.REASON, re);
  }
});

test("the hook is read from the lane file by name alone, quotes and export stripped", () => {
  const { result, calls } = lane({ hook: "lane" }).run();
  assert.equal(result.STATUS, "green", result.REASON);
  assert.deepEqual(hookCalls(calls), ["cluster-up", "cluster-down"]);
});

test("a budget that is not a positive number of seconds fails before anything runs", () => {
  for (const k of ["OPENSHIFT_WAIT_BUDGET_S", "OPENSHIFT_UP_TIMEOUT_S", "OPENSHIFT_DOWN_TIMEOUT_S", "OPENSHIFT_BACKEND_START_TIMEOUT_S"]) {
    const { result, calls } = lane({ env: { [k]: "0" } }).run();
    assert.equal(result.STATUS, "failed", k);
    assert.match(result.REASON, new RegExp(k));
    assert.deepEqual(hookCalls(calls), []);
  }
});

test("the cluster not coming up fails the run, and it is still brought down", () => {
  const { result, calls } = lane({ upExit: 7 }).run();
  assert.equal(result.STATUS, "failed");
  assert.match(result.REASON, /did not come up.*hook exit 7/);
  assert.deepEqual(hookCalls(calls), ["cluster-up", "cluster-down"]);
  assert.ok(!calls.includes("run-e2e"));
});

test("a cluster-up that hangs is cut off at its budget, and the cluster is brought down", () => {
  const t0 = Date.now();
  const { result, calls } = lane({ upSleep: 30, env: { OPENSHIFT_UP_TIMEOUT_S: "2" } }).run();
  assert.ok(Date.now() - t0 < 20000, `took ${Date.now() - t0} ms: the budget was not enforced`);
  assert.equal(result.STATUS, "failed");
  assert.match(result.REASON, /within 2s/);
  assert.deepEqual(hookCalls(calls), ["cluster-up", "cluster-down"]);
});

test("past the budget the hook's whole process group is stopped, not only the hook", () => {
  const l = lane({ upSleep: 30, upOrphan: true, env: { OPENSHIFT_UP_TIMEOUT_S: "2" } });
  const { result } = l.run();
  assert.equal(result.STATUS, "failed");
  const child = Number(readFileSync(join(l.dir, "child.pid"), "utf8"));
  let alive = true;
  try {
    process.kill(child, 0);
  } catch {
    alive = false;
  }
  if (alive) process.kill(child, "SIGKILL");
  assert.equal(alive, false, "the hook's child outlived the budget: it would race the cluster-down");
});

test("a cluster that will not go down turns any verdict into failed, and keeps what the run concluded", () => {
  const { r, result } = lane({ downExit: 5 }).run();
  assert.equal(r.status, 3);
  assert.equal(result.STATUS, "failed");
  assert.match(result.REASON, /could not be brought down \(hook exit 5\).*ended green: ran against the cluster/);
});

test("no comparison with the daily: failed, and the cluster still goes down", () => {
  const { result, calls } = lane({ compareExit: 1 }).run();
  assert.equal(result.STATUS, "failed");
  assert.match(result.REASON, /no comparison with the daily.*could not be compared/);
  assert.equal(hookCalls(calls).at(-1), "cluster-down");
});

test("stopped mid-run (the daily's SIGTERM): failed, and the cluster goes down on the way out", async () => {
  const l = lane({ upSleep: 30 });
  const child = spawn("bash", [SCRIPT], { env: l.baseEnv, stdio: "ignore" });
  // Wait until cluster-up has started, then stop the routine as systemd would.
  const pid = join(l.dir, "hook.pid");
  for (let i = 0; i < 100 && !(existsSync(pid) && readFileSync(pid, "utf8").trim()); i++) {
    await new Promise((res) => setTimeout(res, 100));
  }
  child.kill("SIGTERM");
  // bash runs its TERM trap once the foreground child returns: systemd signals the whole
  // cgroup, so the hook is stopped too. Here, by its pid.
  process.kill(Number(readFileSync(pid, "utf8")), "SIGTERM");
  const code = await new Promise((res) => child.on("exit", (c) => res(c)));
  const { result, calls: seen } = l.read();
  assert.equal(code, 3);
  assert.equal(result.STATUS, "failed");
  assert.equal(hookCalls(seen).at(-1), "cluster-down");
  // routine.sh ignores TERM while cleanup runs; the hook must not inherit that.
  const disp = seen.find((c) => c.startsWith("hook-term-disposition"));
  assert.equal(disp, "hook-term-disposition [DEFAULT]", "cluster-down ran with SIGTERM ignored");
});

test("safety stop: a lane still running is stopped, and the cluster is brought down whoever started it", () => {
  const { r, calls } = lane({ routineActive: "active" }).run(["safety-stop"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(calls.includes("systemctl stop e2e-routine-openshift.service"), calls.join("\n"));
  assert.deepEqual(hookCalls(calls), ["cluster-down"]);
  const stop = calls.indexOf("systemctl stop e2e-routine-openshift.service");
  assert.ok(stop < calls.indexOf("hook cluster-down"), "the cluster went down before the lane was stopped");
});

test("safety stop: nothing running costs one cluster-down, which is a no-op for the hook", () => {
  const { r, calls } = lane().run(["safety-stop"]);
  assert.equal(r.status, 0);
  assert.ok(!calls.some((c) => c.startsWith("systemctl stop")));
  assert.deepEqual(hookCalls(calls), ["cluster-down"]);
});

test("safety stop: a cluster that will not go down, or no hook, fails the unit where systemctl --failed shows it", () => {
  assert.equal(lane({ downExit: 1 }).run(["safety-stop"]).r.status, 1);
  const none = lane({ hook: false }).run(["safety-stop"]);
  assert.equal(none.r.status, 1);
  assert.match(none.r.stdout, /no OPENSHIFT_HOOK/);
});

test("an unknown argument is a usage error, and runs nothing", () => {
  const { r, calls } = lane().run(["start"]);
  assert.equal(r.status, 2);
  assert.deepEqual(calls, []);
});
