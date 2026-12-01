// Unit tests for ops/vm/temporary-mode-dropins.sh.
// Run with: npm run test:scripts
//
// What these protect: leaving temporary mode (ops/runbooks/destination-unreachable.md)
// removes the drop-in that turned the umbrella and the auto-removal off, whatever it
// was named, and never anything else. On the QA VM the drop-in was named after its
// issue (90-issue-2422.conf), while the runbook's block removed the name the runbook
// writes (90-destination-unreachable.conf): the block would have reported "left
// temporary mode" with CREATE_ISSUE=0 still in force (#2422).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "ops", "vm", "temporary-mode-dropins.sh");

const TEMPORARY = "[Service]\nEnvironment=CREATE_ISSUE=0\nEnvironment=AUTO_REMOVE=0\n";
const TARGET_DIST = "[Service]\nExecStart=\nExecStart=/root/run-daily-dist.sh\n";

/** A drop-in directory holding `files` ({ name: text }); runs the script with `args`. */
function run(files, args = []) {
  const dir = makeTempDir("temporary-mode-dropins");
  const dropins = join(dir, "e2e-daily.service.d");
  mkdirSync(dropins);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dropins, name), text);
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, DROPIN_DIR: dropins } });
  const left = (name) => existsSync(join(dropins, name));
  return { ...r, dropins, left, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("--remove takes the temporary-mode drop-in whatever it was named", () => {
  const r = run({ "90-issue-2422.conf": TEMPORARY }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.left("90-issue-2422.conf"), false);
  assert.match(r.stdout, /removed .*90-issue-2422\.conf/);
  r.cleanup();
});

test("--remove takes the runbook's own name too, and every temporary-mode drop-in there is", () => {
  const r = run({ "90-destination-unreachable.conf": TEMPORARY, "90-issue-2330.conf": "[Service]\nEnvironment=CREATE_ISSUE=0\n" }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.left("90-destination-unreachable.conf"), false);
  assert.equal(r.left("90-issue-2330.conf"), false);
  r.cleanup();
});

test("a drop-in that sets anything else is never touched (the published-distribution one)", () => {
  const r = run({ "10-target-dist.conf": TARGET_DIST, "90-issue-2422.conf": TEMPORARY }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.left("10-target-dist.conf"), true);
  assert.equal(r.left("90-issue-2422.conf"), false);
  r.cleanup();
});

test("a drop-in that mixes temporary mode with other settings is left, named, and fails --remove", () => {
  const mixed = "[Service]\nEnvironment=CREATE_ISSUE=0\nEnvironment=NOTIFY_SLACK=0\n";
  const r = run({ "90-mixed.conf": mixed }, ["--remove"]);
  assert.equal(r.status, 1);
  assert.equal(r.left("90-mixed.conf"), true);
  assert.match(r.stderr, /90-mixed\.conf.*by hand/);
  r.cleanup();
});

test("comments and quoted assignments still read as temporary mode", () => {
  const r = run({ "90-issue-9999.conf": "# #9999: the destination is down\n[Service]\nEnvironment=\"CREATE_ISSUE=0\"\nEnvironment=\"AUTO_REMOVE=0\"\n" }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.left("90-issue-9999.conf"), false);
  r.cleanup();
});

test("a drop-in that turns the switches ON is not temporary mode", () => {
  const r = run({ "50-switches.conf": "[Service]\nEnvironment=CREATE_ISSUE=1\n" }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.left("50-switches.conf"), true);
  r.cleanup();
});

test("without --remove it lists and changes nothing", () => {
  const r = run({ "10-target-dist.conf": TARGET_DIST, "90-issue-2422.conf": TEMPORARY });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(r.dropins, "90-issue-2422.conf"));
  assert.equal(r.left("90-issue-2422.conf"), true);
  r.cleanup();
});

test("no temporary-mode drop-in, or no directory at all, is nothing to do", () => {
  const r = run({ "10-target-dist.conf": TARGET_DIST }, ["--remove"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  r.cleanup();
  const none = spawnSync("bash", [SCRIPT, "--remove"], { encoding: "utf8", env: { ...process.env, DROPIN_DIR: "/nonexistent/e2e-daily.service.d" } });
  assert.equal(none.status, 0, none.stderr);
});
