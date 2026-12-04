// Unit tests for ops/vm/run-token-rotation.sh, the token-remind and token-check routines
// (#2610). Run with: npm run test:scripts
//
// The checker and the report are fakes; the routine library is the real one. What these
// pin: the routines check only the weekly token (opt-in, no App), node gets the token and
// the topology and no other secret, the verdict and the Slack visibility follow the
// checker, and a checker that says nothing is a failed day, never a silent ok.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const q = JSON.stringify;
const kv = (text) =>
  Object.fromEntries(text.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

/**
 * secrets:  lines of the secrets file
 * verdict:  what the fake checker prints ({ status, notify, reason }), or "garbage"
 */
function rotation(mode, { secrets = [], verdict = { status: "green", notify: 0, reason: "renewed" } } = {}) {
  const dir = makeTempDir("run-token-rotation-");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "ops", "vm", "lib"), { recursive: true });
  mkdirSync(join(repo, "scripts"));
  copyFileSync(join(ROOT, "ops", "vm", "lib", "routine.sh"), join(repo, "ops", "vm", "lib", "routine.sh"));
  copyFileSync(join(ROOT, "ops", "vm", "run-token-rotation.sh"), join(repo, "ops", "vm", "run-token-rotation.sh"));

  const checkerEnv = join(dir, "checker.env");
  const out =
    verdict === "garbage"
      ? `console.log("TypeError: something broke");`
      : `console.log(${q(`STATUS=${verdict.status}\nNOTIFY=${verdict.notify}\nREASON=${verdict.reason}`)});`;
  writeFileSync(
    join(repo, "scripts", "check-token-rotation.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(checkerEnv)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }));\n${out}\n`,
  );
  const reportOut = join(dir, "report.json");
  writeFileSync(
    join(repo, "scripts", "routine-report.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(reportOut)}, JSON.stringify({ argv: process.argv.slice(2), slack: process.env.ROUTINE_SLACK, issue: process.env.ROUTINE_ISSUE }));\n`,
  );

  const home = join(dir, "home");
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "systemctl"), "#!/usr/bin/env bash\necho inactive\n", { mode: 0o755 });

  const secretsFile = join(dir, "secrets");
  writeFileSync(secretsFile, secrets.join("\n") + "\n");
  const lane = join(dir, "lane");
  writeFileSync(lane, "ISSUE_HOST=ghe.example.invalid\nISSUE_REPO=org/repo\nDESTINATION_PROXY=https://proxy.example.invalid:3129\n");

  const state = join(dir, "state");
  const r = spawnSync("bash", [join(repo, "ops", "vm", "run-token-rotation.sh"), mode], {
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
      E2E_ROUTINE_NOW: "5 1200",
    },
    encoding: "utf8",
  });
  const lastEnv = join(state, `token-${mode}`, "last.env");
  return {
    status: r.status,
    result: existsSync(lastEnv) ? kv(readFileSync(lastEnv, "utf8")) : {},
    checker: existsSync(checkerEnv) ? JSON.parse(readFileSync(checkerEnv, "utf8")) : null,
    report: existsSync(reportOut) ? JSON.parse(readFileSync(reportOut, "utf8")) : null,
  };
}

const WEEKLY = ["export GITHUB_TOKEN=pat-weekly", "export GH_TOKEN=pat-weekly", "export DESTINATION_STATIC_TOKEN=1", "export SLACK_WEBHOOK_URL=https://hooks.example.invalid/x", "export SOURCE_PUSH_TOKEN=other-secret"];

test("without the opt-in, nothing is checked and nothing is said", () => {
  const r = rotation("check", { secrets: ["export GITHUB_TOKEN=pat-weekly"] });
  assert.equal(r.status, 0);
  assert.equal(r.result.STATUS, "green");
  assert.match(r.result.REASON, /no weekly token in use/);
  assert.equal(r.checker, null, "the checker never ran");
  assert.equal(r.report, null, "nothing was reported");
});

test("with the App configured, it is the credential and nothing is checked", () => {
  const app = ["export GITHUB_APP_ID=777", "export GITHUB_APP_INSTALLATION_ID=4242", "export GITHUB_APP_PRIVATE_KEY_FILE=/root/.e2e-app-key.pem"];
  const r = rotation("remind", { secrets: [...WEEKLY, ...app] });
  assert.equal(r.result.STATUS, "green");
  assert.match(r.result.REASON, /GitHub App is configured: there is no weekly token/);
  assert.equal(r.checker, null);
});

test("an App configured only in part is a failed day, not a silent one", () => {
  const r = rotation("check", { secrets: [...WEEKLY, "export GITHUB_APP_ID=777"] });
  assert.equal(r.status, 3);
  assert.equal(r.result.STATUS, "failed");
  assert.match(r.result.REASON, /only in part \(missing: GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_FILE\)/);
  assert.equal(r.checker, null);
});

test("the secrets file is read like the shell would: quotes, indentation, trailing spaces, CRLF, last wins", () => {
  const r = rotation("check", { secrets: ["export GITHUB_TOKEN=old", "  export GITHUB_TOKEN=\"pat-weekly\"  \r", "export DESTINATION_STATIC_TOKEN=1\r"] });
  assert.equal(r.checker.env.TOKEN_ROTATION_TOKEN, "pat-weekly");
});

test("the opt-in with no token is a failed day, said by the watchdog", () => {
  const r = rotation("check", { secrets: ["export DESTINATION_STATIC_TOKEN=1"] });
  assert.equal(r.status, 3);
  assert.equal(r.result.STATUS, "failed");
  assert.equal(r.checker, null);
});

test("the checker gets the token and the topology, and no other secret", () => {
  const r = rotation("check", { secrets: WEEKLY });
  assert.deepEqual(r.checker.argv, ["check"]);
  const env = r.checker.env;
  assert.equal(env.TOKEN_ROTATION_TOKEN, "pat-weekly");
  assert.equal(env.ISSUE_HOST, "ghe.example.invalid");
  assert.equal(env.ISSUE_REPO, "org/repo");
  assert.equal(env.DESTINATION_PROXY, "https://proxy.example.invalid:3129");
  for (const secret of ["GITHUB_TOKEN", "GH_TOKEN", "SOURCE_PUSH_TOKEN", "SLACK_WEBHOOK_URL"]) {
    assert.equal(env[secret], undefined, `${secret} reached the checker`);
  }
});

test("check: a renewed token is green and silent", () => {
  const r = rotation("check", { secrets: WEEKLY, verdict: { status: "green", notify: 0, reason: "renewed: the token expires on 2026-12-18 17:00 UTC (in 6 day(s))" } });
  assert.equal(r.status, 0);
  assert.equal(r.result.STATUS, "green");
  assert.equal(r.result.MODE, "check");
  assert.equal(r.report, null, "no Slack post, no issue");
});

test("check: a token not renewed is red and posted to Slack, with no issue", () => {
  const r = rotation("check", { secrets: WEEKLY, verdict: { status: "red", notify: 1, reason: "the token was not renewed" } });
  assert.equal(r.status, 1);
  assert.equal(r.result.STATUS, "red");
  assert.equal(r.result.REASON, "the token was not renewed");
  assert.deepEqual([r.report.slack, r.report.issue], ["always", "0"]);
  assert.equal(r.report.argv[0], "verdict");
});

test("remind: the announcement is a green day posted to Slack", () => {
  const r = rotation("remind", { secrets: WEEKLY, verdict: { status: "green", notify: 1, reason: "expires today at 17:00 UTC" } });
  assert.equal(r.status, 0);
  assert.equal(r.result.STATUS, "green");
  assert.equal(r.report.slack, "always");
  // The report reads this field to lead the headline with a warning sign (#2632).
  assert.equal(r.result.ATTENTION, "1");
});

test("only the reminder asks for attention: a silent green and a red do not (#2632)", () => {
  const silent = rotation("check", { secrets: WEEKLY, verdict: { status: "green", notify: 0, reason: "renewed" } });
  assert.equal(silent.result.ATTENTION, undefined);
  const red = rotation("check", { secrets: WEEKLY, verdict: { status: "red", notify: 1, reason: "the token was not renewed" } });
  assert.equal(red.result.ATTENTION, undefined, "a red has its own mark");
});

test("a checker that gives no verdict is a failed day, never a silent ok", () => {
  const r = rotation("check", { secrets: WEEKLY, verdict: "garbage" });
  assert.equal(r.status, 3);
  assert.equal(r.result.STATUS, "failed");
  assert.match(r.result.REASON, /gave no verdict/);
  assert.equal(r.report, null);
});

test("an unknown mode is refused before anything runs", () => {
  const r = rotation("renew", { secrets: WEEKLY });
  assert.equal(r.status, 3);
  assert.equal(r.checker, null);
});
