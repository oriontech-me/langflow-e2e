// Unit tests for ops/vm/run-issues-ingest.sh, the issues-ingest routine (#2614).
// Run with: npm run test:scripts
//
// The ingest and the report are fakes; the routine library is the real one. What these
// pin: node gets the destination's and the platform's credentials and no other secret,
// the platform's endpoint is derived from the daily's when not given, the cursor moves
// only on a green run that is not a dry run, and an ingest that says nothing is a failed
// day, never a silent ok.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync, copyFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const q = JSON.stringify;
const kv = (text) =>
  Object.fromEntries(text.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

const SECRETS = [
  "export GITHUB_TOKEN=dest-weekly",
  "export GH_TOKEN=dest-weekly",
  "export DESTINATION_STATIC_TOKEN=1",
  "export QA_PLATFORM_ENDPOINT=https://platform.example.invalid/fn/e2e-automation-runs-create",
  "export QA_E2E_AUTOMATION_TOKEN=platform-token",
  "export SLACK_WEBHOOK_URL=https://hooks.example.invalid/x",
  "export SOURCE_PUSH_TOKEN=other-secret",
];
const GREEN = "STATUS=green\nREASON=2 issue(s) sent\nMODE=full\nREAD=2\nSENT=2\nREQUESTS=1\nTRIMMED=0\nCURSOR=2026-12-03T13:50:00.000Z";

/**
 * secrets:  lines of the secrets file
 * output:   what the fake ingest prints
 * cursor:   the cursor file's content before the run, or null
 * env:      extra environment for the wrapper
 * runBusy:  flock on the run lock fails
 */
function ingest({ secrets = SECRETS, output = GREEN, cursor = null, env = {}, runBusy = false, alarms = null } = {}) {
  const dir = makeTempDir("run-issues-ingest-");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "ops", "vm", "lib"), { recursive: true });
  mkdirSync(join(repo, "scripts", "lib"), { recursive: true });
  copyFileSync(join(ROOT, "ops", "vm", "lib", "routine.sh"), join(repo, "ops", "vm", "lib", "routine.sh"));
  copyFileSync(join(ROOT, "ops", "vm", "run-issues-ingest.sh"), join(repo, "ops", "vm", "run-issues-ingest.sh"));
  copyFileSync(join(ROOT, "scripts", "lib", "destination-token.sh"), join(repo, "scripts", "lib", "destination-token.sh"));

  const seen = join(dir, "ingest.json");
  writeFileSync(
    join(repo, "scripts", "issues-ingest.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(seen)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }));\nconsole.log(${q(output)});\n`,
  );
  // The App's minter, should a test configure the App: it fails.
  writeFileSync(join(repo, "scripts", "mint-app-token.mjs"), `console.error("cannot mint"); process.exit(3);\n`);
  const reportOut = join(dir, "report.json");
  writeFileSync(
    join(repo, "scripts", "routine-report.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(reportOut)}, JSON.stringify({ argv: process.argv.slice(2), slack: process.env.ROUTINE_SLACK, issue: process.env.ROUTINE_ISSUE }));\n`,
  );

  const home = join(dir, "home");
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "systemctl"), "#!/usr/bin/env bash\necho inactive\n", { mode: 0o755 });
  writeFileSync(join(bin, "flock"), `#!/usr/bin/env bash\ncase "$*" in *9) exit ${runBusy ? 1 : 0} ;; esac\nexit 0\n`, { mode: 0o755 });

  const secretsFile = join(dir, "secrets");
  writeFileSync(secretsFile, secrets.join("\n") + "\n");
  const lane = join(dir, "lane");
  writeFileSync(lane, "ISSUE_HOST=ghe.example.invalid\nISSUE_REPO=org/repo\nDESTINATION_PROXY=https://proxy.example.invalid:3129\nNODE_EXTRA_CA_CERTS=/etc/ssl/proxy-ca.pem\n");

  const state = join(dir, "state");
  const rtState = join(state, "issues-ingest");
  mkdirSync(rtState, { recursive: true });
  if (cursor !== null) writeFileSync(join(rtState, "cursor"), cursor);
  if (alarms !== null) for (const [name, text] of Object.entries(alarms)) writeFileSync(join(rtState, name), text);
  const r = spawnSync("bash", [join(repo, "ops", "vm", "run-issues-ingest.sh")], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      E2E_ROUTINE_REPO: repo,
      E2E_ROUTINE_STATE_ROOT: state,
      E2E_ROUTINE_LOG_ROOT: join(dir, "logs"),
      E2E_ROUTINE_SECRETS: secretsFile,
      E2E_ROUTINE_LANE: lane,
      E2E_HEAVY_LOCK: join(dir, "heavy.lock"),
      E2E_SHADOW_STATE: join(dir, "shadow"),
      E2E_ROUTINE_NOW: "4 1400",
      ...env,
    },
    encoding: "utf8",
  });
  const lastEnv = join(rtState, "last.env");
  const cursorFile = join(rtState, "cursor");
  return {
    rtState,
    status: r.status,
    stdout: r.stdout + r.stderr,
    result: existsSync(lastEnv) ? kv(readFileSync(lastEnv, "utf8")) : {},
    ingest: existsSync(seen) ? JSON.parse(readFileSync(seen, "utf8")) : null,
    report: existsSync(reportOut) ? JSON.parse(readFileSync(reportOut, "utf8")) : null,
    cursor: existsSync(cursorFile) ? readFileSync(cursorFile, "utf8").trim() : null,
  };
}

test("node gets both sides' credentials and the route, and no other secret", () => {
  const r = ingest();
  assert.equal(r.status, 0, JSON.stringify(r.result) + r.stdout);
  const env = r.ingest.env;
  assert.equal(env.ISSUES_INGEST_HOST, "ghe.example.invalid");
  assert.equal(env.ISSUES_INGEST_REPO, "org/repo");
  assert.equal(env.ISSUES_INGEST_TOKEN, "dest-weekly");
  assert.equal(env.ISSUES_INGEST_AUTH, "platform-token");
  assert.equal(env.DESTINATION_PROXY, "https://proxy.example.invalid:3129");
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/etc/ssl/proxy-ca.pem");
  for (const secret of ["GITHUB_TOKEN", "GH_TOKEN", "SOURCE_PUSH_TOKEN", "SLACK_WEBHOOK_URL", "QA_E2E_AUTOMATION_TOKEN", "QA_PLATFORM_ENDPOINT"]) {
    assert.equal(env[secret], undefined, `${secret} reached the ingest`);
  }
  assert.deepEqual(r.ingest.argv, []);
});

test("the endpoint is derived from the daily's host when not given, and an explicit one wins", () => {
  assert.equal(ingest().ingest.env.ISSUES_INGEST_ENDPOINT, "https://platform.example.invalid/fn/e2e-issues-ingest");
  const r = ingest({ secrets: [...SECRETS, "export QA_ISSUES_INGEST_ENDPOINT='https://other.example.invalid/fn/x'  "] });
  assert.equal(r.ingest.env.ISSUES_INGEST_ENDPOINT, "https://other.example.invalid/fn/x");
});

test("no https platform endpoint, or no platform token, is a failed day before any read", () => {
  for (const secrets of [
    SECRETS.filter((l) => !l.includes("QA_PLATFORM_ENDPOINT")),
    SECRETS.map((l) => l.replace("https://platform", "http://platform")),
    SECRETS.filter((l) => !l.includes("QA_E2E_AUTOMATION_TOKEN")),
  ]) {
    const r = ingest({ secrets });
    assert.equal(r.status, 3);
    assert.equal(r.result.STATUS, "failed");
    assert.equal(r.ingest, null);
  }
});

test("no destination token is a failed day", () => {
  const r = ingest({ secrets: SECRETS.filter((l) => !/G(ITHUB|H)_TOKEN/.test(l)) });
  assert.equal(r.status, 3);
  assert.match(r.result.REASON, /no destination credential/);
  assert.equal(r.ingest, null);
});

test("a configured App that cannot mint is a failed day, never a fall-back to the weekly token", () => {
  const app = ["export GITHUB_APP_ID=777", "export GITHUB_APP_INSTALLATION_ID=4242", "export GITHUB_APP_PRIVATE_KEY_FILE=/root/.e2e-app-key.pem"];
  const r = ingest({ secrets: [...SECRETS, ...app] });
  assert.equal(r.status, 3);
  assert.match(r.result.REASON, /GitHub App is configured but gave no token/);
  assert.equal(r.ingest, null);
  const part = ingest({ secrets: [...SECRETS, app[0]] });
  assert.equal(part.status, 3);
  assert.match(part.result.REASON, /only in part/);
});

test("green: the cursor is written, the result recorded, and the report runs (it closes the routine's issue)", () => {
  const r = ingest();
  assert.equal(r.result.STATUS, "green");
  assert.equal(r.cursor, "2026-12-03T13:50:00.000Z");
  assert.equal(r.result.SENT, "2");
  assert.equal(r.result.REPO, "org/repo");
  assert.deepEqual([r.report.argv[0], r.report.issue, r.report.slack], ["verdict", "1", "red"]);
});

test("the cursor is passed on, and INGEST_FULL ignores it", () => {
  assert.equal(ingest({ cursor: "2026-12-03T11:50:00.000Z\n" }).ingest.env.ISSUES_INGEST_SINCE, "2026-12-03T11:50:00.000Z");
  const full = ingest({ cursor: "2026-12-03T11:50:00.000Z\n", env: { INGEST_FULL: "1" } });
  assert.equal(full.ingest.env.ISSUES_INGEST_SINCE, undefined);
  assert.equal(full.cursor, "2026-12-03T13:50:00.000Z", "a green full run moves the cursor");
});

test("red opens the routine's issue and posts to Slack, and the cursor stays", () => {
  const r = ingest({ cursor: "2026-12-03T11:50:00.000Z", output: "STATUS=red\nREASON=the QA platform refused a request\nREAD=1\nSENT=0" });
  assert.equal(r.status, 1);
  assert.equal(r.result.STATUS, "red");
  assert.deepEqual([r.report.issue, r.report.slack], ["1", "red"]);
  assert.equal(r.cursor, "2026-12-03T11:50:00.000Z");
});

test("failed keeps the cursor and is left to the watchdog", () => {
  const r = ingest({ cursor: "2026-12-03T11:50:00.000Z", output: "STATUS=failed\nREASON=the destination could not be asked" });
  assert.equal(r.status, 3);
  assert.equal(r.result.STATUS, "failed");
  assert.equal(r.cursor, "2026-12-03T11:50:00.000Z");
  assert.equal(r.report, null);
});

test("a green ingest with no cursor is a failed day, not a silent ok", () => {
  const r = ingest({ output: GREEN.replace(/\nCURSOR=.*/, "") });
  assert.equal(r.status, 3);
  assert.match(r.result.REASON, /gave no cursor/);
});

test("an ingest that gives no verdict is a failed day", () => {
  const r = ingest({ output: "TypeError: something broke" });
  assert.equal(r.status, 3);
  assert.match(r.result.REASON, /gave no verdict/);
});

test("a dry run passes --dry-run, keeps the cursor and reports nowhere, even when red", () => {
  const r = ingest({ cursor: "2026-12-03T11:50:00.000Z", env: { INGEST_DRY_RUN: "1" }, output: GREEN });
  assert.deepEqual(r.ingest.argv, ["--dry-run"]);
  assert.equal(r.cursor, "2026-12-03T11:50:00.000Z");
  const red = ingest({ env: { INGEST_DRY_RUN: "1" }, output: "STATUS=red\nREASON=x" });
  assert.equal(red.result.STATUS, "red");
  assert.equal(red.report, null, "a dry run reports nowhere");
});

test("a dry run needs no platform credential", () => {
  const r = ingest({ secrets: SECRETS.filter((l) => !l.includes("QA_")), env: { INGEST_DRY_RUN: "1" } });
  assert.equal(r.result.STATUS, "green");
  assert.equal(r.ingest.env.ISSUES_INGEST_AUTH, undefined);
});

test("an alarm from the ingest is kept in the result", () => {
  const r = ingest({ output: `${GREEN}\nALARM=the QA platform could not write 2 spec reference(s)` });
  assert.equal(r.result.STATUS, "green");
  assert.match(r.result.ALARM, /could not write 2 spec reference/);
});

test("a second run while one is going is skipped, and runs nothing", () => {
  const r = ingest({ runBusy: true });
  assert.equal(r.status, 2);
  assert.equal(r.result.STATUS, "skipped");
  assert.equal(r.ingest, null);
});

test("a bad INGEST_DRY_RUN is refused before anything runs", () => {
  const r = ingest({ env: { INGEST_DRY_RUN: "yes" } });
  assert.equal(r.status, 3);
  assert.equal(r.ingest, null);
});

const today = () => `alarms-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;

test("an earlier run's alarm today is carried into a later run's result, and yesterday's is dropped", () => {
  const r = ingest({ alarms: { [today()]: "14:00Z could not write 2 spec reference(s); see log\n", "alarms-20000101": "old\n" } });
  assert.equal(r.result.STATUS, "green");
  assert.equal(r.result.ALARM, "14:00Z could not write 2 spec reference(s); see log");
  assert.deepEqual(readdirSync(r.rtState).filter((f) => f.startsWith("alarms-")), [today()]);
});

test("a run's own alarm joins the day's, and a failed later run still carries them", () => {
  const r = ingest({ alarms: { [today()]: "12:00Z first\n" }, output: `${GREEN}\nALARM=second` });
  assert.match(r.result.ALARM, /^12:00Z first; \d\d:\d\dZ second$/);
  const failed = ingest({ alarms: { [today()]: "12:00Z first\n" }, output: "STATUS=failed\nREASON=the destination could not be asked" });
  assert.equal(failed.result.STATUS, "failed");
  assert.equal(failed.result.ALARM, "12:00Z first");
});

test("a dry run neither reads nor writes the day's alarms", () => {
  const r = ingest({ alarms: { [today()]: "12:00Z first\n" }, env: { INGEST_DRY_RUN: "1" }, output: `${GREEN}\nALARM=dry` });
  assert.equal(r.result.ALARM, "dry");
  assert.equal(readFileSync(join(r.rtState, today()), "utf8"), "12:00Z first\n");
});
