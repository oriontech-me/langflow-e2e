// Unit tests for scripts/run-e2e.sh, the VM orchestrator.
// Run with: npm run test:scripts
//
// What these protect. The orchestrator's whole reason to exist is producing a verdict
// that can be COMPARED with the Actions one, so the properties worth pinning are the
// ones where a wrong answer still looks like an answer:
//
//   - The exit-code contract. A run that executed zero tests, a run that lost a
//     shard, and a run whose report is partial all produce a report that opens fine.
//     Each of them must fail, and for its own stated reason — "green because nothing
//     ran" is the failure this lane cannot afford, since a missing run and a run with
//     no divergence are indistinguishable downstream.
//   - The publish switches are OFF. While the VM daily runs beside the Actions one,
//     only the Actions verdict has consequence; an issue or a Slack message from here
//     would be a second voice for one day's verdict. The defaults are the mechanism,
//     so they are tested rather than trusted.
//   - No internal hostname, ever. The target is named by the caller. A default here
//     would publish internal topology into a public repository.
//   - The Playwright pin agrees with the lane's browser image, which is what makes
//     "same suite, same browser" true rather than assumed.
//
// The phases are exercised by SOURCING the script, which its sourcing guard exists
// for: no machines, no ssh, no real run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { writeFileSync, readFileSync, rmSync, symlinkSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { userInfo } from "node:os";

import { fileURLToPath } from "node:url";
import { evaluateWorkflowValue } from "./lib/gh-expression.mjs";
import { readServiceEnv, CLASSIFICATION } from "./lib/vm-env-parity.mjs";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..");
const BASH = execFileSync("/usr/bin/env", ["bash", "-c", "command -v bash"], { encoding: "utf8" }).trim();
const SCRIPT = join(HERE, "run-e2e.sh");

/** Sources the script and runs `body` with its functions in scope. */
function sourced(body, env = {}) {
  return spawnSync(BASH, ["-c", `source ${JSON.stringify(SCRIPT)}\n${body}`], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...process.env, TARGET_SSH: "unused-in-sourced-tests", ...env },
  });
}

/** Runs phase_verdict with a given run state and returns its exit code and stderr. */
function verdict({
  empty = "false",
  partial = "false",
  complete = "true",
  failed = "0",
  listingVerified = "true",
  listingMissing = "[]",
  listingUnexpected = "[]",
  gatePlan = "",
}) {
  const r = sourced(
    [
      `RUN_EMPTY=${empty} RUN_PARTIAL=${partial} SHARD_COMPLETE=${complete} TEST_JOB_FAILED=${failed}`,
      `RUN_TESTS=7 RUN_ERRORS=2 RUN_FIRST_ERROR="a top-level error" RUN_DIR=/tmp/does-not-matter`,
      // The listing axis is neutralised for the same reason the version one below is,
      // and for a sharper one: it is read FAIL-CLOSED, so leaving it unset makes every
      // case here fail for a reason that is not the case's. It has its own tests.
      `LISTING_VERIFIED=${listingVerified} LISTING_MISSING='${listingMissing}' LISTING_UNEXPECTED='${listingUnexpected}'`,
      // The gate plan is deliberately NOT read by phase_verdict — see the test below.
      `COLLECTION_GATE_PLAN='${gatePlan}' COLLECTION_GATE_KEYS_ABSENT=GOOGLE_API_KEY`,
      // The version dimension is neutralised on purpose. With enforcement on by
      // default, leaving this unset makes it "unchecked" — fatal — so every case
      // below would fail for the version reason instead of its own, and the ones
      // that EXPECT a failure would pass for the wrong reason. The version states
      // have their own tests.
      `TARGET_VERSION_MATCH=yes`,
      // `set +e` because sourcing brought `set -e` with it, and a phase that returns
      // non-zero would abort this harness before it could report the code — which is
      // the very thing under test.
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    ].join("\n"),
  );
  const code = Number(r.stdout.match(/EXIT=(\d+)/)?.[1] ?? -1);
  return { code, stdout: r.stdout, stderr: r.stderr };
}

test("a clean run is green and exits 0", () => {
  const r = verdict({});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Green run/);
});

test("zero tests executed fails, and is named as an infrastructure abort", () => {
  // The one that would otherwise pass for the worst reason: an empty report renders
  // perfectly and reads as "nothing broke".
  const r = verdict({ empty: "true" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ZERO tests executed/);
  assert.match(r.stderr, /not a test failure/);
  // The cause travels with the verdict — triage that starts from "which test broke"
  // on an empty run spends its first hour in the wrong place.
  assert.match(r.stderr, /first error: a top-level error/);
});

test("a partial run fails, saying the totals are undercounted", () => {
  const r = verdict({ partial: "true" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /PARTIAL run/);
  assert.match(r.stderr, /UNDERCOUNTED/);
});

test("a missing shard blob fails, even with every test that ran passing", () => {
  const r = verdict({ complete: "false" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /INCOMPLETE report/);
});

test("a failing shard fails on its own", () => {
  const r = verdict({ failed: "1" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /failing test/);
});

test("empty outranks partial in the explanation, and both still fail", () => {
  // Both flags can be set at once; the message has to lead with the one that explains
  // the other, or the reader chases a shard that never got to run.
  const r = verdict({ empty: "true", partial: "true" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ZERO tests executed/);
  assert.doesNotMatch(r.stderr, /PARTIAL run/);
});

// --- listing completeness (#1812/#1818) --------------------------------------
//
// The gate three phases up says which suite this environment WOULD list. These say
// whether the listing then produced it: a spec generated at collection time leaves
// the partition with no skip, no error and no row in the report to be missing from
// (#1764), so nothing else in `phase_verdict` can see it.

test("a spec file absent from the listing fails the run and is NAMED", () => {
  const r = verdict({ listingMissing: '["llm-agents/provider-invalid-auth-error.spec.ts"]' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ABSENT from this run's listing/);
  assert.match(r.stderr, /provider-invalid-auth-error\.spec\.ts/);
  // A count would leave the reader diffing the matrix by hand, in a mechanism whose
  // whole claim is that it names the file.
  assert.match(r.stderr, /Not skipped, not red — absent/);
});

test("the listing verdict does NOT depend on the collection-gate plan", () => {
  // The first fix for this downgraded a missing file to a report on the `narrow`
  // plan, reasoning that REQUIRE_PROVIDER_KEYS=0 invites the operator to "accept the
  // narrower comparison". Measured, that killed the mechanism on the only lane it was
  // added for: the flag DEFAULTS to 0 and this VM has no GOOGLE_API_KEY on purpose,
  // so `narrow` is not an opt-in here — it is the lane's permanent state, and the
  // downgrade would have covered every cause, including the ones #1812 exists to
  // catch. It also had no motive: only GOOGLE absent loses ZERO files; it
  // takes all three blank to lose one.
  for (const gatePlan of ["", "complete", "narrow", "refuse", "banana"]) {
    const missing = verdict({ gatePlan, listingMissing: '["a/lost.spec.ts"]' });
    assert.equal(missing.code, 1, `missing under plan '${gatePlan}'`);
    assert.match(missing.stderr, /ABSENT from this run's listing/);
    assert.match(missing.stderr, /a\/lost\.spec\.ts/);
    const unverified = verdict({ gatePlan, listingVerified: "false" });
    assert.equal(unverified.code, 1, `unverified under plan '${gatePlan}'`);
  }
});

test("an unverifiable listing fails the run — UNKNOWN is not no", () => {
  // FAIL-CLOSED, the same reading the Actions gate uses, and the reason `phase_prep`
  // can afford to degrade instead of dying on a broken derivation.
  for (const listingVerified of ["", "false", "yes", "TRUE"]) {
    const r = verdict({ listingVerified });
    assert.equal(r.code, 1, `listing_verified=${listingVerified}`);
    assert.match(r.stderr, /could not verify that its listing contained/);
  }
});

test("a verified, complete listing says nothing at all", () => {
  const r = verdict({});
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.stderr, /listing/i);
});

test("a listed-but-undeclared file warns and does NOT fail", () => {
  // Coverage the run HAS and the predicate did not predict. Failing on it inverts the
  // trade; staying silent hides that the missing list is then a LOWER BOUND.
  const r = verdict({ listingUnexpected: '["factory.spec.ts"]' });
  assert.equal(r.code, 0);
  assert.match(r.stderr, /listed but not declared on disk/);
  assert.match(r.stderr, /lower bound/);
});

test("the listing verdict is its own axis, not an elif of the report chain", () => {
  // A file that never entered the matrix is a fact about this run's INPUT; the chain
  // above is about its output. On a day the report also broke, this is the only place
  // the gap is stated at all.
  const r = verdict({ empty: "true", listingMissing: '["gone.spec.ts"]' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ZERO tests executed/);
  assert.match(r.stderr, /gone\.spec\.ts/);
});

test("listing_verdict_from reads the partitioner's verdict, and answers nothing when it cannot", () => {
  const dir = makeTempDir("run-e2e-listing-");
  const matrix = join(dir, "matrix.json");
  const read = (json) => {
    if (json !== null) writeFileSync(matrix, json);
    const r = sourced(`listing_verdict_from ${JSON.stringify(matrix)}`);
    return Object.fromEntries(
      r.stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
  };

  assert.deepEqual(
    read('{"shard_total":2,"listing":{"verified":true,"missing":["a.spec.ts"],"unexpected":["b.spec.ts"]}}'),
    {
      LISTING_VERIFIED: "true",
      // JSON, the exact string the Actions lane publishes, so the two lanes' gates
      // read identically and their history rows are the same shape.
      LISTING_MISSING: '["a.spec.ts"]',
      LISTING_UNEXPECTED: '["b.spec.ts"]',
    },
  );
  assert.deepEqual(read('{"shard_total":2,"listing":{"verified":false,"reason":"x"}}'), {
    LISTING_VERIFIED: "false",
    LISTING_MISSING: "[]",
    LISTING_UNEXPECTED: "[]",
  });
  // A matrix with no block at all is not a clean listing.
  assert.equal(read('{"shard_total":2}').LISTING_VERIFIED, "false");

  // `verified` is compared to the literal `true`, never coerced: a shape change that
  // put a truthy non-boolean there must read as UNVERIFIED, not as checked.
  assert.equal(read('{"listing":{"verified":"true","missing":[]}}').LISTING_VERIFIED, "false");

  // Every way it can fail to answer yields NOTHING, which `phase_verdict` reads
  // fail-closed — and it must not take the run down with it, because `phase_prep`
  // deliberately survives a broken derivation.
  for (const broken of ["not json", '{"listing":', ""]) {
    assert.deepEqual(read(broken), {}, broken);
  }
  rmSync(matrix, { force: true });
  assert.deepEqual(read(null), {}, "an absent matrix");

  // ...and the `|| out=""` that makes that true is asserted DIRECTLY, not through a
  // command substitution: `x="$(f)"` masks a non-zero return, so the call site cannot
  // pin it. Without the guard a direct call exits the shell under `set -e`.
  const direct = sourced(`listing_verdict_from ${JSON.stringify(matrix)}; echo "REACHED=$?"`);
  assert.match(direct.stdout, /REACHED=0/, "an unreadable matrix must not abort the caller");
});

test("phase_prep passes the declaration to the partitioner and cannot die deriving it", () => {
  // `phase_prep`'s product is the matrix, and the audit runs last precisely so it
  // never costs the artefacts that make the day diagnosable — the asymmetry with the
  // collection gate, which DOES stop the run, is argued in the script.
  const src = readFileSync(SCRIPT, "utf8");
  // With areas, the declaration is narrowed to the run's own grep (STABLE_AREAS).
  assert.match(src, /scripts\/declared-stable-specs\.ts \$\{STABLE_AREAS:\+"--grep=\$STABLE_GREP"\} > "\$RUN_DIR\/declared-specs\.json"/);
  assert.match(src, /--declared "\$RUN_DIR\/declared-specs\.json"/);
  const prep = src.slice(src.indexOf("phase_prep() {"), src.indexOf("start_backend_for_shard() {"));
  assert.match(prep, /if ! npx ts-node scripts\/declared-stable-specs\.ts/);
  assert.match(prep, /listing_verdict_from "\$RUN_DIR\/matrix\.json"/);
  // The gate above it still stops the run; this must not have loosened that.
  assert.match(prep, /die "could not resolve the collection-gating provider keys/);
});

test("an unreadable report defaults to empty, not to green", () => {
  // check-run-integrity.mjs may write nothing at all (it failed, the file is absent).
  // The default has to be the pessimistic one: `${RUN_EMPTY:-true}`.
  const r = sourced(`unset RUN_EMPTY; TEST_JOB_FAILED=0; set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`);
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(r.stderr, /ZERO tests executed/);
});

test("gh_out reads plain and heredoc values, which the outage report needs", () => {
  const dir = makeTempDir("run-e2e-test-");
  const file = join(dir, "outputs.txt");
  writeFileSync(file, ["empty=false", "summary_md<<EOF_MD", "| shard | down |", "| 1 | 4s |", "EOF_MD", "partial=true"].join("\n") + "\n");
  const r = sourced(`gh_out ${JSON.stringify(file)} empty; echo; gh_out ${JSON.stringify(file)} summary_md; echo; gh_out ${JSON.stringify(file)} partial`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "false\n| shard | down |\n| 1 | 4s |\npartial=true".replace("partial=true", "true"));
  rmSync(dir, { recursive: true, force: true });
});

test("resolve_served_version survives a wedged shard, and prints ONLY the version", () => {
  // #1731: the Actions lane resolved this per shard into a matrix job output, where
  // GitHub guarantees only that the last matrix job to run overrides the value, over
  // an order it does not guarantee — so the row named whichever shard finished last.
  // (Its stronger claim, that a wedged shard's EMPTY answer erased three good ones,
  // is not demonstrated; scripts/lib/served-version.mjs is where that argument
  // lives, and this is the FIFTH copy of the sentence to be corrected, each time by
  // a fix that edited the copies its author remembered.) Both lanes now sweep,
  // through one reader. Here: shard 1 answered nothing.
  const dir = makeTempDir("run-e2e-version-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  writeFileSync(join(dir, "all-tokens/version-1.json"), "");
  writeFileSync(join(dir, "all-tokens/version-2.json"), JSON.stringify({ version: "1.13.0.dev16" }));
  const r = sourced(`RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=2; resolve_served_version`);
  assert.equal(r.status, 0, r.stderr);
  // Read through a command substitution, so anything else on stdout becomes part of
  // the version: the reader's report belongs on stderr.
  assert.equal(r.stdout.trim(), "1.13.0.dev16");
  assert.match(r.stderr, /shard 1: .*empty/);
  rmSync(dir, { recursive: true, force: true });
});

// Both filesystem-hostile cases below are decided by permission bits, which ROOT
// bypasses (CAP_DAC_OVERRIDE) — the test would then pass with the guards removed
// and go quiet about it. The PR lane's unit job runs as `runner`, not in a
// container, so this is live there; skipped rather than silently vacuous elsewhere.
const skipIfRoot = (t) =>
  process.getuid?.() === 0 ? (t.skip("root bypasses the permission bits this relies on"), true) : false;

test("resolve_served_version writes to no surface but the ones it owns", () => {
  // The unit lane SOURCES this file, and in Actions $GITHUB_STEP_SUMMARY is set for
  // every step — so without clearing it these tests appended nine "### Langflow
  // version … UNRESOLVED" blocks to the PR's own run summary, reading as a real
  // daily verdict. The reader's summary surface belongs to the merge job, not here.
  const dir = makeTempDir("run-e2e-version-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  const summary = join(dir, "step-summary.md");
  writeFileSync(summary, "");
  const r = sourced(
    `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=2; resolve_served_version`,
    { GITHUB_STEP_SUMMARY: summary },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(summary, "utf8"), "", "the VM path wrote to a run summary");
  // And the report still reached the log, so nothing was suppressed to achieve it.
  assert.match(r.stderr, /UNRESOLVED/);
  rmSync(dir, { recursive: true, force: true });
});

test("resolve_served_version cannot abort its caller when the run dir is unwritable", (t) => {
  // The caller reads it through a command substitution, so under `set -e` a failing
  // `mkdir` or truncate would make the assignment non-zero and take phase_merge with
  // it — the run's verdict and publish lost for a diagnostic. Called DIRECTLY here,
  // because bash 3.2 does not inherit errexit INTO a command substitution, so a
  // failure in the middle of the function is invisible through `$(…)` on this
  // machine while the VM's bash 5 acts on it. (It does propagate the substitution's
  // final STATUS — measured, `set -e; V="$(f)"` with `f` returning 3 exits 3 — so
  // the sibling test's `gh_out` case would reproduce either way. The rationale was
  // carried onto that test from here, where it is the true one.)
  if (skipIfRoot(t)) return;
  const dir = makeTempDir("run-e2e-version-");
  const readOnly = join(dir, "ro");
  mkdirSync(readOnly, { recursive: true });
  chmodSync(readOnly, 0o500);
  const r = sourced(
    `set -e; RUN_DIR=${JSON.stringify(readOnly)}; resolve_served_version; echo "REACHED=$?"`,
  );
  assert.match(r.stdout, /REACHED=0/, "an unwritable run dir aborted the caller");
  chmodSync(readOnly, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

test("resolve_served_version cannot abort its caller when the output file cannot be READ", (t) => {
  // Reproduces through `$(…)` too, unlike its sibling above: `gh_out` is the LAST
  // command, so its status is the substitution's final status, which bash 3.2 does
  // propagate. Called directly anyway, to assert the function's own contract.
  // The residual the first fix missed, and the reason the guard is now on every
  // command: `gh_out`'s own guard is `[ -f … ] || return 0`, i.e. existence only,
  // and its `node -e` then reads the file. An output file that exists and cannot be
  // read throws EACCES — and `gh_out` is the function's LAST command, so that
  // becomes the function's status and the caller's.
  if (skipIfRoot(t)) return;
  const dir = makeTempDir("run-e2e-version-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  writeFileSync(join(dir, "all-tokens/version-1.json"), JSON.stringify({ version: "1.13.0.dev16" }));
  const out = join(dir, "logs", "served-version.out");
  writeFileSync(out, "");
  chmodSync(out, 0o000);
  const r = sourced(
    `set -e; RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1; resolve_served_version; echo "REACHED=$?"`,
  );
  assert.match(r.stdout, /REACHED=0/, "an unreadable output file aborted the caller");
  chmodSync(out, 0o600);
  rmSync(dir, { recursive: true, force: true });
});

test("resolve_served_version returns EMPTY when no shard answered, and says which", () => {
  // The row then carries null, which compare-lane-verdicts.mjs reports as
  // `version parity UNVERIFIED` — honest degradation. What must never happen is a
  // null nobody can attribute (#1012), so the reason is on the run log.
  const dir = makeTempDir("run-e2e-version-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  const r = sourced(`RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=2; resolve_served_version`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "");
  assert.match(r.stderr, /UNRESOLVED/);
  assert.match(r.stderr, /shard 2: no file/);
  rmSync(dir, { recursive: true, force: true });
});

test("the publish switches are OFF by default, all three of them", () => {
  // Not a preference: while both dailies run, only the Actions one has consequence.
  // A second issue or a second Slack message for one day's verdict is worse than
  // none, and this is where that decision is enforced.
  const r = sourced(`echo "$CREATE_ISSUE $NOTIFY_SLACK $POST_QA_PLATFORM"`);
  assert.equal(r.stdout.trim(), "0 0 0");
});

test("the lane can confirm a clean day too, and only where it was asked for (#1981)", () => {
  // Why it exists: the Actions lane has a run list, and the VM lane has systemd and a
  // log file behind a VPN. On 2026-09-22 that lane finished green at 04:18 and said
  // nothing, so "it ran" and "nobody is looking" were the same silence for four hours.
  //
  // Why it is OFF by default: everywhere else the silence already means something, and
  // a daily message nobody needs is how a channel learns to skip this one.
  const sh = readFileSync(SCRIPT, "utf8");
  assert.match(sh, /^NOTIFY_SLACK_ALWAYS="\$\{NOTIFY_SLACK_ALWAYS:-0\}"$/m, "the knob is not off by default");
  assert.equal(sourced(`echo "$NOTIFY_SLACK_ALWAYS"`).stdout.trim(), "0");

  const start = sh.indexOf('if [ "$NOTIFY_SLACK" = "1" ]', sh.indexOf('log "Notifying Slack"') - 400);
  assert.ok(start >= 0, "could not find the notification block");
  const cond = sh.slice(start, sh.indexOf('log "Notifying Slack"', start));

  // NOTIFY_SLACK stays the master switch: the new knob chooses WHICH days speak, never
  // whether the lane speaks at all. Setting it alone must post nothing, or a lane that
  // deliberately has no channel gets one by accident.
  assert.ok(
    cond.trimStart().startsWith('if [ "$NOTIFY_SLACK" = "1" ] && [ "$EVENT_NAME" = "schedule" ]'),
    "the always-knob outranks the switch that says this lane talks to Slack at all",
  );
  assert.match(cond, /\|\| \[ "\$NOTIFY_SLACK_ALWAYS" = "1" \]/, "a green day still never reaches the notifier");

  // And it is passed on rather than acted on here: the notifier keeps its own refusal,
  // so a caller cannot announce a verdict the report does not support (#1012).
  const block = sh.slice(start, sh.indexOf("notify-slack.mjs", start));
  assert.match(block, /SLACK_ANNOUNCE_GREEN="\$NOTIFY_SLACK_ALWAYS"/, "the notifier is never told to announce it");

  // And the runner's OWN verdict travels with it. A shard whose subshell dies leaves a
  // merged report that is neither empty nor partial and lists no failure — it reads
  // like a green day — while this script exits 1 over the missing blob and opens the
  // umbrella. Without this the two views contradict each other in the same channel.
  assert.match(block, /TEST_JOB_FAILED="\$TEST_JOB_FAILED"/, "the notifier cannot tell a clean report from a clean run");
});

test("the only write back to the repository is the @stable removal, behind its guard", () => {
  // This pin used to read "absent, not merely switched off", and it was right until
  // the cut of 2026-09-20 (#1943): the fourth switch was COMMIT_HISTORY, gating an
  // append that committed nothing, so the series this lane has to keep was held back
  // by a decision belonging to a later etapa. That stays absent. What changed is that
  // the verdict moved here, and with it the ONE write this lane is supposed to make —
  // taking `@stable` off a spec it found hard-failing (#1945). So the invariant is no
  // longer "no writes"; it is "exactly one write path, and every line of it inside
  // it".
  //
  // Two kinds of line are dropped before matching, and WHICH two is the whole
  // difficulty here.
  //
  // Comments, for the reason #1716 paid for: a comment that merely SPELLS the thing
  // under test fails a correct file, and the paragraph explaining why COMMIT_HISTORY
  // was removed is exactly such a comment.
  //
  // And lines that only EMIT A MESSAGE, because `warn "git -C <clone> checkout … #
  // cycle parity, not the commit"` is this script asking a human to move a clone, not
  // this script writing to a repository — measured, it is the ONLY line in the file
  // the widened pattern hits.
  //
  // What was here first, and was wrong: stripping the insides of every double-quoted
  // string. In this file a double-quoted string is very often code that RUNS —
  // `target_ssh "…"` is the dominant idiom, and `eval "git -C … add -A && … commit"`
  // sailed past the pin with the whole suite green. That trade bought one spelling
  // (`git -C`) and sold a closer one, on the axis this script actually uses to reach
  // the far side of an ssh.
  //
  // The residual, named rather than hidden: a line that BEGINS with an emitter and
  // then also invokes git (`echo x; git push`) is exempt. Nothing here is shaped that
  // way, and the alternative re-opens the hole above.
  const EMITS_ONLY = /^(warn|info|die|err|echo|printf)\b/;
  const lines = readFileSync(SCRIPT, "utf8").split("\n");

  // The sanctioned regions, found by name rather than by line number so they move with
  // the file: everything from a function header to its closing brace in column 0. Two
  // since #2164: the removal, and the history rows the Actions daily used to commit.
  const region = (name) => {
    const open = lines.findIndex((l) => l.startsWith(`${name}() {`));
    assert.ok(open >= 0, `the sanctioned write path ${name} is gone; this pin is now vacuous`);
    const close = lines.findIndex((l, i) => i > open && l === "}");
    assert.ok(close > open, `${name} has no closing brace in column 0`);
    return [open, close];
  };
  const regions = [region("auto_remove_commit"), region("history_to_source_body")];

  const offending = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !line.trim().startsWith("#"))
    .filter(({ line }) => !EMITS_ONLY.test(line.trim().replace(/^\|\|\s*/, "")))
    // `git\s+(commit|…)` missed every spelling with a flag in between, and `git -C` is
    // not exotic here — it is how a script that operates on a clone BY PATH is
    // written. `git -C "$REPO_DIR" add -A` passed the old pattern untouched.
    .filter(({ line }) => /\bgit\b[^\n]*\b(commit|push|add)\b/.test(line))
    .filter(({ index }) => regions.every(([open, close]) => index < open || index > close))
    .map(({ line }) => line);
  assert.deepEqual(offending, [], "a write to the repository escaped the two sanctioned paths");

  // And the one path is reachable only through the switch and only on a reported
  // removal — a write that runs on a green day would be the same defect as a second
  // umbrella, arriving from the other side.
  const sh = lines.join("\n");
  const caller = sh.slice(sh.indexOf("auto_remove_stable() {"), sh.indexOf("auto_remove_commit() {"));
  assert.match(caller, /\[ "\$AUTO_REMOVE" = "1" \] \|\| return 0/, "the write path is not behind the switch");
  assert.match(caller, /\[ "\$TEST_JOB_FAILED" = "1" \] \|\| return 0/, "a green day can reach the write path");
  assert.match(caller, /\[ "\$AUTO_REMOVE_STATUS" = "removed" \] \|\| return 0/, "nothing removed still commits");
  assert.equal(
    (sh.match(/^\s*auto_remove_commit /gm) || []).length,
    1,
    "auto_remove_commit has more than one caller, so the guards above are not the only door",
  );

  // The history path has the same shape: one caller, and behind its own switch.
  assert.equal((sh.match(/^\s*history_to_source(?:_body)? /gm) || []).length, 2,
    "history_to_source_body is called from history_to_source only, and that from phase_publish only");
  const body = sh.slice(sh.indexOf("history_to_source_body() {"));
  assert.match(body, /\[ "\$HISTORY_TO_SOURCE" = "1" \] \|\| return 0/, "the history write is not behind its switch");

  // Against the code, not the file: the header paragraph explaining why the switch
  // was removed spells it, and that comment is correct — #1716 again.
  const codeOnly = lines.filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(codeOnly, /COMMIT_HISTORY/, "the switch is gone, not renamed");
});

// daily-stable.yml's Langflow service environment, read once. The reader strips
// full-line comments for the reason watch-tokens.test.mjs already paid for at #1300 —
// a `#` line merely SPELLING a value both masks a real setting and fails a CORRECT
// workflow — and scopes the read to the SERVICE block, so the LANGFLOW_IMAGE and
// LANGFLOW_VERSION that later jobs set as step env cannot read as gaps in this lane.
const DECLARED = readServiceEnv(readFileSync(join(REPO_ROOT, ".github/workflows/daily-stable.yml"), "utf8"));

// The variables this script is the declared carrier for. DERIVED from the
// classification rather than listed here as well: a variable added there and given no
// default in the script would otherwise be pinned by nothing, which is the gap the
// classification exists to close.
const MIRRORED = Object.entries(CLASSIFICATION)
  .filter(([, entry]) => entry.carrier === "orchestrator" && entry.sameValue !== false)
  .map(([name]) => name);

// `sourced()` forwards process.env, so an exported LANGFLOW_* — on the VM, or in the
// shell of whoever was debugging #1714 — would answer for the default and let these
// tests pass with the line deleted. `:-` treats empty as unset, so blanking measures
// the default itself.
const BLANKED = Object.fromEntries(MIRRORED.map((name) => [name, ""]));

test("this lane mirrors the workflow's own values, read out of the workflow", () => {
  // What this pins cost nine @stable tests on 2026-09-04: the VM lane came back red
  // while the same day's Actions daily was green, because all three starters keep
  // tracing OFF and daily-stable.yml runs it ON (#1714). A literal here would drift
  // the moment the workflow changed, so every expectation is READ from the workflow,
  // never copied — and the loop is over the classification, so the next variable to be
  // mirrored is covered by this test on the day it is classified.
  assert.ok(MIRRORED.length >= 4, `expected the lane to mirror several variables, found ${MIRRORED.length}`);

  for (const name of MIRRORED) {
    const raw = DECLARED.get(name);
    assert.ok(raw !== undefined, `${name} is mirrored here, but daily-stable.yml's service does not set it`);

    // Evaluated rather than string-compared, for the day a value becomes an expression
    // — it already is one on pr-validation.yml. An expression this cannot evaluate
    // fails deliberately: a guard that cannot read the value is a guard that is not
    // checking it (#1226).
    let declared;
    try {
      declared = evaluateWorkflowValue(raw, {});
    } catch (err) {
      assert.fail(`cannot evaluate daily-stable.yml's ${name}, so it is unverified — ${err.message}`);
    }

    // Delimited, because an empty value and a value this failed to read are otherwise
    // the same empty string.
    const r = sourced(`printf '<<%s>>' "$${name}"`, BLANKED);
    const got = r.stdout.match(/<<([\s\S]*)>>/)?.[1];
    assert.equal(got, declared, `this lane has to run ${name} the way daily-stable.yml does`);
  }
});

test("a tracing value that is neither true nor false stops the run", () => {
  // The flag reads anything that is not "true" as false, so `0` or `FALSE` would mean
  // tracing OFF while looking deliberate — #1714's failure class, arriving through the
  // caller instead of the file.
  const r = sourced(`echo unreachable`, { LANGFLOW_DEACTIVATE_TRACING: "0" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /must be exactly 'true' or 'false'/);
});

test("a custom-components value that is neither true nor false stops the run", () => {
  // Same reader, same class: `0` here would disable the feature while reading as a
  // deliberate setting, and the custom-component specs would fail against a disabled
  // surface rather than exercise it.
  const r = sourced(`echo unreachable`, { LANGFLOW_ALLOW_CUSTOM_COMPONENTS: "0" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LANGFLOW_ALLOW_CUSTOM_COMPONENTS must be exactly 'true' or 'false'/);
});

test("a worker timeout that is not a positive integer stops the run", () => {
  // gunicorn hands this to a watchdog. A non-numeric value is not a slow ceiling, it
  // is no ceiling — and #1048's whole point is bounding what one wedge costs.
  //
  // The empty string is NOT in this list, and both reviewers caught it there: the
  // first version wrote `bad || "x"`, which substituted "x" for it, so the empty case
  // was never sent while a failure would have printed `LANGFLOW_WORKER_TIMEOUT=""`
  // about a value it did not test. It also cannot belong here — `:-` treats empty as
  // unset, so empty legitimately takes the default. That is the test below.
  for (const bad of ["abc", "12s", "-5", "0", "1 2"]) {
    const r = sourced(`echo unreachable`, { LANGFLOW_WORKER_TIMEOUT: bad });
    assert.notEqual(r.status, 0, `LANGFLOW_WORKER_TIMEOUT=${JSON.stringify(bad)} should have been refused`);
    assert.match(r.stderr, /LANGFLOW_WORKER_TIMEOUT must be/);
  }
});

test("an empty override is an absent one, for every mirrored variable", () => {
  // The property the dead case was hiding, and it is worth pinning in its own right:
  // `${VAR:-default}` treats empty as unset, so a wrapper that exports a mirrored name
  // and leaves it blank gets the workflow's value rather than an empty one handed to
  // the server. It is also what makes every other test in this file honest, since they
  // all blank the environment to measure the defaults.
  for (const name of MIRRORED) {
    const raw = DECLARED.get(name);
    const r = sourced(`printf '<<%s>>' "$${name}"`, { ...BLANKED, [name]: "" });
    assert.equal(r.stdout.match(/<<([\s\S]*)>>/)?.[1], evaluateWorkflowValue(raw, {}), `${name} empty should take the default`);
  }
});

test("pragmas that are not a JSON object stop the run", () => {
  // Langflow falls back to its own defaults on a value it cannot parse, without saying
  // so — which is this variable's own failure mode (a silent loss of foreign_keys)
  // arriving through the caller.
  for (const bad of ["{oops", '["foreign_keys"]', '"ON"']) {
    const r = sourced(`echo unreachable`, { LANGFLOW_SQLITE_PRAGMAS: bad });
    assert.notEqual(r.status, 0, `LANGFLOW_SQLITE_PRAGMAS=${bad} should have been refused`);
    assert.match(r.stderr, /LANGFLOW_SQLITE_PRAGMAS/);
  }
});

test("the mirrored values cross the ssh boundary, which a default alone does not", () => {
  // The failure mode this catches LOOKS fixed: the values are set here, the shell that
  // runs the starter is on the other machine, and it inherits nothing from this one.
  // A variable that never crosses is a variable that never applied.
  // #1931 composed the launch environment in one function, and both launch paths —
  // ssh for a remote target, plain bash for a local one — send that same string. So
  // the tie is asserted on what they send, and on what the composer puts in it.
  for (const needle of ["bash -s; sleep 86400", 'run_on_target_locally "$launch_env bash -s"']) {
    const line = readFileSync(SCRIPT, "utf8")
      .split("\n")
      .find((l) => l.includes(needle));
    assert.ok(line, `could not find the launch path containing: ${needle}`);
    assert.match(line, /\$launch_env/);
  }
  const composed = sourced(`backend_launch_env 7860`, { ...BLANKED, STAMP_REQUIRED: "0" });
  assert.equal(composed.status, 0, composed.stderr);
  for (const name of MIRRORED) {
    assert.match(composed.stdout, new RegExp(`(^|\\s)${name}=`), `${name} is not in the launch environment`);
  }

  // And what that composer would actually produce, rather than the fact that it is
  // called: a variable dropped from the function is invisible to the line above.
  const r = sourced(`mirrored_target_env`, BLANKED);
  for (const name of MIRRORED) {
    assert.match(r.stdout, new RegExp(`(^|\\s)${name}=`), `${name} never reaches the target's shell`);
  }
});

test("the target's run command crosses on every run, and the sync command never crosses", () => {
  // A measured need rather than a knob for its own sake: on 2026-09-10 the PUBLISHED
  // distribution served the traces family with tracing ON — 23 of 23, no gunicorn
  // WORKER TIMEOUT — where the source clone wedges under the same selection on the same
  // machine (7, 8 and 9 failures across the three attribution runs of #1720).
  // The composer moved into backend_launch_env in #1931; the property is unchanged —
  // the run command reaches the shell that starts the backend.
  const carried = sourced(`backend_launch_env 7860`, {
    LANGFLOW_SRC_RUN_CMD: "/venv/bin/langflow run",
    LANGFLOW_SRC_FRONTEND_DIR: "/venv/frontend",
    STAMP_REQUIRED: "0",
  });
  assert.equal(carried.status, 0, carried.stderr);
  assert.match(carried.stdout, /LANGFLOW_SRC_RUN_CMD=/);

  // And it reaches the run's EARLY log, not only its metadata. The preflight line
  // exists because a run that dies in prep or in a shard never reaches phase_merge, and
  // that is the run whose record matters most — a wrong run command is a backend that
  // never answers, which arrives as a shard timeout with nothing naming the cause.
  const preflight = readFileSync(SCRIPT, "utf8")
    .split("\n")
    .find((l) => l.includes('info "target env:'));
  assert.ok(preflight, "could not find the preflight line that records the target's environment");
  assert.match(preflight, /\$\(target_cmd_env\)/, "the run command must be readable before phase_merge");

  // Unconditional, EMPTY INCLUDED, and that is the property the metadata field rests
  // on: a value that crosses only sometimes cannot be recorded as the one in force.
  // Turning this back into a conditional makes langflow_target_run_cmd a guess, so it
  // is pinned here and not only where the field is written.
  const unset = sourced(`(unset LANGFLOW_SRC_RUN_CMD LANGFLOW_SRC_FRONTEND_DIR; target_cmd_env)`);
  assert.equal(unset.status, 0, unset.stderr);
  assert.match(unset.stdout, /(^|\s)LANGFLOW_SRC_RUN_CMD=/, "an unset command still has to cross, as empty");

  // The frontend directory travels with the command, because without it the command
  // cannot reach the state it was added for: the starter refuses a clone with no built
  // UI, and it looks for those assets under the CLONE, while a published distribution
  // ships its own inside the package. Naming what serves and not naming the assets it
  // serves would be half a knob.
  assert.match(unset.stdout, /(^|\s)LANGFLOW_SRC_FRONTEND_DIR=/, "the frontend dir has to cross too");
  const fe = sourced(`target_cmd_env`, {
    LANGFLOW_SRC_RUN_CMD: "/root/venv-dev8/bin/langflow run",
    LANGFLOW_SRC_FRONTEND_DIR: "/root/venv-dev8/lib/python3.14/site-packages/langflow/frontend",
  });
  assert.match(fe.stdout, /LANGFLOW_SRC_FRONTEND_DIR='?\/root\/venv-dev8/, "and carry the value it was given");

  // The sync command is a deliberate NON-feature. The starter reads it as
  // `${VAR-default}`, so empty-but-SET means "skip `uv sync --frozen` entirely", and a
  // workflow `env:` block cannot express "unset" — an absent input arrives as
  // empty-but-set. Forwarding it would put a silent skip of the dependency
  // reconciliation one typo away.
  for (const env of [{}, { LANGFLOW_SRC_SYNC_CMD: "" }, { LANGFLOW_SRC_SYNC_CMD: "uv sync --frozen --offline" }]) {
    const r = sourced(`target_cmd_env`, env);
    assert.doesNotMatch(r.stdout, /LANGFLOW_SRC_SYNC_CMD/, `sync must not cross: ${JSON.stringify(env)}`);
  }

  // Read back on the far side rather than string-matched here. The ordinary value
  // carries a space (`…/bin/langflow run`), so the quoting is load-bearing from the
  // first use. Only the ARGUMENT separator is supported, and deliberately so: the
  // starter launches `${RUN_CMD}` unquoted, so `cmd arg` splits into words — a path
  // that itself contains a space could never serve, whatever this test proved.
  const cmd = "/opt/venv/bin/langflow run --extra 'a b'";
  const round = sourced(
    [
      `remote="$(target_cmd_env)bash -s"`,
      `printf '%s\\n' 'printf "%s" "$LANGFLOW_SRC_RUN_CMD"' | env -u LANGFLOW_SRC_RUN_CMD bash -c "$remote"`,
    ].join("\n"),
    { LANGFLOW_SRC_RUN_CMD: cmd },
  );
  assert.equal(round.status, 0, round.stderr);
  assert.equal(round.stdout, cmd, "the far side must READ the command back, quoting included");

  // The trailing space is part of the contract, because the caller concatenates. Drop
  // it and the assignment glues onto the next one, producing a single corrupt
  // assignment out of two — a failure that reaches the operator as "the backend did not
  // answer", which is the wrong message for the right reason.
  const glued = sourced(
    [
      `remote="$(target_cmd_env)LANGFLOW_PORT=7999 bash -s"`,
      `printf '%s\\n' 'printf "%s" "$LANGFLOW_PORT"' | env -u LANGFLOW_PORT bash -c "$remote"`,
    ].join("\n"),
    { LANGFLOW_SRC_RUN_CMD: "/opt/venv/bin/langflow run" },
  );
  assert.equal(glued.status, 0, glued.stderr);
  assert.equal(glued.stdout, "7999", "the assignment that follows has to survive");
});

test("a run command set against the default switches is warned about, in the phase that can still act", () => {
  // Both collisions are silent and neither names itself as the cause. PREPARE_TARGET=1
  // rebuilds the clone that is not going to serve, and then run-metadata.json carries a
  // prepared sha describing a tree nobody ran. REQUIRE_TARGET_VERSION=1 compares the
  // LIVE instance's version against upstream's nightly resolution, which moves daily,
  // so a pinned distribution fails the verdict on a difference the operator introduced
  // — with a message about authoritative version checks.
  const cmd = "/root/venv-dev8/bin/langflow run";

  const both = sourced(`PREPARE_TARGET=1 REQUIRE_TARGET_VERSION=1 LANGFLOW_SRC_RUN_CMD="${cmd}" warn_target_cmd_conflicts`);
  assert.equal(both.status, 0, both.stderr);
  assert.match(both.stderr, /PREPARE_TARGET=0/, "the warning has to name the switch that stops the rebuild");
  assert.match(both.stderr, /REQUIRE_TARGET_VERSION=1/, "and the one that fails the verdict");

  // Silent when the caller has already dealt with both — a warning that fires anyway is
  // a warning nobody reads.
  const handled = sourced(`PREPARE_TARGET=0 REQUIRE_TARGET_VERSION=0 LANGFLOW_SRC_RUN_CMD="${cmd}" warn_target_cmd_conflicts`);
  assert.equal(handled.status, 0, handled.stderr);
  assert.doesNotMatch(handled.stderr, /LANGFLOW_SRC_RUN_CMD is set/);

  // And silent on the default path, which is how this script runs every weekday: no
  // run command, nothing to warn about, whatever the other two switches say.
  const none = sourced(`(unset LANGFLOW_SRC_RUN_CMD; PREPARE_TARGET=1 REQUIRE_TARGET_VERSION=1 warn_target_cmd_conflicts)`);
  assert.equal(none.status, 0, none.stderr);
  assert.doesNotMatch(none.stderr, /LANGFLOW_SRC_RUN_CMD is set/);

  // Wired into the phase, not merely defined: a guard nothing calls is a guard that
  // does not exist.
  const body = readFileSync(SCRIPT, "utf8");
  assert.match(body, /^\s+warn_target_cmd_conflicts$/m, "phase_preflight has to call it");
});

test("the remote quoting survives a value carrying a quote, which no current value does", () => {
  // The branch none of today's values reach, and therefore the one that will be wrong
  // when it is first needed — the day someone overrides a mirrored variable from the
  // qa wrapper. The first implementation was wrong here and passed every other test in
  // this file: `${1//\\'/…}` eats its backslashes twice inside double quotes and
  // produced a string that did not parse.
  const hostile = `it's {"a": "b"} and $x`;
  // Handed over through the ENVIRONMENT, not spelled into the body: a double-quoted
  // literal would let this shell expand the `$x` before shq ever saw it, and the test
  // would then be quoting a string it had already flattened.
  const r = sourced(
    [
      `q="$(shq "$HOSTILE")"`,
      `printf '%s\\n' 'printf "%s" "$X"' | env -u X bash -c "X=$q bash -s"`,
    ].join("\n"),
    { HOSTILE: hostile },
  );
  assert.equal(r.status, 0, r.stderr);
  // Not just "it parsed": `$x` must arrive unexpanded, which is the other half of what
  // quoting is for here.
  assert.equal(r.stdout, hostile);
});

test("a mirrored value survives the shell on the far side, spaces and quotes included", () => {
  // ssh joins its arguments and hands ONE string to a shell over there, so anything
  // unquoted is re-split on arrival. Every mirrored value used to be a bare word and
  // survived that by luck; LANGFLOW_SQLITE_PRAGMAS is a JSON object, and unquoted it
  // sets the variable to `{"synchronous":` and feeds five loose words to `bash -s`.
  //
  // `bash -c "$remote"` is the far side: same concatenated string, same re-split.
  //
  // Every mirrored name is UNSET for it, and that is the load-bearing half. ssh
  // forwards no environment, so the only way a value can arrive there is inside the
  // command string — while this test's own shell holds all of them, exported by the
  // harness. Without the `env -u` the far side would read them by inheritance and the
  // test would pass with the composer emptied, which is the exact failure the test
  // above exists for, reintroduced one layer down. Measured: dropping the pragmas from
  // the composer left this assertion green until the unsets were added.
  const unset = MIRRORED.map((name) => `-u ${name}`).join(" ");
  const r = sourced(
    [
      `remote="$(mirrored_target_env)LANGFLOW_PORT=7999 bash -s"`,
      `printf '%s\\n' 'printf "%s" "$LANGFLOW_SQLITE_PRAGMAS"' | env ${unset} bash -c "$remote"`,
    ].join("\n"),
    BLANKED,
  );
  assert.equal(r.status, 0, r.stderr);
  // Parsed, not string-matched: the property is that the far side can still READ it.
  const pragmas = JSON.parse(r.stdout);
  assert.equal(
    pragmas.foreign_keys,
    "ON",
    "the pragmas arrived unreadable, so the cascade class silently stops being compared",
  );
});

test("the version check is on by default, and so is enforcing it", () => {
  // Enforcement waited for two things, and both arrived on 2026-09-03: the run now
  // places the clone itself, so a mismatch is no longer somebody forgetting to move
  // it; and a smoked source instance at v1.13.0.dev1 reports `1.13.0.dev1`, the exact
  // string the published-image strategy expects — so the gate cannot fail a correctly
  // placed clone over a formatting difference.
  const r = sourced(`echo "$CHECK_TARGET_VERSION $REQUIRE_TARGET_VERSION"`);
  assert.equal(r.stdout.trim(), "1 1");
});

test("by default, a version mismatch now fails the run", () => {
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
      `TARGET_VERSION_MATCH=no TARGET_VERSION_REASON="expected 1.13.0.dev1, served 1.12.0"\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
});

test("the run moves the clone by default, and demands the stamp because of it", () => {
  // The second half of step 16. Detection alone left the operator to move the clone,
  // and a lane that depends on someone remembering is a lane that reports changelog
  // as environment difference on the day they forget.
  const r = sourced(`echo "$PREPARE_TARGET $PREPARE_TARGET_SKIP_BUILD $STAMP_REQUIRED"`);
  assert.equal(r.stdout.trim(), "1 0 1");
});

test("the stamp is demanded only when this run is what wrote it", () => {
  // Both exceptions are deliberate. With preparation off, or with the build skipped,
  // no stamp exists and refusing over its absence would break the hand-driven path
  // that has to keep working while this is adopted.
  assert.equal(sourced(`echo "$STAMP_REQUIRED"`, { PREPARE_TARGET: "0" }).stdout.trim(), "0");
  assert.equal(sourced(`echo "$STAMP_REQUIRED"`, { PREPARE_TARGET_SKIP_BUILD: "1" }).stdout.trim(), "0");
});

// The decision that says whether this run places the clone. Behavioural rather than a
// regex over the file: phase_preflight around it fetches, curls and runs `npm ci`, so
// a spelling guard was the only reachable alternative and #1226 established that such
// a guard passes the mutations it exists to catch.
const plan = (env) => sourced(`echo "$(target_preparation_plan)"`, env).stdout.trim();

test("a resolved commit is what makes this run place the clone", () => {
  assert.equal(plan({ TARGET_EXPECTED_SHA: "a".repeat(40), TARGET_EXPECTED_VERSION: "1.13.0.dev1" }), "prepare");
  assert.equal(plan({ PREPARE_TARGET: "0", TARGET_EXPECTED_SHA: "a".repeat(40) }), "off");
  // Placement obeys a resolution. Turning the resolution off turns placement off with
  // it, and says so as configuration rather than warning about an absent answer nobody
  // asked for.
  assert.equal(plan({ CHECK_TARGET_VERSION: "0" }), "off");
});

test("a resolved VERSION with no commit does not place the clone, and does not kill the run", () => {
  // The regression this guards. resolve-target-version.mjs returns ok:true with an
  // EMPTY sha in two routine states — the github ref listing unreachable or partial,
  // and the nightly tag deleted and not yet recreated, which upstream does routinely —
  // while still reporting `ref: v1.13.0.dev1`. Gating on `sha || ref` passed on the
  // ref, handed the preparer a tag name the resolver had just failed to find, and the
  // preparer correctly refused: `die "target preparation failed"` in phase_preflight,
  // upstream of phase_publish, so zero tests AND no report. The version gate at the end
  // produces the same red with the evidence attached, which is why this must skip.
  assert.equal(plan({ TARGET_EXPECTED_VERSION: "1.13.0.dev1", TARGET_EXPECTED_REF: "v1.13.0.dev1", TARGET_EXPECTED_SHA: "" }), "skip-no-commit");
  // And "nothing resolved at all" stays a distinct answer: it sends the reader to the
  // resolver rather than to the ref listing.
  assert.equal(plan({}), "skip-unresolved");
});

test("the stamp is demanded only by a run that actually wrote one", () => {
  // Derived from what preparation DID, not from the configuration. The two diverge on
  // the skip paths, and demanding the stamp there fails the START with "no build stamp"
  // over a cause that belonged to the resolver — sending the operator to the wrong
  // machine, on a day the run could still have produced its comparison.
  const demand = (arg, env = {}) => sourced(`stamp_demand_for_plan ${arg}`, env).stdout.trim();
  assert.equal(demand("prepare"), "1");
  assert.equal(demand("prepare", { PREPARE_TARGET_SKIP_BUILD: "1" }), "0");
  for (const p of ["skip-no-commit", "skip-unresolved", "off"]) assert.equal(demand(p), "0", p);
});

test("preparation is driven by the resolved COMMIT, and its failure stops the run", () => {
  const text = readFileSync(SCRIPT, "utf8");
  // The commit, not the branch or the tag name: upstream recreates nightly tag names,
  // so the tag-name lookup that produces the sha can point somewhere new — and when it
  // finds nothing the resolver reports an empty sha rather than a wrong one.
  assert.match(text, /TARGET_SHA=\$\{TARGET_EXPECTED_SHA\}/);
  assert.match(text, /prepare-target-source\.sh/);
  assert.match(text, /LANGFLOW_REQUIRE_BUILD_STAMP=\$STAMP_REQUIRED/);
  // A stray untracked file on a shared VM must not cost the placement its only escape
  // hatch being PREPARE_TARGET=0, which switches the whole thing off.
  assert.match(text, /PREPARE_ALLOW_DIRTY=\$\{PREPARE_TARGET_ALLOW_DIRTY\}/);

  const block = text.match(/# --- Obey the resolution[\s\S]*?\n  log "Installing dependencies/)?.[0];
  assert.ok(block, "the preparation block is not where this test expects it");
  // A placement that was ATTEMPTED and failed must not continue: its verdict would be
  // about a different product, and that is worth less than no verdict.
  assert.match(block, /die "target preparation failed"/);
  // The preparer's own summary is filed before that die, so the log the operator is
  // pointed at has no path on which it is silently short (Copilot, PR #1701).
  const failurePath = block.indexOf('die "target preparation failed"');
  assert.ok(
    block.lastIndexOf('>> "$prep_log"', failurePath) > block.indexOf("prep_out=\"$(target_ssh"),
    "prep_out must be appended to the log before the failure path exits",
  );
  assert.doesNotMatch(block, /\|\| true/, "the preparation must not be allowed to fail silently");

  // And what it did is recorded, because nobody recovers it afterwards.
  assert.match(text, /langflow_prepared_sha/);
  assert.match(text, /langflow_prepare_seconds/);
});

test("with enforcement off, a version mismatch does not fail the run on its own", () => {
  // The diagnosing path: pointed at a deliberately mismatched target, the run still
  // produces its verdict and says what differed.
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
      `TARGET_VERSION_MATCH=no TARGET_VERSION_REASON="expected 1.13.0.dev1, served 1.12.0"\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    { REQUIRE_TARGET_VERSION: "0" },
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 0);
});

test("REQUIRE_TARGET_VERSION=1 makes an AUTHORITATIVE mismatch fatal, naming what it costs", () => {
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
      `TARGET_VERSION_MATCH=no TARGET_RESOLUTION=published-image TARGET_VERSION_REASON="expected 1.13.0.dev1, served 1.12.0"\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    { REQUIRE_TARGET_VERSION: "1" },
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(r.stderr, /wrong Langflow/);
  // The reason a reader needs: not "versions differ" but what a comparison between
  // different products actually produces.
  assert.match(r.stderr, /describes the changelog, not the environments/);
});

test("a mismatch the REGISTRY did not establish still fails, but claims less", () => {
  // Chain the two failure modes: a registry blip drops the resolution to the git refs,
  // those legitimately run ahead of the published image, and the comparison then
  // reports a difference that may not exist between the lanes. It still fails under
  // REQUIRE — an expectation that cannot be trusted is not a guarantee — but asserting
  // "the target served the wrong Langflow" would assert what the source cannot support.
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
      `TARGET_VERSION_MATCH=no TARGET_RESOLUTION=nightly-tag TARGET_VERSION_REASON="expected 1.13.0.dev1, served 1.13.0.dev0"\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    { REQUIRE_TARGET_VERSION: "1" },
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(r.stderr, /could not be established authoritatively/);
  assert.match(r.stderr, /runs ahead of what shipped/);
  assert.doesNotMatch(r.stderr, /served the wrong Langflow/);
});

test("a matching version passes under REQUIRE, exactly or by cycle", () => {
  for (const match of ["yes", "cycle"]) {
    const r = sourced(
      `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
        `TARGET_VERSION_MATCH=${match}\n` +
        `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
      { REQUIRE_TARGET_VERSION: "1" },
    );
    assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 0, match);
  }
});

test("under REQUIRE, a check that could not RUN fails too", () => {
  // The gap that makes "require" not require: the registry unreachable, github
  // unreachable, the resolver erroring, or the target reporting no version all land
  // on unknown/unchecked. Passing green there is passing green in exactly the cases
  // where nobody can tell whether both lanes ran the same product.
  for (const match of ["unknown", "unchecked"]) {
    const r = sourced(
      `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
        `TARGET_VERSION_MATCH=${match}\n` +
        `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
      { REQUIRE_TARGET_VERSION: "1" },
    );
    assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1, match);
    assert.match(r.stderr, /an unperformed check is/);
  }
});

test("with REQUIRE explicitly off, none of the version states fail the run", () => {
  for (const match of ["yes", "cycle", "unknown", "unchecked", "no"]) {
    const r = sourced(
      `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
        `TARGET_VERSION_MATCH=${match}\n` +
        `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
      { REQUIRE_TARGET_VERSION: "0" },
    );
    assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 0, match);
  }
});

// ---------------------------------------------------------------------------
// THE COLLECTION GATE (#1813)
// ---------------------------------------------------------------------------
// The listing's provider keys decide which spec FILES exist at all: a file whose every
// test is generated from a missing key collects zero tests, never enters the partition
// and is handed to no shard — not skipped, not red, absent (#1764). On this lane they
// come from an untracked `.env` via playwright.config.ts's `dotenv.config()`, so the
// matrix is a function of a file on the machine and nothing said so. What is pinned
// here is that the run STATES the gate before it partitions, and that a missing key is
// a decision rather than a default.

/**
 * Runs phase_prep with a stubbed `npx`, so the gate can be driven without a listing.
 *
 * The stub answers `npx ts-node …` with a canned report and refuses everything else
 * loudly — which is what lets a test tell "the run got past the gate and went on to
 * list" from "the run stopped at the gate", the only distinction these cases are about.
 */
function prepWithGate(block, env = {}, rc = 0) {
  const dir = makeTempDir("gate-");
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(dir, "gate.txt"), block);
  writeFileSync(
    join(bin, "npx"),
    [
      "#!/usr/bin/env bash",
      `if [ "$1" = "ts-node" ]; then cat ${JSON.stringify(join(dir, "gate.txt"))}; exit ${rc}; fi`,
      'echo "STUB_NPX $*" >&2',
      "exit 9",
    ].join("\n"),
    { mode: 0o755 },
  );
  return sourced(`RUN_DIR=${JSON.stringify(dir)}; phase_prep`, {
    PATH: `${bin}:${process.env.PATH}`,
    ...env,
  });
}

const GATE_BLOCK = (present, absent, complete) =>
  [
    `keys=OPENAI_API_KEY ANTHROPIC_API_KEY GOOGLE_API_KEY`,
    `present=${present}`,
    `absent=${absent}`,
    `providers_listed=`,
    `providers_absent=`,
    `complete=${complete}`,
    `summary=listing with openai, anthropic; GOOGLE_API_KEY absent`,
    "",
  ].join("\n");

const FULL = GATE_BLOCK("OPENAI_API_KEY ANTHROPIC_API_KEY GOOGLE_API_KEY", "", "true");
const NARROW = GATE_BLOCK("OPENAI_API_KEY ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "false");

test("a missing key is a decision: declared by default, refused on request", () => {
  const r = sourced(
    [
      `collection_gate_plan true`,
      `collection_gate_plan false`,
      `REQUIRE_PROVIDER_KEYS=1 collection_gate_plan false`,
    ].join("\n"),
  );
  assert.deepEqual(r.stdout.trim().split("\n"), ["complete", "narrow", "refuse"]);
});

test("only an explicit `true` reads as a complete gate", () => {
  // The one way this can be dangerously wrong is calling a narrowed listing whole, so
  // everything that is not the word the report writes — empty, a missing field, a
  // capitalised variant — must fall on the narrow side.
  for (const value of ["", "false", "True", "1", "yes"]) {
    const r = sourced(`collection_gate_plan ${JSON.stringify(value)}`);
    assert.equal(r.stdout.trim(), "narrow", `${JSON.stringify(value)} was read as complete`);
  }
  assert.equal(sourced(`collection_gate_plan`).stdout.trim(), "narrow");
});

test("REQUIRE_PROVIDER_KEYS defaults to declaring, and is validated like the other flags", () => {
  assert.equal(sourced(`echo "$REQUIRE_PROVIDER_KEYS"`).stdout.trim(), "0");
  const r = sourced(`echo REACHED`, { REQUIRE_PROVIDER_KEYS: "true" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /REQUIRE_PROVIDER_KEYS must be exactly '0' or '1'/);
});

test("the gate is resolved BEFORE the suite is listed, which is the whole contract", () => {
  // A report produced after the partition describes an environment nobody can act on,
  // and one produced from another working directory describes a different `.env`
  // entirely — the resolver reads it relative to the cwd, exactly as the config does.
  // Read with COMMENT LINES DROPPED, not off the raw text: the comment above the
  // resolver names the `--list` it runs before, and an ordering read off the prose
  // would pass on a script whose commands are in the wrong order (#1226's shape).
  const text = readFileSync(SCRIPT, "utf8");
  const prep = text
    .slice(text.indexOf("phase_prep() {"), text.indexOf("start_backend_for_shard() {"))
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  const gate = prep.indexOf("npx ts-node scripts/collection-gate-keys.ts");
  const list = prep.indexOf("npx playwright test");
  assert.ok(gate > -1, "phase_prep no longer resolves the collection gate");
  assert.ok(list > -1, "phase_prep no longer lists the suite");
  assert.ok(gate < list, "the gate is resolved after the listing it describes");
});

test("a complete gate is reported and the run goes on to list", () => {
  const r = prepWithGate(FULL);
  assert.match(r.stdout, /listing with openai, anthropic/);
  assert.doesNotMatch(r.stderr, /NARROWER/);
  assert.match(r.stderr, /STUB_NPX playwright test --grep @stable --list/);
});

test("a narrow gate declares what it costs, and still produces a run", () => {
  // Declaring rather than refusing is the default ON PURPOSE: this lane has no
  // GOOGLE_API_KEY (#1764), and a refusing default would fail every run at 08:00 over
  // a state that is known, accepted, and not fixable from inside the run.
  const r = prepWithGate(NARROW);
  assert.match(r.stderr, /NARROWER suite.*GOOGLE_API_KEY absent/s);
  assert.match(r.stderr, /REQUIRE_PROVIDER_KEYS=1 refuses up front instead/);
  assert.match(r.stderr, /STUB_NPX playwright test --grep @stable --list/);
});

test("the narrow warning states its consequence instead of promising a passing run", () => {
  // The wording matters because it is the only place the trade is offered. The first
  // attempt at #1818 read this warning as a licence and downgraded the
  // listing-completeness failure on this plan — which, since the flag defaults to 0
  // and this lane is permanently `narrow`, killed the mechanism on the only lane it
  // was added for. What the narrowing buys is a comparison whose COUNTS are not
  // comparable; it is not a licence to report the lane green over specs it did not
  // run (#1010/#1012, one level down).
  const r = prepWithGate(NARROW);
  assert.match(r.stderr, /NAMES it and FAILS the run/);
  assert.match(r.stderr, /Set the key, or/);
  assert.doesNotMatch(r.stderr, /without failing the run/);
});

test("under REQUIRE_PROVIDER_KEYS the run refuses, and never lists at all", () => {
  const r = prepWithGate(NARROW, { REQUIRE_PROVIDER_KEYS: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /absent: GOOGLE_API_KEY/);
  assert.match(r.stderr, /collection-gating provider key is missing/);
  assert.doesNotMatch(r.stderr, /STUB_NPX playwright/, "it listed a suite it had refused");
});

test("an unanswerable gate stops the run, whatever REQUIRE_PROVIDER_KEYS says", () => {
  // A resolver that cannot decide must never read as "nothing is missing": the run
  // would then partition a suite it cannot name, and every count it produced would be
  // uninterpretable beside the Actions lane's.
  for (const env of [{}, { REQUIRE_PROVIDER_KEYS: "1" }]) {
    const r = prepWithGate("", env, 2);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not resolve the collection-gating provider keys \(exit 2\)/);
    assert.doesNotMatch(r.stderr, /STUB_NPX playwright/);
  }
});

test("a report that parses to nothing stops the run, rather than reading as a bare environment", () => {
  // Exit 0 with a block this parse cannot read is the drift case: `complete` comes back
  // empty too, which would demote a fully-keyed lane to narrow, and both lists come
  // back empty, which would write a row saying the gate was never measured.
  for (const block of ["", "unexpected=shape\n", "PRESENT=OPENAI_API_KEY\n"]) {
    const r = prepWithGate(block, {}, 0);
    assert.equal(r.status, 1, `block ${JSON.stringify(block)} was accepted`);
    assert.match(r.stderr, /named no key at all/);
    assert.doesNotMatch(r.stderr, /STUB_NPX playwright/);
  }
});

test("the field names this script parses are the ones the resolver actually emits", () => {
  // The seam. Every case above feeds phase_prep a HAND-WRITTEN block, so a field
  // renamed on the TypeScript side would leave all of them green while the real run
  // parsed nothing — the drift the guard above turns into a `die`, here caught at the
  // source instead. So the real resolver is run once, and the names the shell greps for
  // are read out of the shell itself rather than restated.
  const emitted = execFileSync("npx", ["ts-node", "scripts/collection-gate-keys.ts"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, OPENAI_API_KEY: "a" },
  })
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(0, line.indexOf("=")));

  const text = readFileSync(SCRIPT, "utf8");
  const prep = text.slice(text.indexOf("phase_prep() {"), text.indexOf("start_backend_for_shard() {"));
  const parsed = [...prep.matchAll(/sed -n 's\/\^([a-z_]+)=\/\/p'/g)].map((m) => m[1]);

  assert.ok(parsed.length >= 4, `phase_prep parses only ${parsed.length} field(s) — this test is reading the wrong place`);
  for (const field of parsed) {
    assert.ok(emitted.includes(field), `phase_prep parses \`${field}=\`, which the resolver does not emit (it emits: ${emitted.join(", ")})`);
  }
});

test("the gate report never carries a key's value into the run log", () => {
  // This output is printed into a log that gets pasted into comparison issues. The
  // resolver's own units pin that it prints names; this pins that the orchestrator
  // reads the NAME lines and not something it would have to redact.
  const text = readFileSync(SCRIPT, "utf8");
  const prep = text.slice(text.indexOf("phase_prep() {"), text.indexOf("start_backend_for_shard() {"));
  for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY"]) {
    assert.ok(
      !new RegExp(`\\$\\{?${key}\\b`).test(prep),
      `phase_prep expands ${key}, which puts a secret one \`info\` away from the log`,
    );
  }
});

test("the resolved gate travels with the verdict, into the metadata AND the row", () => {
  // Recording it in one place only is the failure mode: the metadata is read by whoever
  // opens the run directory, and the history row is what the lane comparison reads. A
  // gate on the run that never reaches the row leaves the comparator guessing exactly
  // as before.
  const text = readFileSync(SCRIPT, "utf8");
  assert.match(text, /collection_gate_keys "\$\{COLLECTION_GATE_KEYS:-\}"/);
  assert.match(text, /collection_gate_keys_absent "\$\{COLLECTION_GATE_KEYS_ABSENT:-\}"/);
  assert.match(text, /COLLECTION_GATE_KEYS="\$\{COLLECTION_GATE_KEYS:-\}"/);
  assert.match(text, /COLLECTION_GATE_KEYS_ABSENT="\$\{COLLECTION_GATE_KEYS_ABSENT:-\}"/);
});

test("the tunnel probe leaves the shell's stderr alone", () => {
  // The bug this pins cost a whole run's diagnostics: the probe used to close its
  // descriptor with `exec 3>&- 2>/dev/null`, and `exec` with no command applies its
  // redirections to THE SHELL — so stderr went to /dev/null for the rest of the run.
  // Every warn and err after preflight disappeared, including the verdict explaining
  // why it failed. The exit code stayed correct and the reason stopped existing, which
  // is the shape of failure this lane exists to catch, turned on the lane itself.
  const r = sourced(
    // Port 9 (discard) is closed on these machines; any closed port exercises the
    // failure path, which is the one that used to do the damage.
    `ports_without_listener 9 > /dev/null; warn "STILL SPEAKING"`,
  );
  assert.match(r.stderr, /STILL SPEAKING/, "stderr was redirected away by the probe");
});

test("the tunnel probe reports the ports that have no listener", () => {
  const r = sourced(`ports_without_listener 9 65000 | tr '\\n' ' '`);
  assert.equal(r.stdout.trim(), "9 65000");
});

test("the tunnel is the default, and refusing it is opt-in", () => {
  const r = sourced(`echo "$LANGFLOW_TUNNEL $ALLOW_NO_TUNNEL"`);
  assert.equal(r.stdout.trim(), "1 0");
});

test("the script forces no browser platform override, and passes an operator's through", () => {
  // Since #2167 (Playwright 1.65.1, which lists Ubuntu 26.04) the VM installs the
  // native build: a forced `ubuntu24.04-x64` default would keep it on the old one.
  // The escape hatch is the operator's own value, which must reach Playwright as given
  // — with its `-x64` suffix, without which it matches no descriptor and does nothing.
  const run = (pre) =>
    spawnSync(BASH, ["-c", `${pre}\nsource ${JSON.stringify(SCRIPT)}\necho "[\${PLAYWRIGHT_HOST_PLATFORM_OVERRIDE-<unset>}]"`], {
      encoding: "utf8",
      cwd: REPO_ROOT,
      env: { ...process.env, TARGET_SSH: "unused-in-sourced-tests" },
    });
  assert.equal(run("unset PLAYWRIGHT_HOST_PLATFORM_OVERRIDE").stdout.trim(), "[<unset>]");
  assert.equal(run("export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64").stdout.trim(), "[ubuntu24.04-x64]");
});

test("TARGET_SSH has no default, and the run refuses without it", () => {
  const text = readFileSync(SCRIPT, "utf8");
  // A default here would publish an internal hostname into a public repository.
  assert.match(text, /TARGET_SSH="\$\{TARGET_SSH:-\}"/);
  const r = spawnSync(BASH, [SCRIPT], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...process.env, TARGET_SSH: "" },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TARGET_SSH is required/);
  // Refused before anything is installed or started: the check is the first one.
  assert.doesNotMatch(r.stdout, /npm ci/);
});

test("no internal hostname is written anywhere in the script", () => {
  const text = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(text, /\.fyre\./i, "an internal hostname reached a public file");
  assert.doesNotMatch(text, /langflow(bin|qa)\b/i, "an internal machine name reached a public file");
});

test("the Playwright pin agrees with the browser image the CI lane runs", () => {
  // The same guard the script enforces at runtime, checked here so a bump to one side
  // fails a PR instead of producing a VM verdict that differs from the CI's because
  // the browsers differ.
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const pinned = (pkg.devDependencies?.["@playwright/test"] ?? pkg.dependencies?.["@playwright/test"] ?? "").replace(/^[^\d]*/, "");
  const lane = readFileSync(join(REPO_ROOT, ".github/workflows/daily-stable.yml"), "utf8")
    .match(/mcr\.microsoft\.com\/playwright:v([\d.]+)/)?.[1];
  assert.ok(lane, "daily-stable.yml has no Playwright image tag");
  assert.equal(pinned, lane);
});

test("the stop scripts run before the holders are killed", () => {
  // Killing a holder is what makes its Langflow die by hangup — the ungraceful path,
  // mid-write to the run's database. The order inside cleanup() is the whole
  // difference, so it is pinned by position rather than by comment.
  const text = readFileSync(SCRIPT, "utf8");
  const cleanup = text.slice(text.indexOf("cleanup() {"), text.indexOf("# HYGIENE"));
  // Through backend_stopper since #2088, which names the stopper for TARGET_KIND.
  assert.ok(cleanup.includes("$(backend_stopper)"), "cleanup does not stop the backends");
  assert.ok(
    cleanup.indexOf("$(backend_stopper)") < cleanup.indexOf('kill "$pid"'),
    "cleanup kills the holding sessions before asking the stop scripts to run",
  );
});

// ---------------------------------------------------------------------------
// THE LEDGER — the three series this lane has to keep
// ---------------------------------------------------------------------------
// reports/daily-history.jsonl, reports/token-history.jsonl and
// reports/spec-durations.json have exactly one writer today, the Actions daily, and the
// next etapa turns it off. What these tests protect is therefore a failure with no
// symptom: a lane that keeps the series in the wrong place, under the wrong label, or
// not at all still produces a green run and a report that opens fine, and the damage
// only shows up later, as a base that begins partial and a matrix balanced on nothing.

/** Runs `preflight_ledger` under a given environment. `die` exits, so status is the verdict. */
function preflightLedger(env = {}) {
  return sourced(`preflight_ledger`, env);
}

test("the ledger has a default, it sits outside the clone, and it names all three series", () => {
  const r = sourced(`echo "$LEDGER_DIR"; echo "$LEDGER_HISTORY"; echo "$LEDGER_TOKENS"; echo "$LEDGER_DURATIONS"`, {
    HOME: "/home/nobody",
    XDG_STATE_HOME: "",
    LEDGER_DIR: "",
  });
  const [dir, history, tokens, durations] = r.stdout.trim().split("\n");
  assert.equal(dir, "/home/nobody/.local/state/langflow-e2e");
  assert.equal(history, `${dir}/daily-history.jsonl`);
  assert.equal(tokens, `${dir}/token-history.jsonl`);
  assert.equal(durations, `${dir}/spec-durations.json`);
});

test("XDG_STATE_HOME wins over HOME, which is what makes the ledger relocatable per machine", () => {
  const r = sourced(`echo "$LEDGER_DIR"`, { HOME: "/home/nobody", XDG_STATE_HOME: "/srv/state", LEDGER_DIR: "" });
  assert.equal(r.stdout.trim(), "/srv/state/langflow-e2e");
});

test("a ledger inside the clone is refused, however the path is spelled", () => {
  // The one way this change defeats its own purpose. Each of these writes into the
  // working tree, and the cost is paid the NEXT morning, by a `git pull --ff-only`
  // that refuses for a reason nobody is watching at 08:00.
  const tmp = makeTempDir("ledger-refuse-");
  const sneaky = join(tmp, "looks-outside");
  symlinkSync(join(REPO_ROOT, "reports"), sneaky);
  const cases = [
    [REPO_ROOT, "the clone itself"],
    [join(REPO_ROOT, "reports"), "the tracked directory the series live in"],
    [join(REPO_ROOT, "runs/ledger"), "a path that does not exist yet"],
    ["runs/ledger", "a relative path, which resolves against the clone"],
    [sneaky, "a symlink that resolves back into the clone"],
  ];
  try {
    for (const [dir, why] of cases) {
      const r = sourced(`set +e; ledger_dir_is_outside_repo ${JSON.stringify(dir)}; echo "EXIT=$?"`);
      assert.match(r.stdout, /EXIT=1/, `${why} was accepted (${dir})`);
    }
    const ok = sourced(`set +e; ledger_dir_is_outside_repo ${JSON.stringify(tmp)}; echo "EXIT=$?"`);
    assert.match(ok.stdout, /EXIT=0/, "a directory genuinely outside the clone must be accepted");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("preflight CREATES the ledger it accepts, which is the path every night takes", () => {
  // The whole argument for checking here rather than at publish is that an unusable
  // ledger costs one variable instead of an hour. Every other preflight test is a
  // REFUSAL, so the branch that actually runs was pinned by nothing: deleting the
  // `mkdir` and the `-w` check outright left the file green.
  const tmp = makeTempDir("ledger-ok-");
  try {
    const dir = join(tmp, "state", "langflow-e2e");
    const r = preflightLedger({ LEDGER_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(dir), true, "preflight has to create the directory it accepted");
    // `includes`, not a RegExp: the assertion has no reason to be a pattern, and a
    // tmp path interpolated into one is a path character away from a surprise.
    assert.ok(r.stdout.includes(`ledger: ${dir}`), "and say where it is — the log is the only record at 08:00");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a ledger directory that exists and cannot be written is refused", { skip: process.getuid?.() === 0 ? "root writes anywhere, so -w cannot be exercised" : false }, () => {
  const tmp = makeTempDir("ledger-ro-dir-");
  try {
    const dir = join(tmp, "locked");
    mkdirSync(dir, { mode: 0o500 });
    const r = preflightLedger({ LEDGER_DIR: dir });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not writable/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the three series paths are derived, and the environment cannot move them", () => {
  // They used to be overridable, and that was a hole straight through the placement
  // guard: a legal LEDGER_DIR with LEDGER_HISTORY pointing at the tracked file passed
  // preflight with exit 0 and then handed reports/daily-history.jsonl to the appender.
  // The publish-phase test could not catch it either — it reads the script text, and
  // the script text says "$LEDGER_HISTORY".
  const r = sourced(`echo "$LEDGER_HISTORY"; echo "$LEDGER_TOKENS"; echo "$LEDGER_DURATIONS"`, {
    LEDGER_DIR: "/tmp/led",
    LEDGER_HISTORY: join(REPO_ROOT, "reports/daily-history.jsonl"),
    LEDGER_TOKENS: join(REPO_ROOT, "reports/token-history.jsonl"),
    LEDGER_DURATIONS: join(REPO_ROOT, "reports/spec-durations.json"),
  });
  assert.deepEqual(r.stdout.trim().split("\n"), [
    "/tmp/led/daily-history.jsonl",
    "/tmp/led/token-history.jsonl",
    "/tmp/led/spec-durations.json",
  ]);
});

test("a KEEP_LEDGER that is neither 0 nor 1 stops the run instead of keeping nothing", () => {
  // Anything but "1" fell through to the `else`, which is the one branch that does not
  // die — so a typo'd truthy walked past the very `die` that exists because a scheduled
  // run quietly keeping no series is indistinguishable, months later, from a machine
  // that was down. Same class require_bool was added to this file for.
  // "" is absent from this list on purpose: `${KEEP_LEDGER:-1}` treats empty as unset,
  // which is the file's convention everywhere and means the DEFAULT, not a bad value.
  for (const value of ["yes", "true", "0.", "1 ", "01"]) {
    const r = sourced(`echo REACHED`, { KEEP_LEDGER: value });
    assert.equal(r.status, 1, `KEEP_LEDGER=${JSON.stringify(value)} was accepted`);
    assert.match(r.stderr, /KEEP_LEDGER must be exactly '0' or '1'/);
  }
  const ok = sourced(`echo REACHED`, { KEEP_LEDGER: "0" });
  assert.match(ok.stdout, /REACHED/);
});

test("USE_LEDGER_DURATIONS is validated the same way", () => {
  const r = sourced(`echo REACHED`, { USE_LEDGER_DURATIONS: "true" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /USE_LEDGER_DURATIONS must be exactly '0' or '1'/);
});

test("the switches a typo turns off the unsafe way are validated too (#1725)", () => {
  // Each is read as `= "1"` or `!= "1"`, so anything but "1" meant OFF: DRY_RUN=yes ran
  // the whole suite against the target, and REQUIRE_TARGET_VERSION=true switched
  // enforcement off while looking like it asked for it.
  const switches = [
    "DRY_RUN",
    "REQUIRE_TARGET_VERSION",
    "CHECK_TARGET_VERSION",
    "PREPARE_TARGET",
    "CHECK_ISSUE_CREDENTIAL",
    "LANGFLOW_TUNNEL",
  ];
  for (const name of switches) {
    for (const value of ["yes", "true", "1 "]) {
      const r = sourced(`echo REACHED`, { [name]: value });
      assert.equal(r.status, 1, `${name}=${JSON.stringify(value)} was accepted`);
      assert.match(r.stderr, new RegExp(`${name} must be exactly '0' or '1'`));
    }
    // "" is the default, not a bad value: `${X:-default}` treats empty as unset.
    for (const value of ["0", "1", ""]) {
      assert.match(sourced(`echo REACHED`, { [name]: value }).stdout, /REACHED/, `${name}=${JSON.stringify(value)} was refused`);
    }
  }
});

test("preflight refuses a ledger inside the clone, and creates nothing on the way out", () => {
  const inside = join(REPO_ROOT, "runs/ledger-should-not-exist");
  const r = preflightLedger({ LEDGER_DIR: inside });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /inside the clone/);
  assert.equal(existsSync(inside), false, "a refused ledger must not leave its own directory behind");
});

test("preflight refuses when there is nowhere to put the ledger, rather than skipping it", () => {
  // A scheduled run that quietly keeps no series is indistinguishable, months later,
  // from a machine that was down — which is the same confusion the watchdog exists to
  // remove, one layer down.
  const r = preflightLedger({ LEDGER_DIR: "", HOME: "", XDG_STATE_HOME: "" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /nowhere to keep the three series/);
  assert.match(r.stderr, /KEEP_LEDGER=0/, "the message has to name the way out it expects");
});

/** Like sourced(), with HOME absent from the environment rather than empty. */
function sourcedWithoutHome(body, env = {}) {
  const { HOME: _home, ...rest } = process.env;
  return spawnSync(BASH, ["-c", `source ${JSON.stringify(SCRIPT)}\n${body}`], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...rest, TARGET_SSH: "unused-in-sourced-tests", ...env },
  });
}

test("an unset HOME does not end the run: uv's PATH comes from the passwd entry (#1715)", () => {
  // cron sets HOME and systemd does not for a system service, so under `set -u` the
  // bare `$HOME` in the PATH export was `HOME: unbound variable` before preflight ran.
  const passwdHome = userInfo().homedir;
  const r = sourcedWithoutHome(`echo "\${PATH%%:*}"`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `${passwdHome}/.local/bin`);
  // Empty is treated as unset, not as a relative `/.local/bin`.
  assert.equal(sourced(`echo "\${PATH%%:*}"`, { HOME: "" }).stdout.trim(), `${passwdHome}/.local/bin`);
  // A HOME that IS set still wins: the script is run by hand on developer machines.
  assert.equal(sourced(`echo "\${PATH%%:*}"`, { HOME: "/home/nobody" }).stdout.trim(), "/home/nobody/.local/bin");
});

test("with HOME unset, the local target's login shell gets the resolved home, and the ledger still refuses to guess", () => {
  const passwdHome = userInfo().homedir;
  const shell = sourcedWithoutHome(`run_on_target_locally 'printf "%s" "$HOME"' | tail -n 1`);
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(shell.stdout.trim().split("\n").pop(), passwdHome);
  // HOME itself is not filled in, on purpose: an unplaceable ledger is refused in
  // preflight, where it costs a variable, rather than guessed into a directory.
  const ledger = sourcedWithoutHome(`preflight_ledger`, { LEDGER_DIR: "", XDG_STATE_HOME: "" });
  assert.equal(ledger.status, 1);
  assert.match(ledger.stderr, /nowhere to keep the three series/);
  assert.doesNotMatch(ledger.stderr, /unbound variable/);
});

test("KEEP_LEDGER=0 passes preflight and says so, which is what a smoke needs", () => {
  const r = preflightLedger({ KEEP_LEDGER: "0", LEDGER_DIR: "", HOME: "", XDG_STATE_HOME: "" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ledger: not kept for this run/);
});

test("only a scheduled run keeps the series", () => {
  // Mirrors the workflow, where all three steps are on `github.event_name ==
  // 'schedule'`, for the reason #1183 gives for the token series: every reader of
  // these files assumes one full @stable sweep per entry, so a line from a run that
  // executed a grep does not read as noise — it reads as a bad day.
  const active = (env) => sourced(`set +e; ledger_active; echo "EXIT=$?"`, env).stdout.match(/EXIT=(\d)/)[1];
  assert.equal(active({ LEDGER_DIR: "/tmp/led", EVENT_NAME: "schedule" }), "0");
  assert.equal(active({ LEDGER_DIR: "/tmp/led", EVENT_NAME: "manual" }), "1");
  assert.equal(active({ LEDGER_DIR: "/tmp/led", KEEP_LEDGER: "0" }), "1");
  assert.equal(active({ LEDGER_DIR: "", HOME: "", XDG_STATE_HOME: "" }), "1");
});

test("the spend line carries its label, and the two outcomes cannot both happen", () => {
  // Without WORKFLOW the summarizer writes `workflow: "unknown"`, which in a merged
  // series reads as an Actions row that lost its label rather than as a VM one — and
  // the whole point of keeping a separate series is being able to tell the two eras
  // apart afterwards. Both labels are pinned here, not just the path.
  const kept = sourced(`tokens_history_env`, { LEDGER_DIR: "/tmp/led", EVENT_NAME: "schedule", RUN_ID: "r-1" })
    .stdout.trim()
    .split("\n");
  assert.deepEqual(kept, [
    "TOKENS_HISTORY=/tmp/led/token-history.jsonl",
    "WORKFLOW=daily-stable-vm",
    // Found by a smoke: the summarizer takes the run's identity from the environment,
    // which in Actions is simply there. Without it the spend row lands with
    // `run_id: null` while the history row for the SAME run carries the id, and every
    // consumer that groups by run drops the VM's rows.
    "GITHUB_RUN_ID=r-1",
  ]);

  const suppressed = sourced(`tokens_history_env`, { EVENT_NAME: "manual" }).stdout.trim().split("\n");
  assert.deepEqual(suppressed, ["TOKENS_SUPPRESS_HISTORY=1"]);

  for (const out of [kept, suppressed]) {
    const names = out.map((kv) => kv.split("=")[0]);
    assert.ok(
      !(names.includes("TOKENS_HISTORY") && names.includes("TOKENS_SUPPRESS_HISTORY")),
      "a suppressed summary with a history path set would silently pick one and drop the other",
    );
  }
});

test("the ledger is seeded once from the Actions series, and an existing one is never overwritten", () => {
  // Day zero is not free: the durations file is what balances the matrix and the token
  // summary's anomaly baseline is a median over recent entries, and both answer badly
  // from three lines — badly in the direction of looking fine.
  const tmp = makeTempDir("ledger-seed-");
  try {
    const tracked = join(tmp, "tracked.jsonl");
    const ledger = join(tmp, "ledger.jsonl");
    writeFileSync(tracked, "from-actions\n");

    const first = sourced(`ledger_seed ${JSON.stringify(ledger)} ${JSON.stringify(tracked)}`);
    assert.equal(first.status, 0);
    assert.equal(readFileSync(ledger, "utf8"), "from-actions\n");

    writeFileSync(ledger, "from-the-vm\n");
    writeFileSync(tracked, "a-later-actions-run\n");
    const second = sourced(`ledger_seed ${JSON.stringify(ledger)} ${JSON.stringify(tracked)}`);
    assert.equal(second.status, 0);
    assert.equal(
      readFileSync(ledger, "utf8"),
      "from-the-vm\n",
      "re-seeding would replay the Actions series over the VM's own, every single day",
    );

    // A tracked file that does not exist is not an error: spec-durations.json has been
    // absent from the tree before (#1252).
    const missing = sourced(`ledger_seed ${JSON.stringify(join(tmp, "b.json"))} ${JSON.stringify(join(tmp, "nope.json"))}`);
    assert.equal(missing.status, 0);
    assert.equal(existsSync(join(tmp, "b.json")), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a seed that cannot be copied warns, and does not take the day's verdict with it", () => {
  // phase_publish runs under `set -e`, so a bare `cp` failing here would abort the
  // whole phase — after the run, before the verdict. The series is worth less than the
  // day it would cost, and every other step in that phase already says so.
  const tmp = makeTempDir("ledger-ro-");
  try {
    const tracked = join(tmp, "tracked.jsonl");
    writeFileSync(tracked, "a line\n");
    const unwritable = join(tmp, "locked");
    mkdirSync(unwritable, { mode: 0o500 });
    const r = sourced(`ledger_seed ${JSON.stringify(join(unwritable, "ledger.jsonl"))} ${JSON.stringify(tracked)}; echo "EXIT=$?"`);
    assert.match(r.stdout, /EXIT=0/, "a failed seed must not fail the caller");
    assert.match(r.stderr, /starts from nothing/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("asking for the ledger's durations and finding none is said out loud", () => {
  // Falling back in silence is how a run ends up balanced by numbers nobody chose,
  // and the symptom — shards of uneven length — reads as the suite's own drift.
  const tracked = "reports/spec-durations.json";
  const off = sourced(`durations_table`);
  assert.equal(off.stdout.trim(), tracked);
  assert.equal(off.stderr.trim(), "");

  const missing = sourced(`durations_table`, { USE_LEDGER_DURATIONS: "1", LEDGER_DIR: "/tmp/no-such-ledger-dir" });
  assert.equal(missing.stdout.trim(), tracked, "a missing table must not become an empty argument");
  assert.match(missing.stderr, /USE_LEDGER_DURATIONS=1 but the ledger has no durations table yet/);

  const tmp = makeTempDir("ledger-dur-");
  try {
    writeFileSync(join(tmp, "spec-durations.json"), "{}\n");
    const present = sourced(`durations_table`, { USE_LEDGER_DURATIONS: "1", LEDGER_DIR: tmp });
    assert.equal(present.stdout.trim(), join(tmp, "spec-durations.json"));
    assert.equal(present.stderr.trim(), "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("nothing in the publish phase writes into the tracked series", () => {
  // The three paths may appear there ONLY as the source ledger_seed copies FROM. A
  // write to any of them is the dirty tree this whole change exists to avoid, and it
  // would look exactly like a working run until the next morning's pull.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  assert.ok(publish.length > 0, "could not isolate phase_publish");
  const TRACKED = ["reports/daily-history.jsonl", "reports/token-history.jsonl", "reports/spec-durations.json"];
  for (const line of publish.split("\n")) {
    const code = line.trim();
    if (code.startsWith("#")) continue;
    for (const path of TRACKED) {
      if (!code.includes(path)) continue;
      assert.ok(code.startsWith("ledger_seed "), `${path} is touched by something other than the seed: ${code}`);
    }
  }
  // And the appenders are pointed somewhere, rather than left on their defaults —
  // whose defaults are precisely the tracked paths above.
  assert.match(publish, /HISTORY_FILE="\$LEDGER_HISTORY"/);
  assert.match(publish, /mv "\$next" "\$LEDGER_DURATIONS"/);
});

test("the orchestrator's default still balances on the tracked durations", () => {
  // The default stays 0 for every caller but the VM daily, which turns it on in
  // ops/vm/run-daily.sh since the Actions daily was switched off (#2159); that wrapper
  // test pins the daily side. The shadow and on-demand runs keep the tracked table.
  const r = sourced(`echo "$USE_LEDGER_DURATIONS"`);
  assert.equal(r.stdout.trim(), "0");
});

// ---------------------------------------------------------------------------
// Merging shard reports above one shard (#1726)
// ---------------------------------------------------------------------------
//
// The defect these pin: every run of this lane had been SHARDS=1, where there is one
// blob, one `testDir` and nothing to reconcile. At two or more, each shard reports
// from its own working copy, the recorded paths differ, and merge-reports refuses —
// after the whole test time is already spent, and under `set -e`, silently.

test("the merge passes a config, because per-shard working copies give per-shard testDirs", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const merge = script.slice(script.indexOf("phase_merge() {"), script.indexOf("phase_publish() {"));
  assert.ok(merge.length > 0, "could not isolate phase_merge");
  // Comments stripped: this file explains the flag at length right above the call, and
  // a check that a comment mentions it would pass with the flag itself removed.
  const code = merge.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /merge-reports/);
  assert.match(code, /-c "\$REPO_DIR\/playwright\.merge\.config\.ts"/);
});

test("the merge config points at the same testDir the suite config does", () => {
  // Duplicated on purpose (importing the full config would evaluate it for a step that
  // runs after every test). Drift would not fail loudly — it would relabel every path
  // in the merged report — so the drift is what gets pinned.
  //
  // RESOLVED, not compared as a literal. Playwright resolves `testDir` against the
  // directory of the config file that declares it, so two files can carry the same
  // "./tests" string and still name two different trees the moment one of them moves.
  // The string is not the property under test; the directory it lands on is.
  const testDirOf = (f) => {
    const abs = join(REPO_ROOT, f);
    const literal = readFileSync(abs, "utf8").match(/testDir:\s*"([^"]+)"/)?.[1];
    return literal === undefined ? undefined : resolve(dirname(abs), literal);
  };
  const suite = testDirOf("playwright.config.ts");
  assert.ok(suite, "playwright.config.ts declares no testDir");
  assert.equal(testDirOf("playwright.merge.config.ts"), suite);
});

test("a failed merge is NAMED and does not abort the run, so guard 2 still classifies it", () => {
  const dir = makeTempDir("merge-fail-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-blobs"), { recursive: true });
  writeFileSync(join(dir, "all-blobs", "shard-1.zip"), "");
  // A stub npx that fails the way merge-reports fails: a message, then non-zero.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "npx"),
    "#!/usr/bin/env bash\necho 'Error: Blob reports being merged were recorded with different test directories' >&2\nexit 1\n",
    { mode: 0o755 },
  );

  // NO `set +e` here, and that is the point of the test. Shell options are global,
  // not per-function: disabling errexit around the call disables the very mechanism
  // under test, and a phase_merge that DOES abort a real run would still reach the
  // echo and pass every assertion below. Under `set -e` an abort is observable as the
  // absence of the marker, which is the only honest way to observe it.
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1`,
      // The version dimension is neutralised: phase_merge reads it after guard 2, and
      // under `set -u` an unset expectation would abort this harness for a reason that
      // is not what is under test. The version states have their own tests.
      "CHECK_TARGET_VERSION=0 TARGET_EXPECTED_VERSION= TARGET_EXPECTED_REF= TARGET_EXPECTED_SHA=",
      "TARGET_RESOLUTION= TARGET_PREPARED_SHA= TARGET_REBUILT=no TARGET_REBUILD_REASON= TARGET_PREPARE_S=",
      "phase_merge",
      'echo "REACHED_AFTER_MERGE MERGE_OK=$MERGE_OK"',
    ].join("\n"),
    { PATH: `${bin}:${process.env.PATH}` },
  );

  assert.match(r.stdout + r.stderr, /REACHED_AFTER_MERGE/, "the phase must not abort — guard 2 has to run");
  assert.match(r.stdout + r.stderr, /MERGE_OK=false/);
  assert.match(r.stderr, /merge-reports FAILED/);
  assert.match(r.stderr, /different test directories/, "the underlying error has to reach the log");

  // The failure has to survive the terminal. run-metadata.json is the run's record,
  // and without this field a run whose four shards all passed is byte-identical there
  // to one where nothing ran — both `tests_total` zero — which is the conflation
  // phase_verdict was changed to remove. No consumer reads it yet; it is evidence
  // kept for the stage that will compare the lanes, and saying otherwise would claim
  // a reader that does not exist.
  const meta = JSON.parse(readFileSync(join(dir, "run-metadata.json"), "utf8"));
  assert.equal(meta.merge_ok, "false");
  assert.equal(meta.tests_total, "0", "the guard sees no report, which is exactly why merge_ok has to be there");
});

/**
 * Runs phase_merge with `env` in force and returns the run-metadata.json it wrote.
 *
 * The merge is stubbed to FAIL, which is the cheapest way to reach the metadata write
 * without a real four-shard report — and it costs nothing here, because the values
 * under test are composed from this script's own variables, not from anything the
 * merge produces. That a failed merge still writes the file is itself pinned above.
 *
 * `after` is shell that runs AFTER the neutralising assignments below, for a caller
 * that needs one of them to hold a value: those are plain assignments in the sourced
 * body, so they beat anything handed in through `env`.
 */
function metadataFrom(env, after = "") {
  const dir = makeTempDir("mirrored-meta-e2e-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-blobs"), { recursive: true });
  writeFileSync(join(dir, "all-blobs", "shard-1.zip"), "");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npx"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });

  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1`,
      "CHECK_TARGET_VERSION=0 TARGET_EXPECTED_VERSION= TARGET_EXPECTED_REF= TARGET_EXPECTED_SHA=",
      "TARGET_RESOLUTION= TARGET_PREPARED_SHA= TARGET_REBUILT=no TARGET_REBUILD_REASON= TARGET_PREPARE_S=",
      after,
      "phase_merge",
    ].join("\n"),
    { PATH: `${bin}:${process.env.PATH}`, ...env },
  );
  const file = join(dir, "run-metadata.json");
  assert.ok(existsSync(file), `phase_merge wrote no metadata\n${r.stdout}\n${r.stderr}`);
  return { meta: JSON.parse(readFileSync(file, "utf8")), stdout: r.stdout, stderr: r.stderr, dir };
}

test("retries: empty is the config's default, 0 to 5 pass, anything else is refused", () => {
  const run = (retries) => sourced("check_retries && echo ok", { RETRIES: retries, LEDGER_DIR: "/tmp/a-ledger-copy" });
  for (const ok of ["", "0", "1", "2", "5"]) assert.equal(run(ok).stdout.trim(), "ok", JSON.stringify(ok));
  for (const bad of ["6", "-1", "01", "1.5", "two", " 1", "1;id"]) {
    const r = run(bad);
    assert.equal(r.status, 1, JSON.stringify(bad));
    assert.match(r.stderr, /is not 0 to 5/, JSON.stringify(bad));
  }
});

test("other retries than the default never reach a lane that publishes or the daily's ledger", () => {
  for (const sw of ["CREATE_ISSUE", "NOTIFY_SLACK", "NOTIFY_SLACK_ALWAYS", "POST_QA_PLATFORM", "AUTO_REMOVE", "HISTORY_TO_SOURCE"]) {
    const r = sourced("check_retries && echo ok", { RETRIES: "0", LEDGER_DIR: "/tmp/a-ledger-copy", [sw]: "1" });
    assert.equal(r.status, 1, sw);
    assert.match(r.stderr, new RegExp(`RETRIES=0 with ${sw}=1`), sw);
    // The default, said out loud, is the daily's own and passes.
    assert.equal(sourced("check_retries && echo ok", { RETRIES: "2", [sw]: "1" }).stdout.trim(), "ok", sw);
  }
  const home = makeTempDir("retries-ledger-");
  const daily = sourced("check_retries && echo ok", { RETRIES: "0", HOME: home, XDG_STATE_HOME: "" });
  assert.equal(daily.status, 1, daily.stderr);
  assert.match(daily.stderr, /RETRIES=0 with the daily's ledger/);
  // Spelled another way, or reached through a symlink, it is still the daily's.
  mkdirSync(join(home, ".local", "state", "langflow-e2e"), { recursive: true });
  symlinkSync(join(home, ".local", "state", "langflow-e2e"), join(home, "alias"));
  for (const spelled of [join(home, ".local", "state", "langflow-e2e") + "/", join(home, "alias")]) {
    const r = sourced("check_retries && echo ok", { RETRIES: "0", HOME: home, XDG_STATE_HOME: "", LEDGER_DIR: spelled });
    assert.equal(r.status, 1, spelled);
    const a = sourced("check_stable_areas && echo ok", { STABLE_AREAS: "@mcp", HOME: home, XDG_STATE_HOME: "", LEDGER_DIR: spelled });
    assert.equal(a.status, 1, `areas: ${spelled}`);
  }
});

test("the default the metadata records is the config's own CI default", () => {
  // CONFIG_CI_RETRIES copies playwright.config.ts by hand; this keeps them one.
  const config = readFileSync(join(REPO_ROOT, "playwright.config.ts"), "utf8");
  // From the retries key on, not the first CI ternary in the file: workers has one too.
  const m = config.slice(config.indexOf("retries:")).match(/process\.env\.CI\s*\?\s*(\d+)\s*:/);
  assert.ok(m, "playwright.config.ts no longer reads its retries from process.env.CI");
  assert.equal(sourced("echo $CONFIG_CI_RETRIES").stdout.trim(), m[1]);
});

test("the metadata records the retries the run used: the default when none was asked", () => {
  assert.equal(metadataFrom({ RETRIES: "0" }).meta.retries, "0");
  assert.equal(metadataFrom({ RETRIES: "" }).meta.retries, "2", "an unset RETRIES recorded something other than the CI default");
});

test("phase_merge survives a served-version output file it cannot read", (t) => {
  // #1964 lifted three `gh_out` reads out of `resolve_served_version` and beside its
  // call site, where they were unguarded — and `gh_out` guards a file's EXISTENCE and
  // then reads it. Measured on that version: `exit=1`, NO run-metadata.json, and
  // nothing after phase_merge ran, so the history row, the QA POST and the verdict all
  // went with it. The function's own test cannot see this; only the phase can.
  if (skipIfRoot(t)) return;
  const { meta } = metadataFrom(
    { ...BLANKED },
    'touch "$RUN_DIR/logs/served-version.out"; chmod 000 "$RUN_DIR/logs/served-version.out"',
  );
  // The metadata exists at all, which is the assertion; and the sweep reads honestly
  // came back empty rather than aborting the phase that carries them.
  assert.equal(meta.langflow_version_expected_shards, "");
  assert.equal(meta.langflow_version_answered_shards, "");
  assert.equal(meta.langflow_version_silent_shards, "");
  assert.equal(meta.langflow_versions, "");
});

test("the metadata carries the sweep beside the version it qualifies", () => {
  // Three spellings for one fact (row, env, metadata) and nothing pinned the third.
  const { meta } = metadataFrom(
    { ...BLANKED },
    [
      'mkdir -p "$RUN_DIR/all-tokens"',
      `printf '%s' '{"version":"1.13.0.dev3"}' > "$RUN_DIR/all-tokens/version-1.json"`,
      `printf '%s' '{"version":"1.13.0.dev4"}' > "$RUN_DIR/all-tokens/version-2.json"`,
      "SHARD_TOTAL=2",
    ].join("\n"),
  );
  assert.equal(meta.langflow_version, "1.13.0.dev3", "the picked version still rides alone");
  assert.equal(meta.langflow_version_expected_shards, "2");
  assert.equal(meta.langflow_version_answered_shards, "2");
  assert.equal(meta.langflow_version_silent_shards, "0");
  assert.equal(meta.langflow_versions, "1.13.0.dev3,1.13.0.dev4");
});

test("the metadata names the command that served the target, so two artifacts are not one run", () => {
  // Without this field a run against the published distribution is byte-identical to
  // one against the clone: same version string, same suite sha, same mirrored env. It
  // is the "green run against the wrong instance" class the starter's build stamp
  // exists for (#1658), arriving through the ARTIFACT instead of through stale assets —
  // and the comparison this lane produces is only about the environment if both sides
  // are known to have run the same product.
  const { meta } = metadataFrom({ ...BLANKED, LANGFLOW_SRC_RUN_CMD: "/root/venv-dev8/bin/langflow run" });
  assert.equal(meta.langflow_target_run_cmd, "/root/venv-dev8/bin/langflow run");

  // Empty is not "unknown": it is the starter's own default, uv against the clone.
  //
  // The name is blanked EXPLICITLY, for the reason the mirrored test states three
  // paragraphs down: `sourced()` forwards process.env, and BLANKED only neutralises the
  // four mirrored names. Without this the default case asserts "" against whatever the
  // operator exported — so the test would go red on exactly the machine this feature is
  // for, the qa VM whose wrapper carries the override. Found by review, reproduced.
  const { meta: dflt } = metadataFrom({ ...BLANKED, LANGFLOW_SRC_RUN_CMD: "" });
  assert.equal(dflt.langflow_target_run_cmd, "");
});

test("the metadata records the mirrored values that were IN FORCE, not the defaults", () => {
  // The property #1748 exists for. On 2026-09-07 the instance under test ran with
  // tracing OFF against the workflow's `false`; the override was an export in the
  // wrapper on the qa VM — deliberate, documented there, and outside every clone, so
  // check-vm-env-parity.mjs cannot reach it by construction. It explained 16 of that
  // day's 20 divergences, and establishing that took a shell on the machine, because
  // nothing the run itself produced named the value actually used.
  //
  // The override arrives through the ENVIRONMENT, which is how the real one arrives.
  // And the assertion is against the OVERRIDDEN value on purpose: asserting the
  // default is what would pass against the very bug this test is written for.
  // BLANKED first, for the reason its own definition gives: `sourced()` forwards
  // process.env, so a mirrored name exported in the shell running these tests would
  // answer for the default asserted below — and on the qa VM one of them IS exported,
  // which is the situation this test is about.
  const { meta } = metadataFrom({ ...BLANKED, LANGFLOW_DEACTIVATE_TRACING: "true", LANGFLOW_WORKER_TIMEOUT: "45" });

  assert.equal(meta.mirrored_target_env.LANGFLOW_DEACTIVATE_TRACING, "true");
  assert.equal(meta.mirrored_target_env.LANGFLOW_WORKER_TIMEOUT, "45");

  // What makes those two a DIVERGENCE rather than two strings, read out of the
  // workflow rather than copied — the same rule the rest of this file follows.
  assert.equal(evaluateWorkflowValue(DECLARED.get("LANGFLOW_DEACTIVATE_TRACING"), {}), "false");
  assert.notEqual(meta.mirrored_target_env.LANGFLOW_DEACTIVATE_TRACING, "false");

  // Untouched names still record the default, or the record would only describe the
  // half someone overrode.
  assert.equal(
    meta.mirrored_target_env.LANGFLOW_SQLITE_PRAGMAS,
    evaluateWorkflowValue(DECLARED.get("LANGFLOW_SQLITE_PRAGMAS"), {}),
  );
});

test("a metadata VALUE that looks like a delimiter does not shift the record", () => {
  // The first version marked the mirrored pairs off with a `--mirrored` sentinel, and
  // a sentinel is a string the data can carry: langflow_prepared_reason is parsed out
  // of the preparer's output on the OTHER machine, so its content is not this script's
  // to promise. A value equal to the marker truncated the key/value list and mis-keyed
  // every field after it — writing a wrong file, with nothing said.
  //
  // Counted pairs cannot collide with a value, and this is the case that proves it.
  const { meta } = metadataFrom(BLANKED, 'TARGET_REBUILD_REASON="--mirrored"');

  assert.equal(meta.langflow_prepared_reason, "--mirrored");
  assert.equal(meta.merge_ok, "false", "the fields AFTER the hostile value must still be themselves");
  assert.deepEqual(Object.keys(meta.mirrored_target_env).sort(), [...MIRRORED].sort());
});

test("every mirrored name reaches the metadata, because one list feeds both", () => {
  // The drift the issue asked for a guard against, closed by construction instead:
  // mirrored_target_env() and this record both loop MIRRORED_TARGET_VARS, so a
  // variable cannot be carried to the target without being recorded, and a guard
  // between two enumerations has nothing left to report.
  //
  // Driven by the classification rather than a list here, so the next variable to be
  // mirrored is covered on the day it is classified — the same derivation the parity
  // tests above use.
  const { meta } = metadataFrom(BLANKED);
  assert.deepEqual(Object.keys(meta.mirrored_target_env).sort(), [...MIRRORED].sort());
});

test("the log names the environment before anything that can abort the run", () => {
  // The metadata is the durable record, and it is written in phase_merge — which a run
  // that dies in prep or in a shard never reaches. A wrong mirrored value is one of the
  // likelier reasons the backend never comes up, so the run that most needs the record
  // is exactly the one that would produce none. The line therefore sits at the top of
  // the FIRST phase, and this test drives an abort to prove it survives one.
  //
  // TARGET_SSH empty is the earliest die in the script, and it comes AFTER the line —
  // so a green assertion here means the ordering holds, not merely that the line
  // exists somewhere.
  // No `set +e` and no exit code read: `die` calls `exit`, which leaves the sourcing
  // shell outright, so the abort is observable as the ABSENCE of the marker — the same
  // way the merge tests above observe one. A marker that printed would mean the run
  // did not abort, and then this test would prove nothing.
  const r = sourced('phase_preflight\necho "REACHED_AFTER_PREFLIGHT"', {
    ...BLANKED,
    LANGFLOW_DEACTIVATE_TRACING: "true",
    TARGET_SSH: "",
  });
  const out = r.stdout + r.stderr;
  assert.doesNotMatch(out, /REACHED_AFTER_PREFLIGHT/, "preflight had to abort for this test to mean anything");
  assert.match(out, /TARGET_SSH is required/);

  // Printed from the COMPOSER's own output rather than a second rendering of the same
  // values, so it cannot describe an environment other than the one that is sent.
  assert.match(out, /target env:.*LANGFLOW_DEACTIVATE_TRACING='true'/);

  // And BEFORE the abort, which is the whole placement argument. Position, not
  // presence: a line printed after the first die would satisfy the assertion above and
  // still be missing from every run that fails early.
  assert.ok(
    out.indexOf("target env:") < out.indexOf("TARGET_SSH is required"),
    "the environment has to be named before the first thing that can abort",
  );
});

test("a failed merge fails the verdict, and does not call it 'zero tests executed'", () => {
  // The distinction is the point: a merge failure leaves no report, so guard 2 marks
  // the run empty — and the empty branch tells triage to find out why nothing ran,
  // which is the wrong repair for a run whose shards all finished.
  const r = sourced(
    [
      "MERGE_OK=false RUN_EMPTY=true RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0",
      "RUN_TESTS=0 RUN_ERRORS=0 RUN_DIR=/tmp/does-not-matter TARGET_VERSION_MATCH=yes",
      // `set +e` around this ONE call and no wider, the same way the verdict() helper
      // does it: phase_verdict is expected to return non-zero here, so errexit has to
      // be off for it and on for everything else.
      'set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"',
    ].join("\n"),
  );
  assert.match(r.stdout + r.stderr, /EXIT=1/);
  assert.match(r.stderr, /the shards RAN and the MERGE failed/);
  assert.doesNotMatch(r.stderr, /ZERO tests executed/);
});

test("a failed merge still reaches PUBLISH, and the issue and the message name the merge", () => {
  // The property the whole failure path exists for, and the one nothing covered:
  // main() is `phase_merge; phase_publish; phase_verdict`, so a phase_merge that no
  // longer aborts buys nothing if phase_publish aborts one line later. It did —
  // build-run-payload.mjs exits 1 with no results.json and was the only step in that
  // phase without a `|| warn` — which left the run exactly where it had been: no
  // issue, no Slack message, no verdict, and now WITH run-metadata.json, so the
  // watchdog's "finished without run-metadata.json" alarm stopped firing too.
  //
  // The three phases are therefore driven in main()'s own order, with both notifiers
  // ON and in dry-run so their rendered text can be read without posting anything.
  const dir = makeTempDir("merge-fail-e2e-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-blobs"), { recursive: true });
  writeFileSync(join(dir, "all-blobs", "shard-1.zip"), "");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "npx"),
    "#!/usr/bin/env bash\necho 'Error: Blob reports being merged were recorded with different test directories' >&2\nexit 1\n",
    { mode: 0o755 },
  );

  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1 TEST_JOB_FAILED=0`,
      "CHECK_TARGET_VERSION=0 TARGET_EXPECTED_VERSION= TARGET_EXPECTED_REF= TARGET_EXPECTED_SHA=",
      "TARGET_RESOLUTION= TARGET_PREPARED_SHA= TARGET_REBUILT=no TARGET_REBUILD_REASON= TARGET_PREPARE_S=",
      "TARGET_VERSION_MATCH=yes",
      "phase_merge",
      "phase_publish",
      'echo "REACHED_AFTER_PUBLISH"',
      'set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"',
    ].join("\n"),
    {
      PATH: `${bin}:${process.env.PATH}`,
      // The two surfaces a human actually opens, turned on and pointed nowhere.
      CREATE_ISSUE: "1",
      NOTIFY_SLACK: "1",
      ISSUE_DRY_RUN: "1",
      SLACK_DRY_RUN: "1",
      // Nothing is recorded: this is a smoke, not a run.
      KEEP_LEDGER: "0",
      POST_QA_PLATFORM: "0",
    },
  );
  const out = r.stdout + r.stderr;

  // 1. The run gets past publish at all.
  assert.match(out, /REACHED_AFTER_PUBLISH/, "phase_publish must not abort — the notifiers and the verdict are downstream of it");
  assert.match(out, /the run payload is NOT built/, "and it must SAY the payload was skipped, rather than pass over it");

  // 2. The verdict is red, and names the merge rather than an empty run.
  assert.match(out, /EXIT=1/);
  assert.match(r.stderr, /the shards RAN and the MERGE failed/);

  // 3. The two published surfaces agree with the verdict. This is the half that used
  //    to disagree: both key off RUN_EMPTY/RUN_UNREADABLE, which a failed merge sets
  //    true, so they announced "ZERO tests executed" on a day every shard finished.
  const issue = readFileSync(join(dir, "issue-body.md"), "utf8");
  assert.match(issue, /could not MERGE its shard reports/, "the issue title is what gets scanned in the list");
  assert.match(issue, /The shards RAN — the MERGE failed/);
  assert.doesNotMatch(issue, /ZERO tests/);
  assert.doesNotMatch(issue, /find why nothing ran/);

  assert.match(out, /could not MERGE its shard reports/, "the Slack headline, from SLACK_DRY_RUN");
  assert.doesNotMatch(out, /executed ZERO tests/, "no surface may say nothing ran on a run whose every shard finished");
});

test("a payload failure on a report the guards accepted still ABORTS, loudly", () => {
  // The property that replaces a verdict branch, and the reason the build is skipped
  // rather than made fail-soft.
  //
  // check-run-integrity.mjs reads `stats`; build-run-payload.mjs walks `suites`. A
  // report where the first is fine and the second is not passes every guard and
  // still cannot be analysed. A blanket `|| warn` would tolerate it and the run
  // would print "Green run." with no totals and no QA Platform record — #1012's
  // failure pointed a third way. Skipping only when there is nothing to build from
  // leaves this case exactly as it always was: dead at the build, which is loud.
  const dir = makeTempDir("payload-abort-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  writeFileSync(
    join(dir, "results.json"),
    JSON.stringify({ stats: { expected: 300, unexpected: 0, flaky: 0, skipped: 5 }, errors: [], suites: 42 }),
  );

  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} KEEP_LEDGER=0 LANGFLOW_VERSION=1.11.0.dev1`,
      "MERGE_OK=true RUN_EMPTY=false RUN_UNREADABLE=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0",
      "RUN_TESTS=305 RUN_ERRORS=0 RUN_FIRST_ERROR= TARGET_VERSION_MATCH=yes",
      "LIVENESS_MEASURED=false LIVENESS_WEDGED=false LIVENESS_OUTAGES=0 LIVENESS_DOWN_SECONDS=0 LIVENESS_MD=",
      "phase_publish",
      'echo "REACHED_AFTER_PUBLISH"',
    ].join("\n"),
  );
  const out = r.stdout + r.stderr;

  assert.doesNotMatch(out, /REACHED_AFTER_PUBLISH/, "a run nobody can analyse must not walk past the failure");
  assert.doesNotMatch(out, /Green run/);
  assert.match(out, /build-run-payload\.mjs/, "and the abort has to name where it happened");
});

test("the payload is skipped, not attempted, when the guards could not read the report", () => {
  // The other side of the same decision. `RUN_UNREADABLE` is the observation and
  // `MERGE_OK` the cause; either is enough, and neither may abort the phase, because
  // the issue, the Slack message and the verdict are all downstream of here.
  for (const state of [
    "MERGE_OK=false RUN_UNREADABLE=true",
    "MERGE_OK=true RUN_UNREADABLE=true",
  ]) {
    const dir = makeTempDir("payload-skip-");
    mkdirSync(join(dir, "logs"), { recursive: true });
    mkdirSync(join(dir, "all-tokens"), { recursive: true });

    const r = sourced(
      [
        `RUN_DIR=${JSON.stringify(dir)} KEEP_LEDGER=0 LANGFLOW_VERSION=1.11.0.dev1`,
        `${state} RUN_EMPTY=true RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0`,
        "RUN_TESTS=0 RUN_ERRORS=0 RUN_FIRST_ERROR= TARGET_VERSION_MATCH=yes",
        "LIVENESS_MEASURED=false LIVENESS_WEDGED=false LIVENESS_OUTAGES=0 LIVENESS_DOWN_SECONDS=0 LIVENESS_MD=",
        "phase_publish",
        'echo "REACHED_AFTER_PUBLISH"',
      ].join("\n"),
    );
    const out = r.stdout + r.stderr;

    assert.match(out, /REACHED_AFTER_PUBLISH/, `${state}: publish must complete — the verdict is downstream`);
    assert.match(out, /the run payload is NOT built/, `${state}: and it must say so`);
    assert.doesNotMatch(out, /\[payload\] no /, `${state}: the builder must not have been run at all`);
    assert.equal(existsSync(join(dir, "payload.json")), false, `${state}: no empty file left behind either`);
  }
});

test("the coverage denominator is computed the way the workflow computes it", () => {
  // The class this lane keeps finding: two places that must agree, drifting in
  // silence. `--count-oss` was introduced to replace a grep that counted the
  // @enterprise lane no nightly can reach (#1010); the workflow moved, this path did
  // not, and the 2026-09-14 pair reported 811 against the workflow's 723 with nothing
  // going red. Pinned as text because the number itself only differs on a machine
  // that has the whole suite checked out.
  //
  // DERIVED from daily-stable.yml, never restated (#1045's shape): the command comes
  // out of the workflow's own line, so renaming the flag there pulls this path with it
  // instead of needing a second edit here. A flag that stops matching is a failure
  // naming the moved reference, never a pin that quietly holds an obsolete one.
  const sh = readFileSync(SCRIPT, "utf8");
  const wf = readFileSync(join(REPO_ROOT, ".github/workflows/daily-stable.yml"), "utf8");
  const ref = wf.match(/total=\$\(npx ts-node (scripts\/stable-tests\.ts --count-[a-z-]+)\)/);
  assert.ok(ref, "daily-stable.yml no longer computes `total` from stable-tests.ts — the reference moved, and this pin is what has to be re-derived");
  assert.ok(
    sh.includes(`total_count="$(npx ts-node ${ref[1]}`),
    `this lane has to take the denominator from the workflow's own command: ${ref[1]}`,
  );
  assert.doesNotMatch(sh, /total_count="\$\(grep/, "the retired grep must not come back");
});

test("an incomplete coverage count is reported, not swallowed", () => {
  // #1012 one level down: `build-run-payload.mjs` drops the coverage block when both
  // counts are empty, so a parser that failed looks exactly like a run with nothing to
  // report. The stderr that tells them apart must not be discarded, and the gap must
  // reach the operator as a warning rather than as an absent key in a JSON file.
  const sh = readFileSync(SCRIPT, "utf8");
  const block = sh.slice(sh.indexOf('log "Building the run payload"'));
  assert.ok(block, "the payload build block moved");
  assert.doesNotMatch(
    block.slice(0, block.indexOf("PLAYWRIGHT_JSON=")),
    /stable-tests\.ts --count[a-z-]* 2>\/dev\/null/,
    "the parser's error is the only thing separating a failed count from an empty one",
  );
  assert.match(
    block.slice(0, block.indexOf("PLAYWRIGHT_JSON=")),
    /if \[ -z "\$stable_count" \] \|\| \[ -z "\$total_count" \]; then\n\s+warn /,
    "an empty count has to be warned about, naming which one",
  );
});


// --- a target on THIS machine (#1931) --------------------------------------------
// Stage 2 puts the runner and the target on one box, and that box does not ssh to
// itself (measured: `Permission denied (publickey)`). These pin the three properties
// that make the local path a path and not a special case.

test("TARGET_SSH=local runs the command here, with no ssh involved", () => {
  // A decoy `ssh` earlier on PATH announces itself, so a regression to the ssh branch
  // fails loudly here instead of passing because ssh happened to work.
  const decoy = makeTempDir("local-target-decoy-");
  writeFileSync(join(decoy, "ssh"), "#!/usr/bin/env bash\necho SSH-WAS-USED\n", { mode: 0o755 });
  const r = sourced("target_ssh 'echo ran-here'", {
    TARGET_SSH: "local",
    PATH: `${decoy}:${process.env.PATH}`,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ran-here/);
  assert.doesNotMatch(r.stdout, /SSH-WAS-USED/);
});

test("stdin still flows to a local target, which every `bash -s` call site needs", () => {
  // `bash -s` runs what it reads, which is how every call site ships a script from this
  // repo to the target. Piped rather than redirected from a file for the same reason:
  // it proves the stream survives the wrapper.
  const r = sourced('printf %s "echo piped-ok" | target_ssh "bash -s"', {
    TARGET_SSH: "local",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /piped-ok/);
});

test("a local target names no clone when the run command is supplied", () => {
  const withCmd = sourced('backend_launch_env 7860', {
    TARGET_SSH: "local",
    LANGFLOW_SRC_RUN_CMD: "/venv/bin/langflow run",
    LANGFLOW_SRC_FRONTEND_DIR: "/venv/frontend",
    STAMP_REQUIRED: "0",
  });
  assert.equal(withCmd.status, 0, withCmd.stderr);
  // The point of #1927 carried through to the caller: no clone is NAMED, so the machine
  // needs none. Emptied rather than omitted, because a local child inherits the
  // operator's environment where ssh forwards nothing — an exported LANGFLOW_SRC_REPO
  // would otherwise put the starter back on the clone branch.
  assert.match(withCmd.stdout, /LANGFLOW_SRC_REPO= /, "an inherited clone path is not neutralised");
  assert.doesNotMatch(withCmd.stdout, /LANGFLOW_SRC_REPO=\S/, "a clone is named on the venv path");
  assert.match(withCmd.stdout, /LANGFLOW_PORT=7860/);

  // ...and the source path is untouched: with no run command, the clone is still named.
  const withoutCmd = sourced('backend_launch_env 7860', {
    TARGET_SSH: "local",
    STAMP_REQUIRED: "0",
  });
  assert.match(withoutCmd.stdout, /LANGFLOW_SRC_REPO=/);
});

test("a local target never binds the backend to a private address", () => {
  // LANGFLOW_TUNNEL=0 with a REMOTE target is the case that needs the override, and
  // it still gets it; the local one must not, because loopback is already reachable
  // and binding wider would publish an auto-login instance for nothing.
  const local = sourced('TARGET_ADDR=10.0.0.9 LANGFLOW_TUNNEL=0 backend_launch_env 7860', {
    TARGET_SSH: "local",
    STAMP_REQUIRED: "0",
  });
  // Checked before the doesNotMatch: an erroring composer writes nothing to stdout, and
  // a negative assertion over nothing passes while proving nothing.
  assert.equal(local.status, 0, local.stderr);
  assert.doesNotMatch(local.stdout, /LANGFLOW_BIND_HOST/);

  const remote = sourced('TARGET_ADDR=10.0.0.9 LANGFLOW_TUNNEL=0 backend_launch_env 7860', {
    TARGET_SSH: "some-alias",
    STAMP_REQUIRED: "0",
  });
  assert.match(remote.stdout, /LANGFLOW_BIND_HOST=10\.0\.0\.9/);
});


test("the browser, the probe and the bind override agree on one host", () => {
  // The defect this pins: a local target set LANGFLOW_TUNNEL=0, the probe was
  // special-cased to localhost and the BROWSER was not, so PLAYWRIGHT_BASE_URL pointed
  // at the private address while the backend listened on loopback. Every spec fails
  // with connection refused BEHIND a healthy probe — a red run that names the product.
  const cases = [
    { name: "local target", env: { TARGET_SSH: "local" }, prefix: "TARGET_ADDR=10.0.0.9 LANGFLOW_TUNNEL=0", host: "localhost" },
    { name: "remote with tunnel", env: { TARGET_SSH: "a-host" }, prefix: "TARGET_ADDR=10.0.0.9 LANGFLOW_TUNNEL=1", host: "localhost" },
    { name: "remote without tunnel", env: { TARGET_SSH: "a-host" }, prefix: "TARGET_ADDR=10.0.0.9 LANGFLOW_TUNNEL=0", host: "10.0.0.9" },
  ];
  for (const c of cases) {
    const r = sourced(`${c.prefix} target_reach_host`, c.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, c.host, `${c.name}: reached on the wrong host`);
  }

  // And the three consumers read that one answer rather than re-deriving it, which is
  // how they drifted apart in the first place.
  const src = readFileSync(SCRIPT, "utf8");
  const consumers = src.split("\n").filter((l) => l.includes("target_reach_host"));
  assert.ok(consumers.length >= 4, `expected the helper and its three callers, found ${consumers.length}`);
  assert.doesNotMatch(src, /\[ "\$LANGFLOW_TUNNEL" = "1" \] \|\| host=/, "the base URL must not re-derive the host");
});

test("a starter that fails on the local path is reported at once, not by the probe", () => {
  // The ssh branch backgrounds the holder, so its failure can only arrive through the
  // probe. The local branch is synchronous and must not throw that status away: the
  // starter kills the server on its own timeout, so a swallowed status costs a second
  // full BACKEND_START_TIMEOUT_S polling something already dead.
  const src = readFileSync(SCRIPT, "utf8");
  const localLaunch = src.slice(src.indexOf('if ! run_on_target_locally "$launch_env bash -s"'));
  assert.ok(localLaunch.startsWith("if ! run_on_target_locally"), "the local launch no longer reads the starter's status");
  assert.match(localLaunch.slice(0, 400), /return 1/);
});


test("a local target starts from a blank slate, as ssh does (#1935)", () => {
  // The defect: a local child inherits the caller's environment, and this caller holds
  // the provider keys. Measured on the QA VM before the fix, a backend started through
  // the local path saw thirteen of them — and four @stable specs exist to assert states
  // that only hold when the backend has none, so the lane reported its own environment
  // as four product regressions.
  const leaked = sourced('target_ssh "printenv OPENAI_API_KEY || echo ABSENT"', {
    TARGET_SSH: "local",
    OPENAI_API_KEY: "sk-should-not-cross",
  });
  assert.equal(leaked.status, 0, leaked.stderr);
  assert.match(leaked.stdout, /ABSENT/, "a provider key crossed into the target's shell");
  assert.doesNotMatch(leaked.stdout, /sk-should-not-cross/);

  // The command string still decides what the other side gets — that is the contract,
  // and the launch environment is built on it.
  const stated = sourced('target_ssh "FOO=stated printenv FOO"', { TARGET_SSH: "local" });
  assert.equal(stated.status, 0, stated.stderr);
  assert.match(stated.stdout, /stated/);

  // And stdin still flows, which every `bash -s` call site needs.
  const piped = sourced('printf %s "echo piped-through" | target_ssh "bash -s"', {
    TARGET_SSH: "local",
  });
  assert.match(piped.stdout, /piped-through/);
});

test("the local launch of the backend goes through the same sanitised path", () => {
  // Asserted on the source because the launch needs a machine to run: what matters is
  // that it does not call bare `bash -c`, which is what leaked.
  const src = readFileSync(SCRIPT, "utf8");
  const launch = src.split("\n").find((l) => l.includes('< "$(backend_starter)"') && l.includes("holder_log") && !l.includes("ssh -o") && l.includes("run_on_target_locally"));
  assert.ok(launch, "could not find the local launch of the backend");
  assert.match(launch, /run_on_target_locally/);
  assert.doesNotMatch(launch, /bash -c/);
});


test("the failure issue is told which artifact the run was about (#1938)", () => {
  // The title reads "[Daily Failure] @stable tests failed on <date> (<image>)", and with
  // nothing passed it rendered "()" — measured against the destination before the VM
  // lane's switch was turned on (github.ibm.com/Langflow/e2e-qa#4). Slack, the platform
  // POST and run-metadata.json all carried the version; the issue, which triage opens
  // first, did not, because LANGFLOW_VERSION is a shell variable and the child is a
  // separate process.
  const src = readFileSync(SCRIPT, "utf8");
  const block = src.slice(
    src.indexOf('log "Opening the failure issue"'),
    src.indexOf("node scripts/create-failure-issue.mjs"),
  );
  assert.ok(block.length > 0, "could not find the issue-creation block");
  assert.match(block, /IMAGE="\$\{IMAGE:-\$LANGFLOW_VERSION\}"/,
    "the issue is created without naming the artifact the run served");

  // The default is what makes it true on the VM: that lane serves a wheel and has no
  // image ref, so the resolved version is the identifier. A lane that does serve an
  // image overrides IMAGE and keeps its own.
  const consumers = ["create-failure-issue.mjs", "notify-slack.mjs"];
  for (const c of consumers) {
    const upTo = src.slice(0, src.indexOf(c));
    const tail = upTo.slice(-600);
    assert.match(tail, /LANGFLOW_VERSION|IMAGE=/, `${c} is invoked without the version in scope`);
  }
});


test("only one lane opens the umbrella for a red day (#1940)", () => {
  // The cut, 2026-09-20: the VM's run opens the umbrella at the destination. Two
  // issues in two repositories for one verdict is the "two voices" the plan calls
  // worse than none, so this lane lost the two axes the VM covers.
  const wf = readFileSync(join(REPO_ROOT, ".github/workflows/daily-stable.yml"), "utf8");
  const step = wf.slice(wf.indexOf("- name: Create issue on failure"));
  const cond = step.split("\n").find((l) => l.trim().startsWith("if:"));
  assert.ok(cond, "the issue step lost its condition");

  assert.ok(
    !cond.includes("needs.test.result == 'failure'"),
    "this lane still opens an umbrella for a red day, which the VM now owns",
  );
  // Everything else STAYS, and the distinction is the one that matters: each lane's
  // condition is about ITS OWN run. A run here that executes zero tests is invisible to
  // the VM, which only knows its own — so this lane keeps reporting when it lies
  // (#1012), and its two guard alarms (#1800, #1812/#1176) keep their surface.
  for (const kept of ["runguard.outputs.empty", "fail_recommended", "listing_verified", "listing_missing"]) {
    assert.ok(cond.includes(kept), `the guard alarm was dropped with the overlap: ${kept}`);
  }
});


test("the tag follows the verdict: this lane no longer removes @stable (#1942)", () => {
  // The cut gave the VM the umbrella. The tag decides WHAT the authoritative lane
  // runs, so leaving the removal here would let a lane whose verdict no longer counts
  // shrink the VM's selection — a spec red here and green there would lose its tag,
  // and coverage would leave without the source of truth asking.
  const wf = readFileSync(join(REPO_ROOT, ".github/workflows/daily-stable.yml"), "utf8");
  assert.ok(
    !/^\s*-\s*name:\s*Auto-remove @stable/m.test(wf),
    "daily-stable still removes @stable, which now belongs to the lane that owns the verdict",
  );
  // The step's outputs fed the issue body; a dangling reference would render as empty
  // and read as "the auto-removal ran and found nothing".
  assert.ok(!wf.includes("steps.auto_remove"), "a reference to the removed step survived");

  // The mechanism itself survives on the lane that owns the verdict: the VM calls the
  // same three scripts inline (#1945). The composite action that wrapped them left
  // with its last caller, the retired weekly lane (#2171).
  // Matched on the CALL, over non-comment lines: a comment naming a script would
  // otherwise keep this green after the call itself was deleted.
  const code = readFileSync(SCRIPT, "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  for (const call of [
    /npx ts-node scripts\/remove-stable-from-failures\.ts/,
    /node scripts\/format-auto-remove-summary\.mjs/,
    /node scripts\/auto-remove-commit-paths\.mjs paths/,
    /node scripts\/auto-remove-commit-paths\.mjs verify/,
  ]) {
    assert.match(code, call, `the VM lane stopped calling ${call.source}`);
  }
});


// --- The write half of the verdict (#1945) ---------------------------------

test("the @stable removal is off by default, and only a literal 1 turns it on", () => {
  // It commits to `main`. #1725 measured four switches that fall the UNSAFE way on a
  // typo; this is the one where that would mean coverage leaving without anyone
  // asking, so the comparison is against "1" and the default is off.
  const sh = readFileSync(SCRIPT, "utf8");
  assert.match(sh, /^AUTO_REMOVE="\$\{AUTO_REMOVE:-0\}"$/m, "the removal is not off by default");
  assert.match(sh, /\[ "\$AUTO_REMOVE" = "1" \]/, "the guard is not a literal comparison against 1");
});

test("the removal is pushed to the source, never to the mirror this clone reads", () => {
  // A commit written to the destination is content the source does not have: the sync
  // guard records `diverged` and mirroring STOPS. That is worse than reverting, and it
  // is why the write goes to the source and comes back on the next cycle.
  const sh = readFileSync(SCRIPT, "utf8");
  const fn = sh.slice(sh.indexOf("auto_remove_commit() {"));
  assert.ok(!/github\.ibm\.com/.test(fn), "the removal names the destination host");
  assert.match(
    fn,
    /push -q "\$SOURCE_REMOTE_URL" "HEAD:\$SOURCE_PUSH_BRANCH"/,
    "the push does not name the source remote and its branch",
  );
  assert.ok(
    !/push[^\n]*\borigin\b/.test(fn),
    "the removal pushes to `origin`, which on this machine is the read-only mirror",
  );
  // And it is replayed first: the checkout trails the source by up to a mirror cycle,
  // so a bare push — which is right on the Actions lane — is wrong here.
  assert.ok(
    fn.indexOf('rebase -q "$target_sha"') < fn.indexOf("push -q"),
    "the removal is pushed without being replayed onto the source's main",
  );
  // And the replay names a SHA resolved once, never `FETCH_HEAD` directly: that is
  // shared mutable state in this clone, and since #1947 a timer fetches into the same
  // one. A fetch landing in between would replay the removal onto what it brought.
  // Counted over the CODE, not the file: the comment that explains this rule spells
  // the name too, and a pin that a correct comment can fail is the #1716 trap.
  const fnCode = fn.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.equal(
    (fnCode.match(/FETCH_HEAD/g) || []).length,
    1,
    "FETCH_HEAD is read more than once, so a concurrent fetch can change it mid-flight",
  );
  // And the replay is BOUNDED before it happens. Without this, a clone sitting on any
  // branch the source does not contain gets its whole branch lifted onto the target.
  assert.ok(
    fn.indexOf("merge-base --is-ancestor") < fn.indexOf('rebase -q "$target_sha"'),
    "the replay is not bounded to the commit just made",
  );
  // The credential reaches git through the environment, not the command line: `-c`
  // would leave it in /proc/<pid>/cmdline for any local user while the call lasts.
  assert.ok(!/-c http\.extraheader/.test(fn), "the credential is passed on the command line");
  assert.match(fn, /GIT_CONFIG_VALUE_0="\$auth"/, "the credential does not reach git at all");
});

test("the umbrella is told what the removal did, and the removal happens first", () => {
  // #1822: the default reads as "done", so the three states have to be distinguishable
  // — and the body cannot report a removal that has not run yet.
  const sh = readFileSync(SCRIPT, "utf8");
  const publish = sh.slice(sh.indexOf("phase_publish() {"));
  assert.ok(
    publish.indexOf("\n  auto_remove_stable\n") < publish.indexOf("create-failure-issue.mjs"),
    "the umbrella is built before the removal it reports on",
  );
  for (const key of ["AUTO_REMOVE_STATUS", "AUTO_REMOVE_SUMMARY", "AUTO_REMOVE_OUTCOME"]) {
    assert.ok(
      new RegExp(`${key}="\\$${key}"`).test(publish),
      `${key} never reaches create-failure-issue.mjs, so that state is unsayable`,
    );
  }
});

/** A source (bare) and a clone of it, shaped like the lane's: spec, checklist, script. */
function lanePair(label) {
  const dir = makeTempDir(label);
  const source = join(dir, "source.git");
  const work = join(dir, "work");
  // The developer's own ~/.gitconfig is kept out: `commit.gpgsign = true` took four
  // behavioural tests down in setup once, invisibly in CI (#1822).
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", source], { env });
  execFileSync("git", ["clone", "-q", source, work], { env });
  mkdirSync(join(work, "tests"), { recursive: true });
  writeFileSync(join(work, "tests/x.spec.ts"), "test('one @stable thing', () => {});\n");
  writeFileSync(join(work, "QA-CHECKLIST.md"), "# checklist\n");
  writeFileSync(
    join(work, "package.json"),
    JSON.stringify({ name: "lane", version: "1.0.0", scripts: { "coverage:summary": "true" } }),
  );
  git(work, "add", "-A");
  git(work, "commit", "-qm", "init");
  git(work, "push", "-q", "origin", "HEAD:main");
  const result = join(dir, "auto-remove-result.json");
  writeFileSync(
    result,
    JSON.stringify({ status: "removed", removed: [{ file: "tests/x.spec.ts", test: "one thing" }], exempt: [] }),
  );
  return { dir, source, work, result, git, env };
}

function commitRemoval({ work, source, result, env }) {
  return sourced(
    [
      `REPO_DIR=${JSON.stringify(work)}`,
      `SOURCE_REMOTE_URL=${JSON.stringify(source)}`,
      `SOURCE_PUSH_TOKEN=not-a-real-token`,
      `RUN_ID=test-run`,
      `set +e; auto_remove_commit ${JSON.stringify(result)}; echo "EXIT=$?"`,
    ].join("\n"),
    env,
  );
}

test("a removal that lands reaches the source, replayed onto its main", () => {
  const lane = lanePair("auto-remove-ok");
  writeFileSync(join(lane.work, "tests/x.spec.ts"), "test('one thing', () => {});\n");

  const r = commitRemoval(lane);
  assert.match(r.stdout, /EXIT=0/, `the removal did not land:\n${r.stdout}\n${r.stderr}`);

  const subject = lane.git(lane.source, "log", "-1", "--format=%s", "main").trim();
  assert.match(subject, /auto-remove @stable from 1 hard-failing test\(s\)/);
  assert.match(subject, /\[skip ci\]/, "the commit would trigger CI on the source");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a removal that cannot replay leaves the clone exactly as it was", () => {
  // The property that protects the NEXT morning. The wrapper does `git pull --ff-only`
  // before the run, so a commit that never reached the source would make it refuse —
  // and the daily would break on a machine nobody is watching, which is the failure
  // this task exists to stop repeating.
  const lane = lanePair("auto-remove-conflict");
  const other = join(lane.dir, "other");
  execFileSync("git", ["clone", "-q", lane.source, other], { env: lane.env });
  writeFileSync(join(other, "tests/x.spec.ts"), "test('someone else edited this line', () => {});\n");
  lane.git(other, "commit", "-aqm", "conflicting");
  lane.git(other, "push", "-q", "origin", "HEAD:main");

  const before = lane.git(lane.work, "rev-parse", "HEAD").trim();
  writeFileSync(join(lane.work, "tests/x.spec.ts"), "test('one thing', () => {});\n");

  const r = commitRemoval(lane);
  assert.match(r.stdout, /EXIT=1/, "a removal that cannot replay reported success");
  assert.equal(lane.git(lane.work, "rev-parse", "HEAD").trim(), before, "a commit was left behind");
  assert.equal(lane.git(lane.work, "status", "--porcelain").trim(), "", "the working tree was left dirty");
  rmSync(lane.dir, { recursive: true, force: true });
});

/**
 * A source (bare) holding the two tracked history files, a clone of it, and a ledger
 * the run has just appended to — the shape history_to_source works on (#2164).
 */
const ROW = (run, date = "2026-10-05", workflow = "daily-stable-vm") => JSON.stringify({ version: 1, date, workflow, run_id: run, totals: { passed: 1 } });
function historyPair(label, { sourceExtra = "", sourceTweak = null } = {}) {
  const dir = makeTempDir(label);
  const source = join(dir, "source.git");
  const work = join(dir, "work");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", source], { env });
  execFileSync("git", ["clone", "-q", source, work], { env });
  mkdirSync(join(work, "reports"), { recursive: true });
  writeFileSync(join(work, "reports/daily-history.jsonl"), ROW("100", "2026-10-01", "daily-stable") + "\n");
  writeFileSync(join(work, "reports/token-history.jsonl"), ROW("100", "2026-10-01", "daily-stable") + "\n");
  git(work, "add", "-A");
  git(work, "commit", "-qm", "init");
  git(work, "push", "-q", "origin", "HEAD:main");
  if (sourceExtra) {
    // Yesterday's row reached the source and not this clone: a lagging mirror.
    const other = join(dir, "other");
    execFileSync("git", ["clone", "-q", source, other], { env });
    writeFileSync(join(other, "reports/daily-history.jsonl"), readFileSync(join(other, "reports/daily-history.jsonl"), "utf8") + sourceExtra + "\n");
    git(other, "commit", "-aqm", "yesterday");
    git(other, "push", "-q", "origin", "HEAD:main");
  }
  if (sourceTweak) {
    // A change on the source the clone does not have, made by someone else's commit.
    const other = join(dir, "tweak");
    execFileSync("git", ["clone", "-q", source, other], { env });
    sourceTweak(other);
    git(other, "add", "-A");
    git(other, "commit", "-qm", "tweak");
    git(other, "push", "-q", "origin", "HEAD:main");
  }
  // The mirror-freshness timer's FETCH_HEAD (#1972): the send must not overwrite it.
  writeFileSync(join(work, ".git", "FETCH_HEAD"), "sentinel-from-the-freshness-timer\n");
  const ledger = join(dir, "ledger");
  mkdirSync(ledger);
  writeFileSync(join(ledger, "daily-history.jsonl"), ROW("old-1", "2026-09-30") + "\n");
  writeFileSync(join(ledger, "token-history.jsonl"), ROW("old-1", "2026-09-30") + "\n");
  return { dir, source, work, ledger, git, env };
}

function sendHistory({ work, source, ledger, env, dir }, { run = "20261005T080000Z", sw = "1", url = null, append = true } = {}) {
  if (append) {
    for (const f of ["daily-history.jsonl", "token-history.jsonl"]) {
      writeFileSync(join(ledger, f), readFileSync(join(ledger, f), "utf8") + ROW(run) + "\n");
    }
  }
  const runDir = join(dir, "run");
  mkdirSync(runDir, { recursive: true });
  return sourced(
    [
      `REPO_DIR=${JSON.stringify(work)}`,
      `SOURCE_REMOTE_URL=${JSON.stringify(url ?? source)}`,
      `SOURCE_PUSH_TOKEN=not-a-real-token`,
      `RUN_ID=${run} RUN_DIR=${JSON.stringify(runDir)} WORKFLOW_ID=daily-stable-vm`,
      `KEEP_LEDGER=1 EVENT_NAME=schedule LEDGER_DIR=${JSON.stringify(ledger)}`,
      `LEDGER_HISTORY=${JSON.stringify(join(ledger, "daily-history.jsonl"))} LEDGER_TOKENS=${JSON.stringify(join(ledger, "token-history.jsonl"))}`,
      `HISTORY_LINES_BEFORE=1 TOKENS_LINES_BEFORE=1 HISTORY_TO_SOURCE=${sw}`,
      `set +e; history_to_source; echo "EXIT=$?"`,
    ].join("\n"),
    env,
  );
}

const cloneState = (lane) => [
  lane.git(lane.work, "rev-parse", "HEAD").trim(),
  lane.git(lane.work, "status", "--porcelain").trim(),
  lane.git(lane.work, "for-each-ref", "refs/e2e-history").trim(),
  readFileSync(join(lane.work, ".git", "FETCH_HEAD"), "utf8"),
];

test("the run's ledger rows reach the source's main, and the clone is not touched (#2164)", () => {
  const lane = historyPair("history-ok");
  const before = cloneState(lane);
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /history: sent: 2 file\(s\)/);
  for (const f of ["daily-history", "token-history"]) {
    const onMain = lane.git(lane.source, "show", `main:reports/${f}.jsonl`);
    assert.equal(onMain, ROW("100", "2026-10-01", "daily-stable") + "\n" + ROW("20261005T080000Z") + "\n", `${f} on main`);
  }
  const subject = lane.git(lane.source, "log", "-1", "--format=%s|%an", "main").trim();
  assert.match(subject, /^chore\(history\): record vm daily 20261005T080000Z \[skip ci\]\|langflow-e2e vm daily$/);
  assert.deepEqual(cloneState(lane), before, "the clone's HEAD, tree or refs changed");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a lagging mirror does not conflict: the row lands after the source's own last row", () => {
  // The clone lacks yesterday's row and the source has it. A rebased append would
  // conflict here; a commit built on the source's main cannot.
  const lane = historyPair("history-lag", { sourceExtra: ROW("20261002T080000Z", "2026-10-02") });
  // Here the clone's HEAD is NOT the source's main, so a checkout or a reset would show.
  const before = cloneState(lane);
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  const rows = lane.git(lane.source, "show", "main:reports/daily-history.jsonl").trim().split("\n").map((l) => JSON.parse(l).run_id);
  assert.deepEqual(rows, ["100", "20261002T080000Z", "20261005T080000Z"]);
  assert.deepEqual(cloneState(lane), before, "the clone's HEAD, tree or refs changed");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a row already on main is not written twice", () => {
  const lane = historyPair("history-rerun");
  assert.match(sendHistory(lane).stdout, /EXIT=0/);
  const tip = lane.git(lane.source, "rev-parse", "main").trim();
  const r = sendHistory(lane, { append: false });
  assert.match(r.stdout, /EXIT=0/);
  assert.match(r.stdout, /already on main/);
  assert.equal(lane.git(lane.source, "rev-parse", "main").trim(), tip, "a second commit was pushed");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a push refused because main moved is retried once from the new tip (#2168 review)", () => {
  // A pre-receive hook refuses the first push only, the way a commit landing between
  // the fetch and the push would make the source refuse a non-fast-forward.
  const lane = historyPair("history-retry");
  const hook = join(lane.source, "hooks", "pre-receive");
  writeFileSync(hook, `#!/bin/sh\nf=${JSON.stringify(join(lane.dir, "refused-once"))}\n[ -e "$f" ] && exit 0\ntouch "$f"; echo refused >&2; exit 1\n`, { mode: 0o755 });
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  assert.match(lane.git(lane.source, "show", "main:reports/daily-history.jsonl"), /20261005T080000Z/);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a day with no token row sends the daily row alone", () => {
  const lane = historyPair("history-daily-only");
  writeFileSync(join(lane.ledger, "daily-history.jsonl"), readFileSync(join(lane.ledger, "daily-history.jsonl"), "utf8") + ROW("20261005T080000Z") + "\n");
  const r = sendHistory(lane, { append: false });
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /sent: 1 file\(s\)/);
  assert.doesNotMatch(lane.git(lane.source, "show", "main:reports/token-history.jsonl"), /20261005T080000Z/);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a row followed by a blank line is refused: only exactly one new line is published (#2168 review)", () => {
  const lane = historyPair("history-blank");
  writeFileSync(join(lane.ledger, "daily-history.jsonl"), readFileSync(join(lane.ledger, "daily-history.jsonl"), "utf8") + ROW("20261005T080000Z") + "\n\n");
  const tip = lane.git(lane.source, "rev-parse", "main").trim();
  const r = sendHistory(lane, { append: false });
  assert.match(r.stdout, /EXIT=1/);
  assert.match(r.stdout, /not exactly one row/);
  assert.equal(lane.git(lane.source, "rev-parse", "main").trim(), tip);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a ledger addition that is not exactly this run's row is refused, and nothing is pushed", () => {
  const lane = historyPair("history-foreign");
  writeFileSync(join(lane.ledger, "daily-history.jsonl"), readFileSync(join(lane.ledger, "daily-history.jsonl"), "utf8") + ROW("someone-else") + "\n");
  const tip = lane.git(lane.source, "rev-parse", "main").trim();
  const r = sendHistory(lane, { append: false });
  assert.match(r.stdout, /EXIT=1/);
  assert.match(r.stdout, /NOT SENT: the ledger gained something other than exactly one daily-history row/);
  assert.equal(lane.git(lane.source, "rev-parse", "main").trim(), tip);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("off by default and off unless strictly 1: nothing is fetched or pushed", () => {
  const lane = historyPair("history-off");
  const tip = lane.git(lane.source, "rev-parse", "main").trim();
  const r = sendHistory(lane, { sw: "0" });
  assert.match(r.stdout, /EXIT=0/);
  assert.doesNotMatch(r.stdout, /history:/);
  assert.equal(lane.git(lane.source, "rev-parse", "main").trim(), tip);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a source it cannot read says so, keeps the rows in the ledger, and leaves the clone as it was", () => {
  const lane = historyPair("history-refused");
  const before = cloneState(lane);
  const r = sendHistory(lane, { url: join(lane.dir, "no-such-source.git") });
  assert.match(r.stdout, /EXIT=1/);
  assert.match(r.stdout, /NOT SENT: could not read main on the source/);
  assert.deepEqual(cloneState(lane), before, "a failed send left something behind in the clone");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a file on main that ends without a newline gets one, so the row never fuses with its last line (#2168 review)", () => {
  const lane = historyPair("history-no-eol", {
    sourceTweak: (other) => writeFileSync(join(other, "reports/daily-history.jsonl"), ROW("100", "2026-10-01", "daily-stable")),
  });
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  assert.equal(
    lane.git(lane.source, "show", "main:reports/daily-history.jsonl"),
    ROW("100", "2026-10-01", "daily-stable") + "\n" + ROW("20261005T080000Z") + "\n",
  );
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a tracked file missing on main fails closed and pushes nothing, not half the write (#2168 review)", () => {
  const lane = historyPair("history-missing-file", {
    sourceTweak: (other) => rmSync(join(other, "reports/token-history.jsonl")),
  });
  const tip = lane.git(lane.source, "rev-parse", "main").trim();
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=1/);
  assert.match(r.stdout, /NOT SENT: reports\/token-history\.jsonl does not exist on the source's main/);
  assert.equal(lane.git(lane.source, "rev-parse", "main").trim(), tip, "half the write was pushed");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("the private ref is the lane's own: another lane's ref in the shared clone survives the send (#2168 review)", () => {
  // The shadow and on-demand runs share this clone's refs and do not hold the daily's
  // lock; a cleanup of one shared name would pull the ref out from under them.
  const lane = historyPair("history-other-lane");
  // The name the on-demand lane itself would use, from the function, not spelled here.
  const otherRef = sourced("WORKFLOW_ID=on-demand-stable; history_ref", lane.env).stdout.trim();
  assert.match(otherRef, /^refs\/e2e-history\/./);
  lane.git(lane.work, "update-ref", otherRef, lane.git(lane.work, "rev-parse", "HEAD").trim());
  const r = sendHistory(lane);
  assert.match(r.stdout, /EXIT=0/, `${r.stdout}\n${r.stderr}`);
  assert.equal(lane.git(lane.work, "for-each-ref", "--format=%(refname)", "refs/e2e-history").trim(), otherRef);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("an unmeasured day still produces a state the umbrella can say", () => {
  // The ordinary day: nothing measured, nothing to remove. It has to come out of the
  // function as `none`/`success` — a PAIR — because an empty status means "not
  // tracked" downstream and would be read as "the removal ran and found nothing"
  // (#1822). Exercised with the remover stubbed, so this covers the wiring rather
  // than the decision, which has its own tests.
  //
  // Written first as a pin on a `set -e` trap that is not one: `[ … ] && wedged=…`
  // failing MID-function does not abort under errexit — only the last command's
  // status becomes the function's. Measured by reintroducing the idiom: the test
  // passed both ways, which is a test protecting nothing. The `if` form stayed for
  // legibility; the assertion below is what actually has teeth.
  // A clean clone of its own: since the precondition below rejects a dirty tree, using
  // the real repository here would make this test fail whenever the checkout is mid-work.
  const lane = lanePair("auto-remove-unmeasured");
  const dir = lane.dir;
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "npx"),
    '#!/bin/sh\necho \'{"status":"none","removed":[],"exempt":[]}\'\n',
    { mode: 0o755 },
  );
  const r = sourced(
    [
      `REPO_DIR=${JSON.stringify(lane.work)}`,
      `RUN_DIR=${JSON.stringify(dir)}`,
      `AUTO_REMOVE=1 CREATE_ISSUE=1 EVENT_NAME=schedule TEST_JOB_FAILED=1`,
      `unset LIVENESS_MEASURED LIVENESS_WEDGED`,
      `auto_remove_stable; echo "EXIT=$? STATUS=$AUTO_REMOVE_STATUS OUTCOME=$AUTO_REMOVE_OUTCOME"`,
    ].join("\n"),
    { ...lane.env, PATH: `${bin}:${process.env.PATH}` },
  );
  assert.match(r.stdout, /EXIT=0 STATUS=none OUTCOME=success/, `${r.stdout}\n${r.stderr}`);
  rmSync(dir, { recursive: true, force: true });
});

test("a clone holding commits the source does not refuses, instead of pushing them", () => {
  // The review's first finding, and the scenario is the one the gate schedules: the
  // provoked failure runs on a BRANCH. `git rebase FETCH_HEAD` replays everything from
  // the merge base, so without a bound the push carries that whole branch onto the
  // target — unreviewed, and with `[skip ci]` on the tip so nothing looks at it.
  const lane = lanePair("auto-remove-ahead");
  // A commit the source has never seen, exactly as a working branch would have.
  writeFileSync(join(lane.work, "tests/unrelated.spec.ts"), "test('mine', () => {});\n");
  lane.git(lane.work, "add", "tests/unrelated.spec.ts");
  lane.git(lane.work, "commit", "-qm", "work in progress");
  const before = lane.git(lane.work, "rev-parse", "HEAD").trim();
  writeFileSync(join(lane.work, "tests/x.spec.ts"), "test('one thing', () => {});\n");

  const r = commitRemoval(lane);
  assert.match(r.stdout, /EXIT=1/, "the removal pushed from a clone the source is behind");
  assert.match(r.stderr, /replaying would push them too/, `unexpected reason:\n${r.stderr}`);
  assert.equal(lane.git(lane.work, "rev-parse", "HEAD").trim(), before, "a commit was left behind");
  assert.equal(
    lane.git(lane.source, "log", "--oneline", "main").trim().split("\n").length,
    1,
    "the unrelated commit reached the source",
  );
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a failed checklist regeneration leaves the clone exactly as it was", () => {
  // The one exit that did not restore. By this point the remover has already rewritten
  // the specs, so returning without a reset leaves a dirty tree — and the wrapper's
  // `git pull --ff-only` refuses the next morning, on a machine nobody is watching.
  const lane = lanePair("auto-remove-coverage-fails");
  writeFileSync(
    join(lane.work, "package.json"),
    JSON.stringify({ name: "lane", version: "1.0.0", scripts: { "coverage:summary": "exit 3" } }),
  );
  lane.git(lane.work, "commit", "-aqm", "a checklist step that fails");
  lane.git(lane.work, "push", "-q", "origin", "HEAD:main");
  const before = lane.git(lane.work, "rev-parse", "HEAD").trim();
  writeFileSync(join(lane.work, "tests/x.spec.ts"), "test('one thing', () => {});\n");

  const r = commitRemoval(lane);
  assert.match(r.stdout, /EXIT=1/, "a failed regeneration reported success");
  assert.equal(lane.git(lane.work, "rev-parse", "HEAD").trim(), before, "a commit was left behind");
  assert.equal(lane.git(lane.work, "status", "--porcelain").trim(), "", "the removal's edits were left on disk");
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a remover that dies half-way leaves nothing behind, and the umbrella still hears", () => {
  // It writes file by file, so a throw on the third spec leaves the first two rewritten.
  // Two things have to hold: the tree goes back, and the state is SAYABLE — an empty
  // status reads as "not tracked" downstream (#1822), and on a fail-soft lane that
  // would make a crashed remover invisible outside the log.
  const lane = lanePair("auto-remove-crash");
  const bin = join(lane.dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "npx"),
    `#!/bin/sh\nprintf 'half a removal\\n' > ${JSON.stringify(join(lane.work, "tests/x.spec.ts"))}\nexit 7\n`,
    { mode: 0o755 },
  );
  const r = sourced(
    [
      `REPO_DIR=${JSON.stringify(lane.work)}`,
      `RUN_DIR=${JSON.stringify(lane.dir)}`,
      `AUTO_REMOVE=1 CREATE_ISSUE=1 EVENT_NAME=schedule TEST_JOB_FAILED=1`,
      `auto_remove_stable; echo "EXIT=$? STATUS=$AUTO_REMOVE_STATUS OUTCOME=$AUTO_REMOVE_OUTCOME"`,
    ].join("\n"),
    { ...lane.env, PATH: `${bin}:${process.env.PATH}` },
  );
  assert.match(r.stdout, /EXIT=0 STATUS=error OUTCOME=failure/, `${r.stdout}\n${r.stderr}`);
  assert.equal(
    lane.git(lane.work, "status", "--porcelain").trim(),
    "",
    "the half-written removal was left on disk for tomorrow's pull to trip over",
  );
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a clone with uncommitted changes refuses before the removal writes anything", () => {
  // Measured in the field, 2026-09-21: with one tracked file modified the removal ran,
  // the commit landed, and `git rebase` then refused — "cannot rebase: You have
  // unstaged changes" — losing the day's removal at the last step, after all the work.
  // Checking first also keeps the restores honest: `reset --hard` may only discard what
  // this function created.
  const lane = lanePair("auto-remove-dirty");
  const bin = join(lane.dir, "bin");
  mkdirSync(bin, { recursive: true });
  // A remover that would leave a trace if it ever ran.
  writeFileSync(
    join(bin, "npx"),
    `#!/bin/sh\ntouch ${JSON.stringify(join(lane.dir, "remover-ran"))}\necho '{"status":"none","removed":[],"exempt":[]}'\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(lane.work, "QA-CHECKLIST.md"), "# someone was editing this\n");

  const r = sourced(
    [
      `REPO_DIR=${JSON.stringify(lane.work)}`,
      `RUN_DIR=${JSON.stringify(lane.dir)}`,
      `AUTO_REMOVE=1 CREATE_ISSUE=1 EVENT_NAME=schedule TEST_JOB_FAILED=1`,
      `auto_remove_stable; echo "EXIT=$? STATUS=$AUTO_REMOVE_STATUS OUTCOME=$AUTO_REMOVE_OUTCOME"`,
    ].join("\n"),
    { ...lane.env, PATH: `${bin}:${process.env.PATH}` },
  );
  assert.match(r.stdout, /EXIT=0 STATUS=error OUTCOME=failure/, `${r.stdout}\n${r.stderr}`);
  assert.ok(!existsSync(join(lane.dir, "remover-ran")), "the removal ran on a dirty clone");
  // And the edit is still there: refusing must not be a way to lose someone's work.
  assert.match(readFileSync(join(lane.work, "QA-CHECKLIST.md"), "utf8"), /someone was editing/);
  rmSync(lane.dir, { recursive: true, force: true });
});

test("a refused umbrella credential stops the run; a blip and a crash do not (#1950)", () => {
  // Behavioural, because the first version of this was a grep for the literal
  // `PIPESTATUS[0]` — and the code it approved was dead: `node … | tee … || true`
  // resets PIPESTATUS with the `true`, so the status read afterwards was always 0 and
  // the fatal branch could never fire. A test that reads the source cannot see that.
  const dir = makeTempDir("issue-credential");
  mkdirSync(join(dir, "logs"), { recursive: true });
  const stub = join(dir, "stub");

  const run = (exitCode, message = "stubbed") => {
    writeFileSync(stub, `#!/bin/sh\necho ${JSON.stringify(message)}\nexit ${exitCode}\n`, { mode: 0o755 });
    return sourced(
      [
        `RUN_DIR=${JSON.stringify(dir)}`,
        `ISSUE_CREDENTIAL_BIN=${JSON.stringify(stub)}`,
        `set +e; verify_issue_credential; echo "EXIT=$?"`,
      ].join("\n"),
    );
  };

  const ok = run(0, "ok: expires in 89 day(s)");
  assert.match(ok.stdout, /EXIT=0/);
  assert.match(ok.stdout, /expires in 89/, "the verdict never reached the run log");

  // 3, and only 3, is the refusal — the run stops.
  const refused = run(3, "REFUSED: the credential cannot reach the repository");
  assert.doesNotMatch(refused.stdout, /EXIT=0/, "a refused credential let the run continue");
  assert.match(refused.stderr, /was refused/);

  // 2 is "could not tell" and 1 is node crashing. Neither may cost a day of data, and
  // both have to be audible — through `warn`, which is how every other preflight
  // concern surfaces.
  for (const code of [2, 1]) {
    const soft = run(code, "UNKNOWN: no answer");
    assert.match(soft.stdout, /EXIT=0/, `exit ${code} stopped the run`);
    assert.match(soft.stderr, /::warning::.*could not be confirmed/, `exit ${code} was not warned about`);
  }

  // And the answer is kept where a triage looks.
  assert.match(readFileSync(join(dir, "logs", "issue-credential.log"), "utf8"), /UNKNOWN|ok:/);
  rmSync(dir, { recursive: true, force: true });
});

test("the credential is only asked about where there is an umbrella to open (#1950)", () => {
  const sh = readFileSync(SCRIPT, "utf8");
  assert.match(sh, /^CHECK_ISSUE_CREDENTIAL="\$\{CHECK_ISSUE_CREDENTIAL:-1\}"$/m);
  const preflight = sh.slice(sh.indexOf("phase_preflight() {"), sh.indexOf("phase_services() {"));
  const start = preflight.indexOf('if [ "$CHECK_ISSUE_CREDENTIAL" = "1" ]');
  assert.ok(start >= 0, "the credential is never checked");
  const block = preflight.slice(start, preflight.indexOf("\n  fi\n", start));
  assert.match(block, /\[ "\$CREATE_ISSUE" = "1" \]/, "it would stop a run that opens no issue");
});

test("the preflight asks whether the suite is current, and does not die on the answer (#1947)", () => {
  // The silence this removes cost two days recorded as measured and NOT comparable, so
  // the question is asked ON by default — unlike the publish switches, it changes
  // nothing about the run.
  const sh = readFileSync(SCRIPT, "utf8");
  assert.match(sh, /^CHECK_MIRROR="\$\{CHECK_MIRROR:-1\}"$/m, "the check is off by default");

  const preflight = sh.slice(sh.indexOf("phase_preflight() {"), sh.indexOf("phase_services() {"));
  assert.match(preflight, /check-mirror-freshness\.mjs/, "the preflight never asks the question");

  // And the answer is kept where a triage two days later will look. Asked before the
  // run directory existed, it went to the console only — the reconstruction this check
  // exists to prevent, reintroduced by the check itself.
  assert.ok(
    preflight.indexOf('mkdir -p "$RUN_DIR"') < preflight.indexOf("check-mirror-freshness.mjs"),
    "the verdict is produced before there is anywhere to keep it",
  );
  assert.match(preflight, /mirror-freshness\.log/, "the verdict never reaches the evidence directory");

  // FAIL-SOFT, and this is the half that matters: a stale suite still produces a valid
  // run of that suite — it is the COMPARISON that is compromised. Dying here would
  // trade a day of data for a warning.
  // The block itself, not a window around the call: the preflight is full of `die`
  // lines that have nothing to do with this one, and a slice by character count picked
  // one up — a test that fails for a neighbour's reason is a test nobody trusts.
  const start = preflight.indexOf('if [ "$CHECK_MIRROR" = "1" ]');
  assert.ok(start >= 0, "the check is not behind its switch");
  const call = preflight.slice(start, preflight.indexOf("\n  fi\n", start));
  assert.ok(!/\bdie\b/.test(call), "a stale mirror aborts the run instead of reporting it");
  assert.match(call, /warn "/, "the answer reaches nobody");
});

// --- #1998: localhost must resolve to both loopback families on the target -------------

// What the probe prints: getaddrinfo's addresses for localhost, one per line.
const probed = (...addrs) => addrs.join("\n");

for (const [name, out, expected] of [
  ["both families", probed("::1", "127.0.0.1"), /^ok: /],
  ["Ubuntu's default /etc/hosts, where ::1 is only ip6-localhost", probed("127.0.0.1"), /^MISSING ::1: localhost resolves to 127\.0\.0\.1 only/],
  ["IPv6 only", probed("::1"), /^MISSING 127\.0\.0\.1: /],
  ["no answer at all", "", /^UNKNOWN: /],
]) {
  test(`localhost_verdict: ${name}`, () => {
    const r = sourced('localhost_verdict "$OUT"', { OUT: out });
    assert.equal(r.status, 0);
    assert.match(r.stdout.trim(), expected);
    assert.equal(r.stdout.trim().split("\n").length, 1, "one verdict line");
  });
}

test("a missing ::1 names the spec it falsifies and the line that fixes it", () => {
  // The whole value of the check is that a red ssrf spec is attributed on sight.
  const r = sourced('localhost_verdict "$OUT"', { OUT: probed("127.0.0.1") });
  assert.match(r.stdout, /model-provider-base-url-ssrf/);
  assert.match(r.stdout, /::1 localhost/);
});

for (const [name, targetOut, level] of [
  ["a target without ::1", probed("127.0.0.1"), "warn"],
  ["a target that cannot be asked", null, "warn"],
  ["a correct target", probed("::1", "127.0.0.1"), "info"],
]) {
  test(`check_target_localhost never fails the run, and records the verdict: ${name}`, () => {
    // Fail-soft by design: one spec's verdict is not worth a day of data. And written into
    // the run directory, because that is what a triage opens.
    const dir = makeTempDir("run-e2e-localhost-");
    mkdirSync(join(dir, "logs"));
    const stub = targetOut === null ? "target_ssh() { return 255; }" : `target_ssh() { printf '%s\\n' "$TARGET_OUT"; }`;
    const r = sourced(`RUN_DIR="$DIR"\n${stub}\ncheck_target_localhost; echo "rc=$?"`, { DIR: dir, TARGET_OUT: targetOut ?? "" });
    assert.match(r.stdout, /rc=0/);
    const logged = readFileSync(join(dir, "logs", "target-localhost.log"), "utf8").trim();
    assert.ok(logged.length > 0);
    if (level === "warn") assert.match(r.stderr, new RegExp(`::warning:: ${logged.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    else assert.match(r.stdout, /ok: localhost resolves to both/);
    rmSync(dir, { recursive: true, force: true });
  });
}

// --- lf-self.localhost: the MCP self-registration host must resolve on the target -------

for (const [name, out, expected] of [
  ["mapped to loopback", probed("127.0.0.1"), /^ok: /],
  ["mapped to both loopback families", probed("::1", "127.0.0.1"), /^ok: /],
  ["the QA VM before the hosts line, where the resolver errors", "UNRESOLVED", /^MISSING: /],
  ["mapped somewhere Langflow does not listen", probed("::1"), /^WRONG: /],
  ["no answer at all", "", /^UNKNOWN: /],
]) {
  test(`self_mcp_host_verdict: ${name}`, () => {
    const r = sourced('self_mcp_host_verdict "$OUT"', { OUT: out });
    assert.equal(r.status, 0);
    assert.match(r.stdout.trim(), expected);
    assert.equal(r.stdout.trim().split("\n").length, 1, "one verdict line");
  });
}

test("a missing self-registration host names the specs it falsifies and the line that fixes it", () => {
  const r = sourced('self_mcp_host_verdict "$OUT"', { OUT: "UNRESOLVED" });
  assert.match(r.stdout, /mcp-server\.spec\.ts/);
  assert.match(r.stdout, /127\.0\.0\.1 localhost/);
  assert.match(r.stdout, /ops\/systemd\/README\.md/);
});

for (const [name, targetOut, level] of [
  ["a target without the name", "UNRESOLVED", "warn"],
  ["a target that cannot be asked", null, "warn"],
  ["a correct target", probed("127.0.0.1"), "info"],
]) {
  test(`check_target_self_mcp_host never fails the run, and records the verdict: ${name}`, () => {
    const dir = makeTempDir("run-e2e-self-mcp-host-");
    mkdirSync(join(dir, "logs"));
    const stub = targetOut === null ? "target_ssh() { return 255; }" : `target_ssh() { printf '%s\\n' "$TARGET_OUT"; }`;
    const r = sourced(`RUN_DIR="$DIR"\n${stub}\ncheck_target_self_mcp_host; echo "rc=$?"`, { DIR: dir, TARGET_OUT: targetOut ?? "" });
    assert.match(r.stdout, /rc=0/);
    const logged = readFileSync(join(dir, "logs", "target-self-mcp-host.log"), "utf8").trim();
    assert.ok(logged.length > 0);
    if (level === "warn") assert.match(r.stderr, new RegExp(`::warning:: ${logged.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    else assert.match(r.stdout, /ok: lf-self\.localhost resolves to 127\.0\.0\.1/);
    rmSync(dir, { recursive: true, force: true });
  });
}

test("the self-registration host is asked in the preflight, after the run directory exists", () => {
  const body = readFileSync(SCRIPT, "utf8").split("\nphase_preflight() {")[1].split("\n}\n")[0];
  const mkdir = body.indexOf('mkdir -p "$RUN_DIR"/{logs');
  const call = body.indexOf("check_target_self_mcp_host");
  assert.ok(mkdir > 0 && call > mkdir, "check_target_self_mcp_host runs after the run directory is created");
});

test("the preflight asks the target, after the run directory exists", () => {
  // Before the mkdir there is nowhere to write the verdict; the first version of the
  // mirror check made exactly that mistake (#1947).
  const body = readFileSync(SCRIPT, "utf8").split("\nphase_preflight() {")[1].split("\n}\n")[0];
  const mkdir = body.indexOf('mkdir -p "$RUN_DIR"/{logs');
  const call = body.indexOf("check_target_localhost");
  assert.ok(mkdir > 0 && call > mkdir, "check_target_localhost runs after the run directory is created");
});

test("the probe asks the resolver the backend uses, not getent", () => {
  // getent drops ::1 on a host without global IPv6 even when /etc/hosts is right, so a
  // getent-based check warns on a correct machine -- measured on the QA VM (#1998).
  const r = sourced('printf "%s" "$LOCALHOST_PROBE"');
  assert.match(r.stdout, /^python3 -c .*socket\.getaddrinfo/);
  assert.doesNotMatch(r.stdout, /getent/);
});

// ---------------------------------------------------------------------------
// The QA Platform record (#2013)
// ---------------------------------------------------------------------------

test("phase_publish names langflow_image, which the platform requires", () => {
  // validatePayload rejects a non-string or empty `langflow_image`, and
  // build-run-payload.mjs reads it from the environment only. Before this the VM lane
  // passed everything BUT that field, so its payload arrived null and came back 400 —
  // silently, the POST being fail-soft. The absence is the defect, so the assertion is
  // on presence rather than on the value.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  // Through target_artifact since #2088, the one expression the history row uses too.
  assert.match(publish, /LANGFLOW_IMAGE="\$\(target_artifact\)"/,
    "phase_publish must pass LANGFLOW_IMAGE, and with a default the Actions lane can override");
});

test("the langflow_image of a source run describes the venv, even with LANGFLOW_IMAGE inherited", () => {
  // Until #2089 a caller's LANGFLOW_IMAGE won here, for "the Actions lane" — which does
  // not run this script (daily-stable.yml builds its own payload). What that override
  // actually allowed was a source run recording an image it never pulled, the moment a
  // shadow's wrapper exported one into the same shell. The kind decides now.
  const derived = sourced("target_artifact", { LANGFLOW_VERSION: "1.13.0.dev21", LANGFLOW_IMAGE: "" });
  assert.equal(derived.stdout, "pypi:langflow==1.13.0.dev21");

  const inherited = sourced("target_artifact", {
    LANGFLOW_VERSION: "1.13.0.dev21",
    LANGFLOW_IMAGE: "langflowai/langflow-nightly:1.13.0.dev21",
  });
  assert.equal(inherited.stdout, "pypi:langflow==1.13.0.dev21",
    "a source run must not name an image it never pulled");
});

test("the evidence is uploaded BEFORE the record that links to it", () => {
  // The platform stores evidence_artifact_url as given and never fetches it, so a
  // record written first advertises a report that may never arrive. Order is the only
  // thing keeping that link honest.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const upload = publish.indexOf("upload-evidence.mjs");
  const post = publish.indexOf('-X POST "$QA_PLATFORM_ENDPOINT"');
  assert.ok(upload > 0, "the evidence upload is missing from phase_publish");
  assert.ok(post > 0, "could not find the QA Platform POST");
  assert.ok(upload < post, "the upload must precede the POST that links to it");
});

test("the evidence upload cannot fail the run", () => {
  // #980's trade: evidence is an attachment to a verdict, and a storage outage must
  // not cost the day its verdict. phase_publish runs under `set -e`, so a bare
  // invocation would abort it and take the notifiers and the verdict with it.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const block = publish.slice(publish.indexOf("upload-evidence.mjs"));
  assert.match(block.slice(0, 400), /\|\|\s*warn/,
    "the upload must be `|| warn`, never bare, or a storage outage aborts the phase");
});

test("the evidence upload is gated on the same switch as the POST", () => {
  // A report in the bucket with no record pointing at it is 31 MB nothing references.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const upload = publish.indexOf("upload-evidence.mjs");
  const guard = publish.lastIndexOf('if [ "$POST_QA_PLATFORM" = "1" ]', upload);
  assert.ok(guard > 0 && guard < upload,
    "the upload must sit inside a POST_QA_PLATFORM guard");
});

test("phase_publish posts the token consumption after the run itself", () => {
  // The number does not exist when the run's POST goes out — it is known only once
  // every shard has finished and its artifacts have been gathered (#2017). Before this
  // the lane captured token data per shard and read it nowhere.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const runPost = publish.indexOf('-X POST "$QA_PLATFORM_ENDPOINT"');
  const tokenPost = publish.indexOf("post-token-payload.mjs");
  assert.ok(tokenPost > 0, "the token POST is missing from phase_publish");
  assert.ok(runPost > 0 && runPost < tokenPost, "the token POST must follow the run's own");
});

test("the token POST is gated on the switch and on a built payload", () => {
  // With no payload there is nothing to attach a tokens block TO, and merge-token-payload
  // would report payload_missing on a run whose report was simply never readable.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const guard = publish.slice(0, publish.indexOf("post-token-payload.mjs")).lastIndexOf('if [ "$POST_QA_PLATFORM" = "1" ]');
  const line = publish.slice(guard, publish.indexOf("post-token-payload.mjs"));
  assert.match(line, /PAYLOAD_BUILT.*=.*"true"/, "the token POST must also require a built payload");
});

test("the token POST reads the run's own directory, not a bare filename", () => {
  // merge-token-payload defaults every path to the working directory, which is the
  // repo root here — writing payload-with-tokens.json into the clone would leave the
  // tree dirty and the wrapper's next `git pull --ff-only` would refuse.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const block = publish.slice(publish.indexOf("Posting the token consumption"), publish.indexOf("post-token-payload.mjs"));
  for (const name of ["TOKENS_DIR", "TOKENS_SUMMARY_OUT", "PAYLOAD_IN", "PAYLOAD_OUT"]) {
    const m = block.match(new RegExp(`${name}="([^"]*)"`));
    assert.ok(m, `${name} is not set for the token POST`);
    assert.match(m[1], /^\$RUN_DIR\//, `${name} must live under $RUN_DIR, got ${m[1]}`);
  }
});

test("the token POST cannot abort the phase", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const after = publish.slice(publish.indexOf("post-token-payload.mjs"));
  assert.match(after.slice(0, 120), /\|\|\s*true/, "phase_publish runs under set -e — the token POST needs a guard");
});

test("#1904 a shard never inherits the clone's providers.json", () => {
  // Executed, not grepped: the function copies a real tree.
  const repo = makeTempDir("run-e2e-repo-");
  const run = makeTempDir("run-e2e-run-");
  const data = join(repo, "tests/helpers/provider-setup/data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "providers.json"), "[]");
  writeFileSync(join(data, "models.json"), "{}");
  mkdirSync(join(repo, "node_modules"));
  // `idx` in scope as run_shard provides it: the function's own `local idx="$1"
  // wd=".../shard-$idx"` expands `$idx` before assigning it, and relies on the caller's.
  // Assigned after the source, which sets both from its own location.
  const r = sourced(
    `REPO_DIR=${JSON.stringify(repo)}; RUN_DIR=${JSON.stringify(run)}; idx=1; prepare_shard_workdir 1`,
  );
  assert.equal(r.status, 0, r.stderr);
  const shardData = join(run, "shard-1/tests/helpers/provider-setup/data");
  assert.equal(existsSync(join(shardData, "providers.json")), false, "the clone's health record must not ride in");
  assert.equal(existsSync(join(shardData, "models.json")), true, "the rest of the tree is still copied");
});

test("the push credential warns on every answer and never stops the run (#2028)", () => {
  // The opposite of the umbrella's check above, on purpose: a refused push still leaves
  // an umbrella that names the removal it could not push, so dying here would give up
  // the day's verdict to protect the removal.
  const dir = makeTempDir("push-credential");
  mkdirSync(join(dir, "logs"), { recursive: true });
  const stub = join(dir, "stub");

  const run = (exitCode, message = "stubbed") => {
    writeFileSync(stub, `#!/bin/sh\necho ${JSON.stringify(message)}\nexit ${exitCode}\n`, { mode: 0o755 });
    return sourced(
      [
        `RUN_DIR=${JSON.stringify(dir)}`,
        `PUSH_CREDENTIAL_BIN=${JSON.stringify(stub)}`,
        `set +e; verify_push_credential; echo "EXIT=$?"`,
      ].join("\n"),
    );
  };

  const ok = run(0, "ok: expires in 87 day(s)");
  assert.match(ok.stdout, /EXIT=0/);
  assert.match(ok.stdout, /expires in 87/, "the verdict never reached the run log");
  assert.doesNotMatch(ok.stderr, /::warning::/, "a healthy credential was warned about");

  const refused = run(3, "REFUSED: SOURCE_PUSH_TOKEN is unset");
  assert.match(refused.stdout, /EXIT=0/, "a refused push credential stopped the run");
  assert.doesNotMatch(refused.stderr, /::error::/, "a refused push credential was raised as an error");
  assert.match(refused.stderr, /::warning::.*pushes to the source \(@stable removals, history rows\) was refused/);

  for (const code of [2, 1]) {
    const soft = run(code, "UNKNOWN: no answer");
    assert.match(soft.stdout, /EXIT=0/, `exit ${code} stopped the run`);
    assert.match(soft.stderr, /::warning::.*could not be confirmed/, `exit ${code} was not warned about`);
  }

  assert.match(readFileSync(join(dir, "logs", "push-credential.log"), "utf8"), /UNKNOWN/);
  rmSync(dir, { recursive: true, force: true });
});

test("the push credential is only asked about where a removal can be pushed (#2028)", () => {
  const sh = readFileSync(SCRIPT, "utf8");
  assert.match(sh, /^CHECK_PUSH_CREDENTIAL="\$\{CHECK_PUSH_CREDENTIAL:-1\}"$/m);
  const preflight = sh.slice(sh.indexOf("phase_preflight() {"), sh.indexOf("phase_services() {"));
  const start = preflight.indexOf('if [ "$CHECK_PUSH_CREDENTIAL" = "1" ]');
  assert.ok(start >= 0, "the push credential is never checked");
  const block = preflight.slice(start, preflight.indexOf("\n  fi\n", start));
  assert.match(block, /\[ "\$AUTO_REMOVE" = "1" \]/, "it would warn on a lane that pushes nothing");
  assert.match(block, /verify_push_credential/);
  // After the umbrella's check, which can stop the run: a run about to die over the
  // umbrella should not first spend a network call on the smaller question.
  assert.ok(start > preflight.indexOf("verify_issue_credential"), "asked before the check that can stop the run");
});

test("the umbrella's triage section is always written, and says so when it could not be built (#2031)", () => {
  const dir = makeTempDir("triage-summary");
  const ledger = join(dir, "ledger");
  mkdirSync(ledger, { recursive: true });
  const row = {
    date: "2026-09-21",
    run_id: "20260921T080025Z",
    totals: { passed: 1, failed: 0, flaky: 1, skipped: 0 },
    failures: [],
    flaky: [{ test: "wobbles", file: "w.spec.ts", line: 4, error_signature: "TimeoutError: x", infra_signature: null }],
  };
  writeFileSync(join(ledger, "daily-history.jsonl"), `${JSON.stringify(row)}\n`);
  writeFileSync(join(dir, "results.json"), JSON.stringify({ suites: [] }));

  const run = (runId, env = {}) =>
    sourced(
      [`RUN_DIR=${JSON.stringify(dir)}`, `RUN_ID=${runId}`, `set +e; build_triage_summary; echo "EXIT=$? FILE=$TRIAGE_MD_FILE"`].join("\n"),
      { LEDGER_DIR: ledger, KEEP_LEDGER: "1", EVENT_NAME: "schedule", ...env },
    );
  const summary = () => readFileSync(join(dir, "triage-summary.md"), "utf8");

  // The real builder and the real renderer, over a real ledger row.
  const ok = run(row.run_id);
  assert.match(ok.stdout, /EXIT=0 FILE=.*triage-summary\.md/, ok.stderr);
  assert.match(summary(), /### Triage dataset — computed from the ledger over 30 days/);
  assert.match(summary(), /_Not recurrent \(1\)[\s\S]*w\.spec\.ts:4/);
  assert.match(summary(), /\*\*Skips \(0\)\*\*/, "the report was passed, so skips were read");

  // A run the ledger does not hold — the history append failed — is said, not skipped.
  const missing = run("20260101T000000Z");
  assert.match(missing.stdout, /EXIT=0/, "a dataset that cannot be built must not fail the run");
  assert.match(missing.stderr, /::warning::.*triage dataset could not be built/);
  assert.match(summary(), /_Could not be built on this run — see `.*triage-dataset\.log` on the VM/);

  // No ledger, no window: said too.
  const noLedger = run(row.run_id, { KEEP_LEDGER: "0" });
  assert.match(noLedger.stdout, /EXIT=0/);
  assert.match(summary(), /_Not computed: this run keeps no history ledger/);
  rmSync(dir, { recursive: true, force: true });
});

test("the triage section is built only where the umbrella opens, and handed to it (#2031)", () => {
  const sh = readFileSync(SCRIPT, "utf8");
  const publish = sh.slice(sh.indexOf("phase_publish() {"), sh.indexOf("phase_verdict() {"));
  const block = publish.slice(publish.indexOf('log "Opening the failure issue"'), publish.indexOf("node scripts/create-failure-issue.mjs"));
  assert.match(block, /build_triage_summary/, "the section is not built before the umbrella");
  assert.match(block, /TRIAGE_MD_FILE="\$TRIAGE_MD_FILE"/, "the section never reaches the umbrella");
  // After the history append: the dataset reads this run's row from the ledger.
  assert.ok(publish.indexOf("build_triage_summary") > publish.indexOf("append-weekly-history.mjs"));
});

test("the umbrella names the machine that holds the evidence (#2036)", () => {
  // HOSTNAME is a bash variable that is not exported, so the issue creator never saw
  // it and every VM umbrella said "on the QA VM".
  const host = spawnSync("hostname", { encoding: "utf8" }).stdout.trim();
  const plain = sourced(`printf '[%s]' "$(evidence_host)"`, { VM_HOSTNAME: "" });
  assert.equal(plain.stdout, `[${host}]`, "the machine's own name did not reach the umbrella");

  const named = sourced(`printf '[%s]' "$(evidence_host)"`, { VM_HOSTNAME: "qa-runner.internal.example" });
  assert.equal(named.stdout, "[qa-runner.internal.example]", "an explicit VM_HOSTNAME was not honoured");

  // `hostname` missing is empty, not an abort: the creator falls back on its own.
  const bin = makeTempDir("no-hostname");
  writeFileSync(join(bin, "hostname"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // `$?` read off the assignment is the function's own status; read after a printf it
  // would be the printf's, and that version passed with the `|| true` removed.
  const failing = sourced(`set +e; out="$(evidence_host)"; echo "[$out] EXIT=$?"`, { VM_HOSTNAME: "", PATH: `${bin}:${process.env.PATH}` });
  assert.equal(failing.stdout.trim(), "[] EXIT=0");

  const sh = readFileSync(SCRIPT, "utf8");
  const publish = sh.slice(sh.indexOf("phase_publish() {"), sh.indexOf("phase_verdict() {"));
  const call = publish.slice(publish.indexOf('log "Opening the failure issue"'), publish.indexOf("node scripts/create-failure-issue.mjs"));
  assert.match(call, /VM_HOSTNAME="\$\(evidence_host\)"/, "the issue creator is not handed the host");
});

test("the token summary is written, and BEFORE the POST that reads it", () => {
  // Two defects in one assertion, both shipped in #2017 and both measured on the
  // 20260924T080023Z run: the summariser ran without TOKENS_SUMMARY_OUT so the block
  // was never written, AND it ran after the POST, so setting the variable alone would
  // still have produced a file created one step too late. The POST reported
  // `block_missing` — "the run captured nothing" — on a run whose four shards had
  // captured plenty.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));

  const summarize = publish.indexOf("watch-tokens.mjs --summarize");
  const post = publish.indexOf("post-token-payload.mjs");
  assert.ok(summarize > 0, "the token summariser is missing from phase_publish");
  assert.ok(post > 0, "the token POST is missing from phase_publish");
  assert.ok(summarize < post,
    "the summariser must run BEFORE the POST — it writes the block the POST attaches");

  // And it must be told where to write it: without TOKENS_SUMMARY_OUT the summariser
  // still feeds the ledger and silently produces no block at all.
  const block = publish.slice(summarize - 600, summarize);
  assert.match(block, /TOKENS_SUMMARY_OUT="\$RUN_DIR\/tokens-block\.json"/,
    "the summariser must be given TOKENS_SUMMARY_OUT, under $RUN_DIR");
});

test("the dependency-drift section is written on every run, and says so when an input is missing (#2063)", () => {
  const dir = makeTempDir("lock-drift-run");
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const lockFile = join(dir, "served.lock");
  writeFileSync(lockFile, ["version = 1", "", "[[package]]", 'name = "anyio"', 'version = "4.14.2"', ""].join("\n"));
  // Stubs for the two external calls: `uv pip freeze` and the lock fetch.
  writeFileSync(join(bin, "uv"), `#!/usr/bin/env bash\n[ -n "$STUB_FREEZE" ] || { echo "stub: no venv" >&2; exit 2; }\nprintf '%s\\n' "$STUB_FREEZE"\n`, { mode: 0o755 });
  writeFileSync(
    join(bin, "curl"),
    `#!/usr/bin/env bash\nout=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done\necho "$url" >> "${JSON.stringify(join(dir, "urls.txt")).slice(1, -1)}"\n[ -n "$STUB_LOCK" ] || exit 22\ncp "$STUB_LOCK" "$out"\n`,
    { mode: 0o755 },
  );
  const run = (env) =>
    sourced(
      [`RUN_DIR=${JSON.stringify(dir)}`, `export PATH=${JSON.stringify(bin)}:$PATH`, `set +e; build_target_drift; echo "EXIT=$? FILE=$TARGET_DRIFT_MD_FILE"`].join("\n"),
      { LANGFLOW_VERSION: "1.13.0.dev22", ...env },
    );
  const section = () => readFileSync(join(dir, "target-lock-drift.md"), "utf8");

  // Any other target: no venv, no section, nothing handed to the umbrella.
  const none = run({ TARGET_VENV: "" });
  assert.match(none.stdout, /EXIT=0 FILE=$/m, none.stderr);

  // The real renderer over a stubbed freeze and lock, fetched at the SERVED version's tag.
  const ok = run({ TARGET_VENV: "/venv", STUB_FREEZE: "anyio==4.15.1", STUB_LOCK: lockFile });
  assert.match(ok.stdout, /EXIT=0 FILE=.*target-lock-drift\.md/, ok.stderr);
  assert.match(section(), /\*\*1 of 1\*\* installed distributions are not at the version pinned by the `uv.lock` of `v1.13.0.dev22`/);
  assert.match(readFileSync(join(dir, "urls.txt"), "utf8"), /^https:\/\/raw\.githubusercontent\.com\/langflow-ai\/langflow\/v1\.13\.0\.dev22\/uv\.lock$/m);
  assert.equal(readFileSync(join(dir, "target-freeze.txt"), "utf8"), "anyio==4.15.1\n", "the freeze is kept as evidence");

  // A lock that cannot be fetched: said, and the run goes on.
  const noLock = run({ TARGET_VENV: "/venv", STUB_FREEZE: "anyio==4.15.1", STUB_LOCK: "" });
  assert.match(noLock.stdout, /EXIT=0/);
  assert.match(noLock.stderr, /::warning::.*could not fetch uv\.lock for v1\.13\.0\.dev22/);
  assert.match(section(), /_Not computed on this run: no `uv.lock` could be fetched for `v1.13.0.dev22`/);

  // A venv that cannot be frozen: said, and the stale freeze of the last run is gone.
  const noFreeze = run({ TARGET_VENV: "/venv", STUB_FREEZE: "", STUB_LOCK: lockFile });
  assert.match(noFreeze.stdout, /EXIT=0/);
  assert.match(section(), /_Not computed on this run: the target venv's freeze could not be read/);

  // No served version — no shard answered, the day a dependency stops the backend
  // booting — falls back to the INSTALLED version, read off the freeze.
  writeFileSync(join(dir, "urls.txt"), "");
  const unserved = run({ TARGET_VENV: "/venv", STUB_FREEZE: "langflow==1.13.0.dev23\nanyio==4.15.1", STUB_LOCK: lockFile, LANGFLOW_VERSION: "" });
  assert.match(unserved.stdout, /EXIT=0/, unserved.stderr);
  assert.match(readFileSync(join(dir, "urls.txt"), "utf8"), /\/v1\.13\.0\.dev23\/uv\.lock$/m);
  assert.match(section(), /installed distributions are not at the version pinned by the `uv.lock` of `v1.13.0.dev23`/);

  // Neither served nor installed: no tag to fetch at all.
  const noVersion = run({ TARGET_VENV: "/venv", STUB_FREEZE: "anyio==4.15.1", STUB_LOCK: lockFile, LANGFLOW_VERSION: "" });
  assert.match(noVersion.stdout, /EXIT=0/);
  assert.match(section(), /neither a served nor an installed Langflow version is known/);
  rmSync(dir, { recursive: true, force: true });
});

test("the drift section is built on every run and handed to the umbrella (#2063)", () => {
  const sh = readFileSync(SCRIPT, "utf8");
  const publish = sh.slice(sh.indexOf("phase_publish() {"), sh.indexOf("phase_verdict() {"));
  const call = publish.indexOf("\n  build_target_drift\n");
  assert.ok(call > 0, "built at the top level of phase_publish, not inside the red-day branch");
  assert.ok(call < publish.indexOf('log "Opening the failure issue"'), "built before the umbrella opens");
  const block = publish.slice(publish.indexOf('log "Opening the failure issue"'), publish.indexOf("node scripts/create-failure-issue.mjs"));
  assert.match(block, /TARGET_DRIFT_MD_FILE="\$TARGET_DRIFT_MD_FILE"/, "the section never reaches the umbrella");
});

test("the VM wrapper names the target venv for the drift section (#2063)", () => {
  const wrapper = readFileSync(join(REPO_ROOT, "ops", "vm", "run-daily.sh"), "utf8");
  assert.match(wrapper, /^\s*export TARGET_VENV="\$VENV"$/m);
});

test("the lock URL follows an https github.com repo override, with or without .git (#2063)", () => {
  for (const repo of ["https://github.com/some-org/langflow", "https://github.com/some-org/langflow.git"]) {
    const r = sourced(`printf '[%s]' "$UPSTREAM_RAW_URL"`, { UPSTREAM_REPO_URL: repo, UPSTREAM_RAW_URL: "" });
    assert.equal(r.stdout, "[https://raw.githubusercontent.com/some-org/langflow]", `${repo}: ${r.stderr}`);
  }
  // Any other host is set explicitly, and the explicit value wins.
  const own = sourced(`printf '[%s]' "$UPSTREAM_RAW_URL"`, {
    UPSTREAM_REPO_URL: "https://mirror.internal/langflow.git",
    UPSTREAM_RAW_URL: "https://mirror.internal/raw/langflow",
  });
  assert.equal(own.stdout, "[https://mirror.internal/raw/langflow]");
});

// ---------------------------------------------------------------------------
// THE IMAGE TARGET (#2088) — TARGET_KIND=image, for the shadow lane
// ---------------------------------------------------------------------------

const IMAGE = "langflowai/langflow-nightly:1.13.0.dev26";
const imageEnv = (extra = {}) => ({ TARGET_SSH: "local", TARGET_KIND: "image", LANGFLOW_IMAGE: IMAGE, LANGFLOW_SRC_RUN_CMD: "", ...extra });

test("the starter and the stopper follow TARGET_KIND, and source is the default", () => {
  const src = sourced("backend_starter; backend_stopper", { TARGET_KIND: "" });
  assert.equal(src.stdout, "scripts/start-langflow-source.sh\nscripts/stop-langflow-source.sh\n");
  const img = sourced("backend_starter; backend_stopper", imageEnv());
  assert.equal(img.stdout, "scripts/start-langflow-docker.sh\nscripts/stop-langflow-docker.sh\n");
});

test("every start and stop of a backend goes through the helpers", () => {
  // The failure this rules out is the quiet one: an image run cleaned up by the source
  // stopper leaves four containers running while the stopper says "nothing to stop".
  // So no line may feed a starter or stopper to a shell except through the helpers.
  const direct = readFileSync(SCRIPT, "utf8").split("\n")
    .filter((l) => !l.trimStart().startsWith("#"))
    .filter((l) => /<\s*"?(\$REPO_DIR\/)?scripts\/(start|stop)-langflow-(source|docker|provisioned)\.sh/.test(l));
  assert.deepEqual(direct, [], "a backend is started or stopped without backend_starter/backend_stopper");
});

test("an image stop names this port's container, and a source stop only the port", () => {
  assert.equal(sourced("backend_stop_env 7871").stdout, "LANGFLOW_PORT=7871");
  assert.equal(sourced("backend_stop_env 7871", imageEnv()).stdout,
    "LANGFLOW_PORT=7871 LANGFLOW_CONTAINER_NAME=langflow-e2e-lane-7871");
});

test("the container name depends on the port alone, and is never the starter's documented default", () => {
  // Stable across runs so phase_hygiene can clear what a killed run left; distinct
  // from `langflow-e2e-runner` so a developer's instance on the machine is not touched.
  const r = sourced("backend_container_name 7870; echo; backend_container_name 7870", imageEnv());
  const [a, b] = r.stdout.trim().split("\n");
  assert.equal(a, b);
  assert.notEqual(a, "langflow-e2e-runner");
});

test("an image launch carries the image, its container, a loopback publish and this run's budget", () => {
  const r = sourced("backend_launch_env 7872", imageEnv({ ...BLANKED, STAMP_REQUIRED: "0", BACKEND_START_TIMEOUT_S: "300" }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`LANGFLOW_IMAGE='${IMAGE.replace(/\./g, "\\.")}' `));
  assert.match(r.stdout, / LANGFLOW_CONTAINER_NAME=langflow-e2e-lane-7872 /);
  assert.match(r.stdout, / LANGFLOW_BIND_HOST=127\.0\.0\.1 /);
  assert.match(r.stdout, / LANGFLOW_READY_TIMEOUT_S=300 /);
  assert.match(r.stdout, /LANGFLOW_PORT=7872$/);
});

test("an image launch carries the hosts file only when the caller set one (#2159)", () => {
  const base = { ...BLANKED, STAMP_REQUIRED: "0", BACKEND_START_TIMEOUT_S: "300" };
  const without = sourced("backend_launch_env 7872", imageEnv(base));
  assert.doesNotMatch(without.stdout, /LANGFLOW_HOSTS_FILE/);
  const withFile = sourced("backend_launch_env 7872", imageEnv({ ...base, LANGFLOW_HOSTS_FILE: "/root/e2e-shadow/hosts" }));
  assert.match(withFile.stdout, / LANGFLOW_HOSTS_FILE='\/root\/e2e-shadow\/hosts' /);
});

test("a source launch carries none of the image's variables", () => {
  const r = sourced("backend_launch_env 7872", { ...BLANKED, STAMP_REQUIRED: "0", LANGFLOW_IMAGE: IMAGE });
  for (const name of ["LANGFLOW_IMAGE", "LANGFLOW_CONTAINER_NAME", "LANGFLOW_READY_TIMEOUT_S"]) {
    assert.doesNotMatch(r.stdout, new RegExp(`${name}=`), `${name} leaked into a source launch`);
  }
});

test("PREPARE_TARGET defaults to 0 for an image and to 1 for source, and an explicit value wins", () => {
  assert.equal(sourced('printf %s "$PREPARE_TARGET"', { TARGET_KIND: "", PREPARE_TARGET: "" }).stdout, "1");
  assert.equal(sourced('printf %s "$PREPARE_TARGET"', imageEnv({ PREPARE_TARGET: "" })).stdout, "0");
  assert.equal(sourced('printf %s "$PREPARE_TARGET"', { TARGET_KIND: "", PREPARE_TARGET: "0" }).stdout, "0");
});

test("the image target accepts a tag or a digest, and a source target is not checked", () => {
  for (const ref of [IMAGE, "registry.local:5000/lf/langflow-nightly:1.13.0.dev26", `langflowai/langflow-nightly@sha256:${"a".repeat(64)}`]) {
    const r = sourced("check_target_kind && echo ok", imageEnv({ LANGFLOW_IMAGE: ref, PREPARE_TARGET: "" }));
    assert.equal(r.stdout.trim(), "ok", `${ref}: ${r.stderr}`);
  }
  assert.equal(sourced("check_target_kind && echo ok", { TARGET_KIND: "source", TARGET_SSH: "somewhere" }).stdout.trim(), "ok");
});

test("the image target refuses what would make its verdict about something else", () => {
  const cases = [
    [{ TARGET_KIND: "wheel" }, /TARGET_KIND must be 'source', 'image' or 'provisioned'/],
    [{ TARGET_SSH: "qa-vm" }, /needs TARGET_SSH=local/],
    [{ LANGFLOW_IMAGE: "" }, /needs LANGFLOW_IMAGE/],
    [{ LANGFLOW_IMAGE: "langflowai/langflow-nightly:latest" }, /moving tag/],
    [{ LANGFLOW_IMAGE: "langflowai/langflow-nightly" }, /no tag or digest/],
    // A registry port is not a tag: the colon is in the host part.
    [{ LANGFLOW_IMAGE: "registry.local:5000/lf/langflow-nightly" }, /no tag or digest/],
    [{ LANGFLOW_IMAGE: "langflowai/langflow-nightly:1.13; rm -rf /" }, /characters an image reference cannot/],
    [{ PREPARE_TARGET: "1" }, /PREPARE_TARGET=1/],
    [{ LANGFLOW_SRC_RUN_CMD: "/root/venv-target/bin/langflow run" }, /two artifacts are named/],
  ];
  for (const [extra, message] of cases) {
    const r = sourced("check_target_kind && echo ok", imageEnv({ PREPARE_TARGET: "", ...extra }));
    assert.equal(r.status, 1, `${JSON.stringify(extra)} must be refused`);
    assert.match(r.stderr, message, JSON.stringify(extra));
    assert.doesNotMatch(r.stdout, /ok/);
  }
});

test("the history row and the metadata name the artifact that ran", () => {
  // Before #2088 the VM history append passed no LANGFLOW_IMAGE, so every VM row said
  // `langflow_image: null` and a VM+wheel row could not be told from a VM+image one.
  const src = readFileSync(SCRIPT, "utf8");
  const history = src.slice(src.indexOf('log "Recording the daily history"'), src.indexOf("node scripts/append-weekly-history.mjs"));
  assert.match(history, /LANGFLOW_IMAGE="\$\(target_artifact\)"/);
  assert.match(src, /target_kind "\$TARGET_KIND"/);
  assert.match(src, /langflow_image "\$\(target_artifact\)"/);
  assert.equal(sourced("target_artifact", imageEnv({ LANGFLOW_VERSION: "1.13.0.dev26" })).stdout, IMAGE);
  assert.equal(sourced("target_artifact", { TARGET_KIND: "source", LANGFLOW_VERSION: "1.13.0.dev26", LANGFLOW_IMAGE: IMAGE }).stdout,
    "pypi:langflow==1.13.0.dev26");
});

test("an image run writes no venv drift even with TARGET_VENV inherited", () => {
  // The VM wrapper exports TARGET_VENV for the official pass; a shadow started from the
  // same shell would otherwise describe the venv as the image it served.
  const dir = makeTempDir("run-e2e-drift-");
  try {
    const r = sourced('RUN_DIR="$D"; build_target_drift; echo "file=[$TARGET_DRIFT_MD_FILE]"; ls "$D"', imageEnv({ D: dir, TARGET_VENV: "/root/venv-target" }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "file=[]", "nothing may be written for an image run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// THE PROVISIONED TARGET (#2640) — TARGET_KIND=provisioned, for the OpenShift lane
// ---------------------------------------------------------------------------

/** An executable stub hook that records its verb and the variables it was given. */
function makeHook(dir, { exitCode = 0 } = {}) {
  const hook = join(dir, "hook.sh");
  writeFileSync(hook, [
    "#!/usr/bin/env bash",
    'printf "%s port=%s image=%s budget=%s\\n" "$1" "${LANGFLOW_PORT:-}" "${LANGFLOW_IMAGE:-}" "${LANGFLOW_READY_TIMEOUT_S:-}" >> "$(dirname "$0")/calls.log"',
    `exit ${exitCode}`,
    "",
  ].join("\n"));
  chmodSync(hook, 0o755);
  return hook;
}

const provisionedEnv = (hook, extra = {}) => ({
  TARGET_SSH: "local", TARGET_KIND: "provisioned", LANGFLOW_IMAGE: IMAGE,
  LANGFLOW_PROVISION_HOOK: hook, LANGFLOW_SRC_RUN_CMD: "", PREPARE_TARGET: "",
  TARGET_DECLARED_SHA: "", TARGET_DECLARED_VERSION: "", TARGET_DECLARED_REF: "", ...extra,
});

test("a provisioned target starts and stops its backends through the provisioned scripts", () => {
  const r = sourced("backend_starter; backend_stopper", provisionedEnv("/opt/lane/hook"));
  assert.equal(r.stdout, "scripts/start-langflow-provisioned.sh\nscripts/stop-langflow-provisioned.sh\n");
});

test("a provisioned stop carries the hook, quoted, so cleanup and hygiene reach it", () => {
  const r = sourced("backend_stop_env 7871", provisionedEnv("/opt/lane dir/hook"));
  assert.equal(r.stdout, "LANGFLOW_PORT=7871 LANGFLOW_PROVISION_HOOK='/opt/lane dir/hook'");
});

test("a provisioned launch carries the image, the hook and the budget, and none of the container's variables", () => {
  const r = sourced("backend_launch_env 7872", provisionedEnv("/opt/lane/hook", { ...BLANKED, STAMP_REQUIRED: "0", BACKEND_START_TIMEOUT_S: "1200" }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`LANGFLOW_IMAGE='${IMAGE.replace(/\./g, "\\.")}' `));
  assert.match(r.stdout, / LANGFLOW_PROVISION_HOOK='\/opt\/lane\/hook' /);
  assert.match(r.stdout, / LANGFLOW_READY_TIMEOUT_S=1200 /);
  assert.match(r.stdout, /LANGFLOW_PORT=7872$/);
  // Where the backend runs and how it is published are the hook's to decide.
  assert.doesNotMatch(r.stdout, /LANGFLOW_CONTAINER_NAME=/);
  assert.doesNotMatch(r.stdout, /LANGFLOW_BIND_HOST=/);
});

test("a source or image launch carries no hook, even with one inherited", () => {
  const base = { ...BLANKED, STAMP_REQUIRED: "0", LANGFLOW_PROVISION_HOOK: "/opt/lane/hook" };
  assert.doesNotMatch(sourced("backend_launch_env 7872", base).stdout, /LANGFLOW_PROVISION_HOOK/);
  assert.doesNotMatch(sourced("backend_launch_env 7872", imageEnv(base)).stdout, /LANGFLOW_PROVISION_HOOK/);
  assert.doesNotMatch(sourced("backend_stop_env 7872", imageEnv(base)).stdout, /LANGFLOW_PROVISION_HOOK/);
});

test("PREPARE_TARGET defaults to 0 for a provisioned target", () => {
  assert.equal(sourced('printf %s "$PREPARE_TARGET"', provisionedEnv("/opt/lane/hook")).stdout, "0");
});

test("a provisioned target is accepted with an exact image and an executable hook", () => {
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const r = sourced("check_target_kind && echo ok", provisionedEnv(makeHook(dir)));
    assert.equal(r.stdout.trim(), "ok", r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a provisioned target refuses what would make its run start nothing, or something else", () => {
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const hook = makeHook(dir);
    const plain = join(dir, "not-executable.sh");
    writeFileSync(plain, "#!/usr/bin/env bash\n");
    const cases = [
      [{ TARGET_SSH: "qa-vm" }, /TARGET_KIND=provisioned needs TARGET_SSH=local/],
      [{ LANGFLOW_IMAGE: "" }, /TARGET_KIND=provisioned needs LANGFLOW_IMAGE/],
      [{ LANGFLOW_IMAGE: "langflowai/langflow-nightly:latest" }, /moving tag/],
      [{ LANGFLOW_IMAGE: "langflowai/langflow-nightly" }, /no tag or digest/],
      [{ PREPARE_TARGET: "1" }, /TARGET_KIND=provisioned with PREPARE_TARGET=1/],
      [{ LANGFLOW_SRC_RUN_CMD: "/root/venv-target/bin/langflow run" }, /two artifacts are named/],
      [{ LANGFLOW_PROVISION_HOOK: "" }, /needs LANGFLOW_PROVISION_HOOK/],
      [{ LANGFLOW_PROVISION_HOOK: "hook.sh" }, /must be an absolute path/],
      [{ LANGFLOW_PROVISION_HOOK: join(dir, "missing.sh") }, /not an executable file/],
      [{ LANGFLOW_PROVISION_HOOK: plain }, /not an executable file/],
      [{ LANGFLOW_PROVISION_HOOK: dir }, /not an executable file/],
      [{ TARGET_DECLARED_VERSION: "1.14.0.dev47" }, /with a declared target/],
    ];
    for (const [extra, message] of cases) {
      const r = sourced("check_target_kind && echo ok", provisionedEnv(hook, extra));
      assert.equal(r.status, 1, `${JSON.stringify(extra)} must be refused`);
      assert.match(r.stderr, message, JSON.stringify(extra));
      assert.doesNotMatch(r.stdout, /ok/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a provisioned run records the image it served, and writes no venv drift", () => {
  assert.equal(sourced("target_artifact", provisionedEnv("/opt/lane/hook", { LANGFLOW_VERSION: "1.14.0.dev47" })).stdout, IMAGE);
  const dir = makeTempDir("run-e2e-drift-");
  try {
    const r = sourced('RUN_DIR="$D"; build_target_drift; echo "file=[$TARGET_DRIFT_MD_FILE]"; ls "$D"',
      provisionedEnv("/opt/lane/hook", { D: dir, TARGET_VENV: "/root/venv-target" }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "file=[]", "nothing may be written for a provisioned run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the provisioned starter and stopper run the hook with its verb and the port, image and budget", () => {
  // Executed the way run-e2e.sh executes them: the env composed by the helpers, the
  // script on stdin of `bash -s`, in a blank login shell.
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const hook = makeHook(dir);
    const env = provisionedEnv(hook, { ...BLANKED, STAMP_REQUIRED: "0", BACKEND_START_TIMEOUT_S: "900" });
    const start = sourced('run_on_target_locally "$(backend_launch_env 7871) bash -s" < "$(backend_starter)"', env);
    assert.equal(start.status, 0, start.stderr + start.stdout);
    assert.match(start.stdout, /provisioned: starting the backend on 127\.0\.0\.1:7871/);
    const stop = sourced('target_ssh "$(backend_stop_env 7871) bash -s" < "$(backend_stopper)"', env);
    assert.equal(stop.status, 0, stop.stderr + stop.stdout);
    assert.equal(readFileSync(join(dir, "calls.log"), "utf8"),
      `start port=7871 image=${IMAGE} budget=900\nstop port=7871 image= budget=\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hook that fails fails the start, so the shard reports the starter rather than a probe timeout", () => {
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const env = provisionedEnv(makeHook(dir, { exitCode: 3 }), { ...BLANKED, STAMP_REQUIRED: "0" });
    const r = sourced('run_on_target_locally "$(backend_launch_env 7871) bash -s" < "$(backend_starter)"', env);
    assert.equal(r.status, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hook that outlives its budget is stopped, and the start fails instead of hanging the run", () => {
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const hook = join(dir, "slow.sh");
    // `exec`, so the hook itself is what the alarm stops: a child sleep left behind would
    // hold the test's output pipe open for its whole 20 s.
    writeFileSync(hook, "#!/usr/bin/env bash\nexec sleep 20\n");
    chmodSync(hook, 0o755);
    const started = Date.now();
    const r = sourced('run_on_target_locally "$(backend_launch_env 7871) bash -s" < "$(backend_starter)"',
      provisionedEnv(hook, { ...BLANKED, STAMP_REQUIRED: "0", BACKEND_START_TIMEOUT_S: "1" }));
    assert.notEqual(r.status, 0, "a start past its budget must fail");
    assert.ok(Date.now() - started < 10000, `the start must give up near its 1 s budget, took ${Date.now() - started} ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hook whose stop hangs is cut off, so cleanup cannot hang behind it (#2642)", () => {
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const hook = join(dir, "slow.sh");
    writeFileSync(hook, "#!/usr/bin/env bash\nexec sleep 20\n");
    chmodSync(hook, 0o755);
    const started = Date.now();
    const r = spawnSync("bash", ["scripts/stop-langflow-provisioned.sh"], {
      cwd: REPO_ROOT, encoding: "utf8",
      env: { PATH: process.env.PATH, LANGFLOW_PROVISION_HOOK: hook, LANGFLOW_PORT: "7870", LANGFLOW_STOP_TIMEOUT_S: "1" },
    });
    assert.notEqual(r.status, 0, "a stop past its budget must fail");
    assert.ok(Date.now() - started < 10000, `the stop must give up near its 1 s budget, took ${Date.now() - started} ms`);
    for (const budget of ["0", "ten"]) {
      const bad = spawnSync("bash", ["scripts/stop-langflow-provisioned.sh"], {
        cwd: REPO_ROOT, encoding: "utf8",
        env: { PATH: process.env.PATH, LANGFLOW_PROVISION_HOOK: "/bin/true", LANGFLOW_PORT: "7870", LANGFLOW_STOP_TIMEOUT_S: budget },
      });
      assert.equal(bad.status, 2, budget);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a provisioned start refuses a budget that is not a positive number of seconds", () => {
  for (const budget of ["0", "ten", "-5"]) {
    const r = spawnSync(BASH, [join(REPO_ROOT, "scripts/start-langflow-provisioned.sh")], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, LANGFLOW_PROVISION_HOOK: "/bin/true", LANGFLOW_PORT: "7870", LANGFLOW_IMAGE: IMAGE, LANGFLOW_READY_TIMEOUT_S: budget },
    });
    assert.equal(r.status, 2, `${budget}: ${r.stderr}`);
    assert.match(r.stderr, /must be a positive number of seconds/);
  }
});

test("the run's cleanup stops every provisioned shard through the hook", () => {
  // Cleanup and hygiene go through backend_stopper with backend_stop_env: without the
  // hook in that env, a provisioned run would leave its backends up and say nothing.
  const dir = makeTempDir("run-e2e-provisioned-");
  try {
    const env = provisionedEnv(makeHook(dir), { SHARD_TOTAL: "2", BASE_PORT: "7870", WITH_ECHO: "0", WITH_OLLAMA: "0", KEEP_BACKENDS: "0", E2E_LANES: "" });
    const r = sourced("cleanup", env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, "calls.log"), "utf8"), "stop port=7870 image= budget=\nstop port=7871 image= budget=\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PREPARE_TARGET's default parses under the oldest bash the runner may meet", () => {
  // bash 3.2 (macOS /bin/bash) ends a `$( )` at a case pattern's `)`; the default was
  // briefly written that way and broke the whole script there for every kind.
  const line = readFileSync(SCRIPT, "utf8").split("\n").find((l) => l.startsWith('PREPARE_TARGET="${PREPARE_TARGET:-'));
  assert.ok(line, "the PREPARE_TARGET default line must exist");
  assert.doesNotMatch(line, /\$\(case /, "no `case` inside the substitution");
});

test("the provisioned scripts refuse to run without their inputs", () => {
  for (const [script, env, missing] of [
    ["scripts/start-langflow-provisioned.sh", { LANGFLOW_PORT: "7870", LANGFLOW_IMAGE: IMAGE }, /LANGFLOW_PROVISION_HOOK is required/],
    ["scripts/start-langflow-provisioned.sh", { LANGFLOW_PROVISION_HOOK: "/bin/true", LANGFLOW_PORT: "7870" }, /LANGFLOW_IMAGE is required/],
    ["scripts/stop-langflow-provisioned.sh", { LANGFLOW_PROVISION_HOOK: "/bin/true" }, /LANGFLOW_PORT is required/],
  ]) {
    const r = spawnSync(BASH, [join(REPO_ROOT, script)], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
    assert.notEqual(r.status, 0, `${script} must refuse ${JSON.stringify(env)}`);
    assert.match(r.stderr, missing);
  }
});

test("hygiene clears only this run's kind, so one lane never stops the other's live backends", () => {
  // Clearing both kinds was tried (#2089) and reverted: with no lock between the lanes,
  // a shadow starting while the official run was still going would have killed the
  // official run's live backends. Disjoint port ranges make the other kind's leftovers
  // someone else's to clear; the shadow wrapper pins that its range is its own.
  const src = readFileSync(SCRIPT, "utf8");
  const start = src.indexOf('log "Clearing leftovers on the target"');
  const hygiene = src.slice(start, src.indexOf("stop-echo-source.sh", start));
  assert.match(hygiene, /< "\$\(backend_stopper\)"/);
  assert.doesNotMatch(hygiene, /for kind in/);
  assert.doesNotMatch(src, /stop_leftovers_on_port/);
});

// ---------------------------------------------------------------------------
// THE DECLARED TARGET — an image built from one commit, for the on-demand run
// ---------------------------------------------------------------------------

const DECLARED_SHA = "cff33f57b163a59f2b2ab2dd43cbcc1a07d6bd8e";
const declaredEnv = (extra = {}) =>
  imageEnv({
    LANGFLOW_IMAGE: "langflow-ondemand:cff33f57",
    PREPARE_TARGET: "",
    TARGET_DECLARED_SHA: DECLARED_SHA,
    TARGET_DECLARED_VERSION: "1.13.0",
    TARGET_DECLARED_REF: "release-1.13.0",
    DECLARED_MODEL_PROVIDER: "",
    DECLARED_MODEL_ID: "",
    ...extra,
  });

test("nothing declared is the daily and the shadow, and passes untouched", () => {
  for (const env of [imageEnv({ PREPARE_TARGET: "" }), { TARGET_KIND: "source" }]) {
    const r = sourced("check_declared_target && check_declared_model && echo ok", {
      TARGET_DECLARED_SHA: "", TARGET_DECLARED_VERSION: "", TARGET_DECLARED_REF: "",
      DECLARED_MODEL_PROVIDER: "", DECLARED_MODEL_ID: "", ...env,
    });
    assert.equal(r.stdout.trim(), "ok", r.stderr);
  }
});

test("a well-formed declaration on an image target is accepted", () => {
  const r = sourced("check_declared_target && echo ok", declaredEnv());
  assert.equal(r.stdout.trim(), "ok", r.stderr);
  // The ref is informational, so leaving it out is fine.
  assert.equal(sourced("check_declared_target && echo ok", declaredEnv({ TARGET_DECLARED_REF: "" })).stdout.trim(), "ok");
});

test("a declaration this run cannot check is refused before anything runs", () => {
  const cases = [
    [{ TARGET_KIND: "source", LANGFLOW_IMAGE: "" }, /needs TARGET_KIND=image/],
    [{ TARGET_DECLARED_SHA: "" }, /needs TARGET_DECLARED_SHA/],
    [{ TARGET_DECLARED_SHA: "cff33f57" }, /full 40-character lowercase commit/],
    [{ TARGET_DECLARED_SHA: DECLARED_SHA.toUpperCase() }, /full 40-character lowercase commit/],
    [{ TARGET_DECLARED_VERSION: "" }, /needs TARGET_DECLARED_VERSION/],
    [{ TARGET_DECLARED_VERSION: "1.13.0; rm -rf /" }, /characters a version cannot/],
    [{ TARGET_DECLARED_REF: "release-1.13.0 && curl x" }, /characters a branch name cannot/],
    [{ CHECK_TARGET_VERSION: "0" }, /CHECK_TARGET_VERSION=0/],
  ];
  for (const [extra, message] of cases) {
    const r = sourced("check_declared_target && echo ok", declaredEnv(extra));
    assert.equal(r.status, 1, `${JSON.stringify(extra)} must be refused`);
    assert.match(r.stderr, message, JSON.stringify(extra));
    assert.doesNotMatch(r.stdout, /ok/);
  }
});

// A published distribution (the on-demand run's langflow==<version>) declares the
// version alone: it has no commit and no branch.
const distEnv = (extra = {}) => ({
  TARGET_SSH: "local",
  TARGET_KIND: "source",
  LANGFLOW_IMAGE: "",
  LANGFLOW_SRC_RUN_CMD: "/root/e2e-on-demand/venv/bin/langflow run",
  PREPARE_TARGET: "0",
  TARGET_DECLARED_SHA: "",
  TARGET_DECLARED_VERSION: "1.13.1rc0",
  TARGET_DECLARED_REF: "",
  DECLARED_MODEL_PROVIDER: "",
  DECLARED_MODEL_ID: "",
  ...extra,
});

test("a declared published distribution is the version alone, on a venv that is not placed", () => {
  const r = sourced("check_declared_target && echo ok", distEnv());
  assert.equal(r.stdout.trim(), "ok", r.stderr);
  const cases = [
    [{ LANGFLOW_SRC_RUN_CMD: "" }, /or a published distribution \(LANGFLOW_SRC_RUN_CMD\)/],
    [{ PREPARE_TARGET: "1" }, /PREPARE_TARGET=1/],
    [{ TARGET_DECLARED_SHA: DECLARED_SHA }, /has no commit/],
    [{ TARGET_DECLARED_REF: "release-1.13.0" }, /has no branch/],
    [{ TARGET_DECLARED_VERSION: "1.13.1rc0 && curl x" }, /characters a version cannot/],
    [{ CHECK_TARGET_VERSION: "0" }, /CHECK_TARGET_VERSION=0/],
  ];
  for (const [extra, message] of cases) {
    const d = sourced("check_declared_target && echo ok", distEnv(extra));
    assert.equal(d.status, 1, `${JSON.stringify(extra)} must be refused`);
    assert.match(d.stderr, message, JSON.stringify(extra));
    assert.doesNotMatch(d.stdout, /ok/);
  }
});

// A published image (the on-demand run's langflowai/langflow:<version>) declares the
// version alone, and is named by its digest: its labels carry no Langflow commit.
const DIGEST = `langflowai/langflow@sha256:${"a".repeat(64)}`;
const publishedImageEnv = (extra = {}) => imageEnv({
  LANGFLOW_IMAGE: DIGEST, PREPARE_TARGET: "", TARGET_DECLARED_SHA: "", TARGET_DECLARED_VERSION: "1.12.5rc1",
  TARGET_DECLARED_REF: "", DECLARED_MODEL_PROVIDER: "", DECLARED_MODEL_ID: "", ...extra,
});

test("a declared published image is its version alone, named by its digest", () => {
  const r = sourced("check_declared_target && declared_form", publishedImageEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "published-image");
  const cases = [
    // A tag can be pushed again: without a commit, only a digest names the image.
    [{ LANGFLOW_IMAGE: "langflowai/langflow:1.12.5rc1" }, /or, for a published image, the version alone with LANGFLOW_IMAGE named by its digest/],
    [{ LANGFLOW_IMAGE: "langflowai/langflow@sha256:abc" }, /named by its digest/],
    [{ TARGET_DECLARED_VERSION: "1.12.5rc1; id" }, /characters a version cannot/],
    // A branch on a published image would name something no check here reads.
    [{ TARGET_DECLARED_REF: "release-1.12.5" }, /needs TARGET_DECLARED_SHA/],
    [{ CHECK_TARGET_VERSION: "0" }, /CHECK_TARGET_VERSION=0/],
  ];
  for (const [extra, message] of cases) {
    const d = sourced("check_declared_target && echo ok", publishedImageEnv(extra));
    assert.equal(d.status, 1, `${JSON.stringify(extra)} must be refused`);
    assert.match(d.stderr, message, JSON.stringify(extra));
  }
  // The other two forms keep their names.
  assert.equal(sourced("declared_form", declaredEnv()).stdout.trim(), "built-image");
  assert.equal(sourced("declared_form", distEnv()).stdout.trim(), "published-distribution");
  assert.equal(sourced("declared_form", { TARGET_DECLARED_SHA: "", TARGET_DECLARED_VERSION: "", TARGET_DECLARED_REF: "" }).stdout.trim(), "");
});

test("a declared published distribution is not warned about comparing with the nightly", () => {
  const r = sourced("warn_target_cmd_conflicts", distEnv({ REQUIRE_TARGET_VERSION: "1" }));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /REQUIRE_TARGET_VERSION=1/);
  // Undeclared, the same venv still is.
  const undeclared = sourced("warn_target_cmd_conflicts", distEnv({ REQUIRE_TARGET_VERSION: "1", TARGET_DECLARED_VERSION: "" }));
  assert.match(undeclared.stderr, /REQUIRE_TARGET_VERSION=1/);
});

test("a declared model needs its provider, and both are refused when malformed", () => {
  const run = (extra) => sourced("check_declared_model && echo ok", declaredEnv(extra));
  assert.equal(run({ DECLARED_MODEL_PROVIDER: "anthropic" }).stdout.trim(), "ok");
  assert.equal(run({ DECLARED_MODEL_PROVIDER: "openai", DECLARED_MODEL_ID: "gpt-4.1" }).stdout.trim(), "ok");
  for (const [extra, message] of [
    [{ DECLARED_MODEL_ID: "gpt-4.1" }, /needs DECLARED_MODEL_PROVIDER/],
    [{ DECLARED_MODEL_PROVIDER: "Open AI" }, /characters a provider name cannot/],
    [{ DECLARED_MODEL_PROVIDER: "openai", DECLARED_MODEL_ID: "gpt 4" }, /characters a model id cannot/],
  ]) {
    const r = run(extra);
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.match(r.stderr, message);
  }
});

test("areas narrow @stable: well-formed tags pass, @stable and the lane tags are refused", () => {
  // A ledger of its own, as the on-demand executor gives a narrowed run.
  const run = (areas) => sourced("check_stable_areas && echo ok", { STABLE_AREAS: areas, LEDGER_DIR: "/tmp/a-ledger-copy" });
  for (const ok of ["", "@mcp", "@mcp @api", "@model-provider @ui-ux @a2a"]) assert.equal(run(ok).stdout.trim(), "ok", ok);
  for (const [areas, message] of [
    ["@stable", /names @stable/],
    ["@mcp @enterprise", /@enterprise, a lane tag/],
    ["@serving", /@serving, a lane tag/],
    ["@destructive", /@destructive, a lane tag/],
    ["mcp", /not one: 'mcp'/],
    ["@MCP", /not one/],
    ["@mcp;rm", /not one/],
    [Array.from({ length: 26 }, (_, i) => `@a${i}`).join(" "), /at most 25/],
  ]) {
    const r = run(areas);
    assert.equal(r.status, 1, areas);
    assert.match(r.stderr, message, areas);
  }
});

test("the grep is @stable alone without areas, and @stable AND any area with them, each tag whole", () => {
  const grep = (areas) => sourced("stable_grep", { STABLE_AREAS: areas }).stdout.trim();
  assert.equal(grep(""), "@stable", "the whole @stable changed its --grep");
  // Playwright compiles a CLI --grep case-insensitively.
  const g = new RegExp(grep("@mcp @api"), "i");
  // Playwright greps "<file> <titles and tags>"; @stable is declared first, an area after.
  for (const [target, want] of [
    ["mcp/server.spec.ts MCP server @stable @regression @mcp", true],
    ["api/flows.spec.ts flows @stable @api", true],
    ["x.spec.ts both @api @stable", true],
    ["x.spec.ts not stable @mcp", false],
    ["x.spec.ts another area @stable @agents", false],
    ["x.spec.ts a longer tag @stable @api-keys", false],
    ["api/path-only.spec.ts @stable", false],
    ["x.spec.ts mail dev@api.io @stable", false],
    ["x.spec.ts suffixed @stable @api:v2", false],
    ["x.spec.ts upper case @stable @MCP", true],
  ]) assert.equal(g.test(target), want, target);
});

test("never more shards than spec files, and an unknown count keeps the shards asked for", () => {
  const n = (files, shards) => sourced(`shards_for_files ${JSON.stringify(files)} ${shards}`).stdout.trim();
  assert.equal(n("1", 4), "1");
  assert.equal(n("3", 4), "3");
  assert.equal(n("4", 4), "4");
  assert.equal(n("170", 4), "4");
  for (const unknown of ["", "0", "x"]) assert.equal(n(unknown, 4), "4", JSON.stringify(unknown));
});

test("a narrowed run on a lane that publishes is refused: it would speak for the whole @stable", () => {
  for (const sw of ["CREATE_ISSUE", "NOTIFY_SLACK", "NOTIFY_SLACK_ALWAYS", "POST_QA_PLATFORM", "AUTO_REMOVE", "HISTORY_TO_SOURCE"]) {
    const r = sourced("check_stable_areas && echo ok", { STABLE_AREAS: "@mcp", LEDGER_DIR: "/tmp/a-ledger-copy", [sw]: "1" });
    assert.equal(r.status, 1, sw);
    assert.match(r.stderr, new RegExp(`STABLE_AREAS with ${sw}=1`), sw);
    // The whole @stable on the same lane is untouched.
    assert.equal(sourced("check_stable_areas && echo ok", { STABLE_AREAS: "", [sw]: "1" }).stdout.trim(), "ok", sw);
  }
});

test("a narrowed run never writes the daily's own ledger, but may keep a copy or none", () => {
  const home = makeTempDir("areas-ledger-");
  const run = (env) => sourced("check_stable_areas && echo ok", { STABLE_AREAS: "@mcp", HOME: home, XDG_STATE_HOME: "", ...env });
  const daily = run({});
  assert.equal(daily.status, 1, daily.stderr);
  assert.match(daily.stderr, /STABLE_AREAS with the daily's ledger/);
  assert.equal(run({ LEDGER_DIR: join(home, "copy") }).stdout.trim(), "ok", "a ledger copy was refused");
  assert.equal(run({ KEEP_LEDGER: "0" }).stdout.trim(), "ok", "no ledger was refused");
  // The whole @stable keeps the daily's ledger, as always.
  assert.equal(sourced("check_stable_areas && echo ok", { STABLE_AREAS: "", HOME: home }).stdout.trim(), "ok");
});

test("phase_prep counts what the areas select by the @stable tag, and names an area that selects none", () => {
  // The counting snippet itself, taken from the script and run on a listing.
  const src = readFileSync(SCRIPT, "utf8");
  const code = src.match(/listed="\$\(node -e '\n([\s\S]*?)' \\\n/)[1];
  const dir = makeTempDir("areas-count-");
  const spec = (file, tags, n = 1, title = "t") => ({ file, title, tags, tests: Array.from({ length: n }, () => ({})) });
  writeFileSync(join(dir, "list.json"), JSON.stringify({ suites: [{ specs: [
    spec("a.spec.ts", ["stable", "mcp"], 2),
    spec("b.spec.ts", ["stable", "api"]),
    spec("b.spec.ts", ["stable", "api"]),
    spec("c.spec.ts", ["stable", "mcp"], 1, "@stable-ish title"),
    spec("d.spec.ts", ["mcp"], 5),
  ], suites: [{ specs: [spec("e.spec.ts", ["@stable", "@mcp"])] }] }] }));
  const count = (areas) => spawnSync(process.execPath, ["-e", code, join(dir, "list.json"), areas], { encoding: "utf8" }).stdout.split("\t");
  // d.spec.ts carries no @stable tag: the partitioner would not count it, nor does this.
  assert.deepEqual(count("@mcp @api"), ["4", "6", ""]);
  assert.deepEqual(count("@mcp @nope"), ["4", "6", "@nope"]);
  // Tabs or several spaces between areas read as one separator.
  assert.deepEqual(count("@mcp\t@nope"), ["4", "6", "@nope"]);
});

test("phase_prep shards no wider than the listing and names an area that selects nothing", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const prep = src.slice(src.indexOf("phase_prep() {"), src.indexOf("start_backend_for_shard() {"));
  assert.match(prep, /partition-shards\.mjs matrix \\\n\s*"\$RUN_DIR\/stable-list\.json" "\$durations" "\$partition_shards"/);
  assert.match(prep, /die "the areas \$empty_areas select no @stable test in this suite\."/);
});

test("the listing and the round both use the composed grep, never a literal @stable", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const calls = src.split("\n").filter((l) => /npx playwright test .*--grep/.test(l) && !/^\s*#/.test(l));
  assert.ok(calls.length >= 4, calls.join("\n"));
  // The shards' grep, or a scheduled lane's (#2142), which lane-selection.mjs composes
  // with @stable required — never a literal spelled here.
  for (const l of calls) assert.match(l, /--grep "\$(STABLE_GREP|filter)"/, l);
  for (const l of calls) assert.doesNotMatch(l, /--grep "?@stable/, l);
  const filters = src.split("\n").filter((l) => /^\s*filter="/.test(l));
  assert.ok(filters.length >= 2, filters.join("\n"));
  for (const l of filters) assert.match(l, /lane-selection\.mjs filter|lane-\$lane\.grep/, l);
});

test("the image label decides match, mismatch or absent, and <no value> is never a match", () => {
  const verdictFor = (label) => sourced(`declared_image_verdict ${JSON.stringify(label)}`, declaredEnv()).stdout.trim();
  assert.equal(verdictFor(DECLARED_SHA), "match");
  assert.equal(verdictFor("01ff86c54ef9b22ff70db3405707366bee2a8fa5"), "mismatch");
  assert.equal(verdictFor(""), "absent");
  assert.equal(verdictFor("<no value>"), "absent");
});

/** verify_declared_image against a fake docker: `inspect` answers with `label`, or fails when the image is missing. */
function verifyImage({ present = true, label = DECLARED_SHA } = {}) {
  const fake = [
    `run_on_target_locally() {`,
    `  case "$1" in`,
    `    *--format*) ${present ? `printf '%s' ${JSON.stringify(label)}` : "return 1"} ;;`,
    `    *) ${present ? "return 0" : "return 1"} ;;`,
    `  esac`,
    `}`,
  ].join("\n");
  return sourced(`${fake}\nverify_declared_image && echo "LABEL=$TARGET_IMAGE_LABEL_SHA"`, declaredEnv());
}

test("a declared image is checked where it would be pulled: present, and built from the declared commit", () => {
  const ok = verifyImage();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`LABEL=${DECLARED_SHA}`));
  assert.match(ok.stdout + ok.stderr, /not pulled/);

  const missing = verifyImage({ present: false });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /is not on this machine.*never pulled/);

  const other = verifyImage({ label: "01ff86c54ef9b22ff70db3405707366bee2a8fa5" });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /was built from 01ff86c5.*not from the declared cff33f57/);

  const unlabelled = verifyImage({ label: "<no value>" });
  assert.equal(unlabelled.status, 1);
  assert.match(unlabelled.stderr, /carries no org\.langflow\.sha label/);
});

test("preflight verifies a declared image instead of pulling it, and still pulls an undeclared one", () => {
  // Placement, not behaviour: the pull and the verification are two branches of one
  // `if` in phase_preflight, which needs a whole machine to run. The behaviour of each
  // branch is tested above; this pins that the declared one comes FIRST, so a declared
  // run can never reach `docker pull`.
  const src = readFileSync(SCRIPT, "utf8");
  const block = src.slice(src.indexOf('TARGET_IMAGE_LABEL_SHA=""'), src.indexOf("pulled in $((SECONDS - pull_start))s"));
  assert.ok(block.indexOf("verify_declared_image") < block.indexOf("docker pull"), "verification must precede the pull");
  assert.match(block, /\[ "\$TARGET_KIND" = "image" \] && \[ -n "\$TARGET_DECLARED_SHA" \]; then\s+verify_declared_image\s+elif /);
  // A published image named by its digest is used as it is when it is on the machine,
  // before the branch that pulls: the registry is not asked twice for the same bytes.
  assert.match(block, /elif \[ "\$\(declared_form\)" = published-image \] && run_on_target_locally "docker image inspect [^\n]*; then\s+info "image: \$LANGFLOW_IMAGE is on this machine, named by its digest; not pulled again"\s+elif \[ "\$TARGET_KIND" = "image" \]; then/);
  assert.ok(block.indexOf("published-image") < block.indexOf("docker pull"), "the local check must precede the pull");
});

test("a declared target becomes the expectation under the `declared` strategy", () => {
  const r = sourced(
    `apply_declared_target; printf '%s|%s|%s|%s|%s' "$TARGET_EXPECTED_VERSION" "$TARGET_EXPECTED_SHA" "$TARGET_EXPECTED_REF" "$TARGET_EXPECTED_BRANCH" "$TARGET_RESOLUTION"`,
    declaredEnv(),
  );
  assert.equal(r.stdout, `1.13.0|${DECLARED_SHA}|release-1.13.0|release-1.13.0|declared`);
});

test("a declared mismatch is authoritative: it fails as the wrong Langflow, not as an unverifiable one", () => {
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]' RUN_DIR=/tmp/does-not-matter\n` +
      `TARGET_VERSION_MATCH=no TARGET_RESOLUTION=declared TARGET_VERSION_REASON="declared 1.13.0, the target served 1.13.0.dev3"\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    { REQUIRE_TARGET_VERSION: "1" },
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(r.stderr, /served the wrong Langflow — declared 1\.13\.0/);
  assert.doesNotMatch(r.stderr, /could not be established authoritatively/);
});

/** pin_model_target against a real providers.json, in a scratch RUN_DIR. */
function pinModel(declared, providers) {
  const dir = makeTempDir("run-e2e-pin-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  const providersFile = join(dir, "providers.json");
  writeFileSync(providersFile, JSON.stringify(providers));
  writeFileSync(join(dir, "models.json"), JSON.stringify([{ provider: "openai", model: "gpt-4o-mini" }, { provider: "anthropic", model: "claude-sonnet-5" }]));
  const ghEnv = join(dir, "gh.env");
  writeFileSync(ghEnv, "");
  const r = sourced(
    `RUN_DIR=${JSON.stringify(dir)}\n` +
      `set +e; pin_model_target 1 ${JSON.stringify(ghEnv)} ${JSON.stringify(join(dir, "shard.log"))} ${JSON.stringify(providersFile)}; code=$?; set -e\n` +
      `echo "EXIT=$code"; echo "REFUSAL=$(declared_model_refusal)"`,
    { DECLARED_MODEL_PROVIDER: "", DECLARED_MODEL_ID: "", ...declared },
  );
  return { ...r, code: Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), refusal: r.stdout.match(/REFUSAL=(.*)/)?.[1] ?? "", pinned: readFileSync(ghEnv, "utf8") };
}

const providersUp = [
  { provider: "openai", status: "active", model: "gpt-4o-mini" },
  { provider: "anthropic", status: "inactive", model: "claude-sonnet-5", error: "credit balance too low" },
  { provider: "google", status: "active", model: "gemini-2.5-flash" },
];

test("a declared, active provider pins the shard to it, whatever the rotation would say", () => {
  const r = pinModel({ DECLARED_MODEL_PROVIDER: "google" }, providersUp);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.pinned, "MODEL_TEST_ID=gemini-2.5-flash\nMODEL_TEST_PROVIDER=google\n");
  assert.equal(r.refusal, "");
});

test("a declared provider that is down fails the shard and files the reason, instead of swapping", () => {
  const r = pinModel({ DECLARED_MODEL_PROVIDER: "anthropic" }, providersUp);
  assert.equal(r.code, 1);
  assert.equal(r.pinned, "", "nothing is pinned, so no other provider can run");
  assert.match(r.refusal, /declared provider "anthropic" is not usable.*credit balance too low/);
  assert.match(r.stderr, /shard 1: the declared provider was refused/);
});

test("a declared model the provider does not expose fails the shard too", () => {
  const r = pinModel({ DECLARED_MODEL_PROVIDER: "openai", DECLARED_MODEL_ID: "gpt-4.1" }, providersUp);
  assert.equal(r.code, 1);
  assert.match(r.refusal, /not one "openai" exposes/);
});

test("with nothing declared the rotation runs as before, and its failure is never fatal", () => {
  const r = pinModel({}, providersUp);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.refusal, "");
  // An unreadable providers file makes the rotation exit 2: warned, not fatal.
  const broken = pinModel({}, { not: "a list" });
  assert.equal(broken.code, 0);
  assert.match(broken.stderr, /provider rotation failed \(the lane stays multi-provider\)/);
});

test("a refused declared provider fails the verdict with the reason, not as anonymous shard failures", () => {
  const dir = makeTempDir("run-e2e-refusal-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(join(dir, "logs", "shard-1.model-refused"), 'the declared provider "anthropic" is not usable\n');
  writeFileSync(join(dir, "logs", "shard-2.model-refused"), 'the declared provider "anthropic" is not usable\n');
  const r = sourced(
    `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0 RUN_DIR=${JSON.stringify(dir)}\n` +
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]' TARGET_VERSION_MATCH=yes\n` +
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
  );
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(r.stderr, /the declared provider could not be used: the declared provider "anthropic" is not usable/);
  assert.equal(r.stderr.match(/could not be used/g).length, 1, "stated once, not once per shard");
});

/** model_used_target over shard-N.model-target files holding `lines` (index = shard - 1; null = no file). */
function modelUsed(lines) {
  const dir = makeTempDir("run-e2e-used-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  lines.forEach((l, i) => { if (l !== null) writeFileSync(join(dir, "logs", `shard-${i + 1}.model-target`), l); });
  const r = sourced(`RUN_DIR=${JSON.stringify(dir)}\nprintf '[%s]' "$(model_used_target)"; printf '{%s}' "$(model_targets_by_shard)"`);
  assert.equal(r.status, 0, r.stderr);
  return { used: r.stdout.match(/\[(.*)\]/s)[1], byShard: r.stdout.match(/\{(.*)\}/s)[1] };
}

test("the run's provider is the one every shard pinned, with its model (#2226)", () => {
  const pinned = "google\tgemini-2.5-flash\n";
  assert.equal(modelUsed([pinned, pinned, pinned, pinned]).used, "google\tgemini-2.5-flash");
  // A shard that never reached its pin left no line, and does not make the run mixed.
  assert.equal(modelUsed([pinned, null, pinned, pinned]).used, "google\tgemini-2.5-flash");
});

test("no shard pinned is 'all', shards that disagree are 'mixed', and no line at all is nothing", () => {
  assert.equal(modelUsed(["\t\n", "\t\n"]).used, "all\t", "the rotation failed: every active provider ran");
  const split = modelUsed(["openai\tgpt-4o-mini\n", "anthropic\tclaude-sonnet-5\n"]);
  assert.equal(split.used, "mixed\t");
  assert.equal(split.byShard, "1=openai/gpt-4o-mini 2=anthropic/claude-sonnet-5", "the metadata says how they differed");
  assert.equal(modelUsed(["openai\tgpt-4o-mini\n", "\t\n"]).used, "mixed\t", "one pinned and one not is no single value");
  assert.equal(modelUsed([null, null]).used, "");
});

test("a shard file with no tab is no record, not an unpinned shard", () => {
  // A foreign or unreadable line must not turn a one-provider run into "mixed".
  const pinned = "openai\tgpt-4o-mini\n";
  assert.equal(modelUsed([pinned, "", pinned]).used, "openai\tgpt-4o-mini");
  assert.equal(modelUsed([pinned, "garbage\n"]).used, "openai\tgpt-4o-mini");
  assert.equal(modelUsed([pinned, "garbage\n", "\t\n"]).byShard, "1=openai/gpt-4o-mini 3=/", "nor listed as one");
});

test("the shards' own lines read in shard order, ten and up included", () => {
  const lines = Array.from({ length: 10 }, (_, i) => (i === 9 ? "anthropic\tclaude-sonnet-5\n" : "openai\tgpt-4o-mini\n"));
  const { byShard } = modelUsed(lines);
  assert.equal(byShard.split(" ").map((x) => x.split("=")[0]).join(","), "1,2,3,4,5,6,7,8,9,10");
});

test("a reused run dir starts without the previous run's provider records", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const made = src.indexOf('mkdir -p "$RUN_DIR"/{logs,all-blobs,all-liveness,all-tokens}');
  assert.ok(made > 0);
  assert.match(src.slice(made, made + 400), /rm -f "\$RUN_DIR"\/logs\/shard-\*\.model-target "\$RUN_DIR\/model-used"/);
});

test("each shard records what its agent specs run against, after the pin and before the round", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const body = src.slice(src.indexOf("run_shard() {"));
  const pin = body.indexOf('pin_model_target "$idx"');
  // The pin lands in gh_env; the shard only holds it once that file is sourced. A
  // record before the sourcing would read empty values and call every pinned day "all".
  const sourcedEnv = body.indexOf('. "$gh_env"');
  const record = body.indexOf("printf '%s\\t%s\\n' \"${MODEL_TEST_PROVIDER:-}\" \"${MODEL_TEST_ID:-}\"");
  const round = body.indexOf('npx playwright test --grep "$STABLE_GREP"');
  assert.ok(pin > 0 && sourcedEnv > pin && record > sourcedEnv && round > record,
    "the record sits after the pin is sourced and before the round");
  // A diagnostic never costs the shard its round: the write is guarded.
  assert.match(body.slice(record, record + 400), /\|\| warn "shard \$idx: could not record its provider/);
});

test("the metadata and the model-used line carry what the run used", () => {
  const { meta, dir } = metadataFrom({}, [
    `printf 'openai\\tgpt-4o-mini\\n' > "$RUN_DIR/logs/shard-1.model-target"`,
    `printf 'openai\\tgpt-4o-mini\\n' > "$RUN_DIR/logs/shard-2.model-target"`,
  ].join("\n"));
  assert.equal(meta.model_used_provider, "openai");
  assert.equal(meta.model_used_id, "gpt-4o-mini");
  assert.equal(meta.model_targets_by_shard, "1=openai/gpt-4o-mini 2=openai/gpt-4o-mini");
  assert.equal(readFileSync(join(dir, "model-used"), "utf8"), "openai\tgpt-4o-mini\n");
  // No shard got that far: empty fields, and no line for the executor to misread.
  const none = metadataFrom({});
  assert.equal(none.meta.model_used_provider, "");
  assert.equal(none.meta.model_used_id, "");
  assert.equal(existsSync(join(none.dir, "model-used")), false);
});

test("the metadata carries what was declared, beside what was served", () => {
  const src = readFileSync(SCRIPT, "utf8");
  for (const field of ["langflow_declared_ref", "langflow_image_label_sha", "model_declared_provider", "model_declared_id"]) {
    assert.match(src, new RegExp(`^\\s+${field} "\\$\\{`, "m"), `${field} is written to run-metadata.json`);
  }
});

/** resolve_expected_target with curl and git replaced by recorders, so no test reaches the network. */
function resolveExpected(env) {
  const dir = makeTempDir("run-e2e-resolve-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  const calls = join(dir, "calls.txt");
  writeFileSync(calls, "");
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)}`,
      `curl() { echo curl >> ${JSON.stringify(calls)}; return 22; }`,
      `git() { echo "git $1" >> ${JSON.stringify(calls)}; return 128; }`,
      `resolve_expected_target`,
      `printf 'RESULT=%s|%s|%s\\n' "$TARGET_EXPECTED_VERSION" "$TARGET_EXPECTED_SHA" "$TARGET_RESOLUTION"`,
    ].join("\n"),
    env,
  );
  return { ...r, result: r.stdout.match(/RESULT=(.*)/)?.[1], calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) };
}

test("a declared target is the expectation, and upstream is never asked", () => {
  const r = resolveExpected(declaredEnv());
  assert.equal(r.result, `1.13.0|${DECLARED_SHA}|declared`, r.stderr);
  assert.deepEqual(r.calls, [], "neither the registry nor github may be consulted for a declared target");
});

test("a declared published distribution is the expectation, with no commit, and upstream is never asked", () => {
  const r = resolveExpected(distEnv());
  assert.equal(r.result, "1.13.1rc0||declared", r.stderr);
  assert.deepEqual(r.calls, [], "neither the registry nor github may be consulted for a declared version");
  assert.match(r.stdout + r.stderr, /the published distribution, by declared/);
});

test("a declared published image is the expectation, with no commit, and upstream is never asked", () => {
  const r = resolveExpected(publishedImageEnv());
  assert.equal(r.result, "1.12.5rc1||declared", r.stderr);
  assert.deepEqual(r.calls, []);
  assert.match(r.stdout + r.stderr, /the published image, by declared/);
});

test("with nothing declared the upstream resolution still runs, and off still means off", () => {
  const undeclared = { TARGET_DECLARED_SHA: "", TARGET_DECLARED_VERSION: "", TARGET_DECLARED_REF: "" };
  const on = resolveExpected({ ...undeclared, CHECK_TARGET_VERSION: "1" });
  assert.ok(on.calls.includes("curl"), `the registry is asked: ${on.calls}`);
  assert.ok(on.calls.includes("git ls-remote"), `and github: ${on.calls}`);
  assert.notEqual(on.result.split("|")[2], "declared");

  const off = resolveExpected({ ...undeclared, CHECK_TARGET_VERSION: "0" });
  assert.deepEqual(off.calls, []);
  assert.equal(off.result, "||");
});

test("a refused provider does not add a false second cause when the version went uncaptured (#2111 review)", () => {
  // The state the qa field run produced: every shard refused before its round, so no
  // served version was captured and the comparison came back unknown. The check was
  // on and the resolution worked, so "turn the check on, fix the resolution" is the
  // wrong remedy to print next to the real cause.
  const dir = makeTempDir("run-e2e-refusal-version-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(join(dir, "logs", "shard-1.model-refused"), 'the declared provider "mistral" is not usable\n');
  const state = (refused) =>
    sourced(
      `RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0 RUN_DIR=${JSON.stringify(refused ? dir : "/tmp/does-not-matter")}\n` +
        `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]'\n` +
        `TARGET_VERSION_MATCH=unknown TARGET_RESOLUTION=declared TARGET_VERSION_REASON="the target reported no version"\n` +
        `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
      { REQUIRE_TARGET_VERSION: "1" },
    );
  const r = state(true);
  assert.equal(Number(r.stdout.match(/EXIT=(\d+)/)?.[1]), 1, "still a failure");
  assert.match(r.stderr, /ran none of their @stable specs/, "the whole round was lost, not only the agent specs");
  assert.match(r.stderr, /the version check had no served version to compare/);
  assert.match(r.stderr, /declared provider's refusal above, before capturing it/);
  assert.doesNotMatch(r.stderr, /Set CHECK_TARGET_VERSION=1/);

  // Without a refusal, an uncaptured version keeps its original, general remedy.
  const plain = state(false);
  assert.equal(Number(plain.stdout.match(/EXIT=(\d+)/)?.[1]), 1);
  assert.match(plain.stderr, /the version check could not be performed/);
  assert.match(plain.stderr, /Set CHECK_TARGET_VERSION=1/);
});

// ---------------------------------------------------------------------------
// The token rows, driven for real (#2020)
//
// The structural tests above pin the token POST's POSITION, and every one of them
// passed on a phase that sent nothing: until #2040 the POST ran before the summary that
// writes the block, and the summary was never asked to write one. These run the real
// phase_publish against a local platform and assert on what it RECEIVED, which no
// ordering or wiring slip survives.
//
// Adapted from @Victor-w-Madeira's harness in #2021 (closed unmerged), which measured
// the defect this section closes.
// ---------------------------------------------------------------------------

const REAL_CURL = execFileSync("/usr/bin/env", ["bash", "-c", "command -v curl"], { encoding: "utf8" }).trim();

/**
 * phase_publish, run for real, against a local platform that records what it got.
 *
 * `curl` picks what answers for curl on PATH: the real one, a wrapper that records its
 * argv before handing over, or one that dies without printing anything — the shape a
 * missing binary or a crash produces, and the only one where `%{http_code}` is absent.
 */
async function publishTokens({
  post = "1",
  probes = true,
  providers = [],
  state = "RUN_TESTS=1",
  shardTotal = 1,
  endpoint,
  ledger = false,
  curl = "real",
  env = {},
} = {}) {
  const dir = makeTempDir("publish-tokens-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-tokens"), { recursive: true });
  if (ledger) mkdirSync(join(dir, "ledger"), { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify({ stats: { expected: 1 }, suites: [] }));
  if (probes) {
    writeFileSync(
      join(dir, "all-tokens", "token-probes-1.jsonl"),
      JSON.stringify({
        trace_id: "t1",
        flow_id: "f1",
        start_time: "2026-09-23T07:00:00Z",
        status: "ok",
        total_tokens: 88,
        models: [{ model: "gpt-4o-mini", prompt_tokens: 40, completion_tokens: 48, total_tokens: 88, calls: 1 }],
      }) + "\n",
    );
  }
  providers.forEach((p, i) => writeFileSync(join(dir, "all-tokens", `token-provider-${i + 1}.txt`), p));
  const summary = join(dir, "step-summary.md");
  writeFileSync(summary, "");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // The coverage counts come from ts-node; stubbed so the test does not pay for it.
  writeFileSync(join(bin, "npx"), "#!/usr/bin/env bash\necho 7\n", { mode: 0o755 });
  const curlArgs = join(dir, "curl-args");
  if (curl === "record") {
    writeFileSync(
      join(bin, "curl"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(curlArgs)}\nexec ${JSON.stringify(REAL_CURL)} "$@"\n`,
      { mode: 0o755 },
    );
  } else if (curl === "silent") {
    writeFileSync(join(bin, "curl"), "#!/usr/bin/env bash\nexit 6\n", { mode: 0o755 });
  }

  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = JSON.parse(body);
      received.push(json);
      res.writeHead(json.tokens ? 200 : 201, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          json.tokens
            ? { status: "exists", tokens_status: "ingested", tokens_dropped: 0, tokens_received: json.tokens.rows.length }
            : { status: "created" },
        ),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const r = await new Promise((resolveRun) => {
      const child = spawn(
        BASH,
        [
          "-c",
          [
            `source ${JSON.stringify(SCRIPT)}`,
            `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=${shardTotal} TEST_JOB_FAILED=0 ${state} LANGFLOW_VERSION=1.13.0.dev21`,
            "phase_publish",
            "echo REACHED_AFTER_PUBLISH",
          ].join("\n"),
        ],
        {
          cwd: REPO_ROOT,
          // A hung publish fails the test instead of the lane's whole time budget.
          timeout: 60_000,
          env: {
            ...process.env,
            TARGET_SSH: "unused-in-sourced-tests",
            PATH: `${bin}:${process.env.PATH}`,
            // The caller's own values must not reach the run: an exported LANGFLOW_IMAGE
            // or TARGET_KIND changes the artifact the rows name, a TARGET_VENV sends
            // build_target_drift to `uv`, and under Actions the unit lane's step summary
            // is a real file the PR's run page shows.
            TARGET_KIND: "source",
            TARGET_VENV: "",
            LANGFLOW_IMAGE: "",
            EVIDENCE_UPLOAD_BASE: "",
            RUN_DATE: "",
            GITHUB_STEP_SUMMARY: summary,
            KEEP_LEDGER: "0",
            CREATE_ISSUE: "0",
            NOTIFY_SLACK: "0",
            AUTO_REMOVE: "0",
            POST_QA_PLATFORM: post,
            QA_PLATFORM_ENDPOINT: endpoint ?? `http://127.0.0.1:${port}/runs`,
            QA_E2E_AUTOMATION_TOKEN: "tok",
            ...(ledger ? { KEEP_LEDGER: "1", EVENT_NAME: "schedule", LEDGER_DIR: join(dir, "ledger") } : {}),
            ...env,
          },
        },
      );
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolveRun({ code, out }));
    });
    return {
      ...r,
      dir,
      received,
      summary: readFileSync(summary, "utf8"),
      curlArgs: existsSync(curlArgs) ? readFileSync(curlArgs, "utf8").split("\n") : null,
    };
  } finally {
    server.close();
  }
}

const tokenSummaryLog = (dir) => readFileSync(join(dir, "logs", "token-summary.log"), "utf8");

test("phase_publish sends the token rows as a second POST of the same run (#2020)", async () => {
  const r = await publishTokens();
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.equal(r.code, 0, "phase_publish must exit 0");
  assert.equal(r.received.length, 2, `expected the run POST and the token POST:\n${r.out}`);
  const [run, tokens] = r.received;
  assert.equal(run.tokens, undefined, "the run's own POST must not wait for, or carry, the tokens");
  const rest = { ...tokens };
  delete rest.tokens;
  assert.deepEqual(rest, run, "the token POST re-sends the SAME run payload, so only the token rows land");
  assert.equal(tokens.tokens.total_tokens, 88);
  assert.match(r.out, /\[tokens\] Token rows delivered/);
});

test("the token summary never reaches a caller's GITHUB_STEP_SUMMARY (#2020)", async () => {
  // resolve_served_version's reason: this lane has no step summary, but the unit lane
  // sources this script under Actions, where the table would sit on the PR's run page
  // reading as a real spend report.
  const r = await publishTokens();
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.match(tokenSummaryLog(r.dir), /token summary/i, "the summariser must have run for this to mean anything");
  assert.equal(r.summary, "", "the token tables were appended to the caller's step summary");
});

test("the token POST is behind POST_QA_PLATFORM, like the run POST (#2020)", async () => {
  const r = await publishTokens({ post: "0" });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.equal(r.received.length, 0);
  assert.doesNotMatch(r.out, /\[tokens\]/);
});

test("a run that captured no tokens POSTs the run only, and says why (#2020)", async () => {
  const r = await publishTokens({ probes: false });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.equal(r.received.length, 1, "no token block means no token POST — never a zeroed one");
  assert.match(r.out, /No token block for this run/);
});

test("a READABLE zero-test run reaches the summariser as the abort it is, and POSTs no tokens (#2020)", async () => {
  // TESTS_TOTAL is how the summariser tells an infra abort from a run that spent
  // nothing. Not passed, it reads UNKNOWN, prices whatever traces exist and adds the
  // abort's line to the anomaly baseline — the thing the Actions lane passes it to stop.
  const r = await publishTokens({ state: "RUN_TESTS=0" });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.match(tokenSummaryLog(r.dir), /zero tests/, "the summariser was not told the run executed zero tests");
  assert.equal(r.received.length, 1, "an abort has no spend to post");
});

test("a report the guards could not read keeps its token block — UNKNOWN is not a zero-test abort (#2020)", async () => {
  // check-run-integrity answers tests_total=0 for a missing results.json (#1726).
  // Passed through, that "0" sends the summariser down its infra-abort branch and the
  // spend is lost under "the run executed zero tests" on a day every shard ran.
  for (const state of ["RUN_TESTS=0 MERGE_OK=false RUN_UNREADABLE=true", "RUN_TESTS=0 MERGE_OK=true RUN_UNREADABLE=true"]) {
    const r = await publishTokens({ state });
    assert.match(r.out, /REACHED_AFTER_PUBLISH/, `${state}:\n${r.out}`);
    assert.ok(existsSync(join(r.dir, "tokens-block.json")), `${state}: the block must be written:\n${r.out}`);
    assert.doesNotMatch(tokenSummaryLog(r.dir), /zero tests/, state);
    assert.equal(r.received.length, 0, `${state}: no payload was built, so nothing is POSTed`);
  }
});

test("the ledger's spend line names the artifact that ran, as the payload does (#2020)", async () => {
  // Without LANGFLOW_IMAGE the line reads `langflow_image: null`, and the two rows this
  // lane writes for one run would disagree about which build it was. Same derivation as
  // the payload, so both kinds are checked against what the platform received.
  for (const kind of [
    { env: {}, expected: "pypi:langflow==1.13.0.dev21" },
    {
      env: { TARGET_KIND: "image", LANGFLOW_IMAGE: "langflowai/langflow-nightly:1.13.0.dev21" },
      expected: "langflowai/langflow-nightly:1.13.0.dev21",
    },
  ]) {
    const r = await publishTokens({
      ledger: true,
      state: "RUN_TESTS=1 RUN_EMPTY=false RUN_PARTIAL=false",
      env: kind.env,
    });
    assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
    const lines = readFileSync(join(r.dir, "ledger", "token-history.jsonl"), "utf8").trim().split("\n");
    const line = JSON.parse(lines.at(-1));
    assert.equal(line.workflow, "daily-stable-vm", "the last line must be this run's");
    assert.equal(line.langflow_image, kind.expected);
    assert.equal(line.langflow_image, r.received[0].langflow_image, "the spend line and the run record must name one build");
  }
});

test("the token POST reads the matrix's shard count, not the requested one (#2020)", async () => {
  // SHARDS is what was asked for; SHARD_TOTAL is what the partitioner produced. Two
  // shards that both pinned openai are the whole run — read against a request for four,
  // two of them "never reported" and the run's provider is dropped as partial.
  const r = await publishTokens({ providers: ["openai", "openai"], shardTotal: 2, env: { SHARDS: "4" } });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.equal(r.received.length, 2, r.out);
  const { tokens } = r.received[1];
  assert.equal(tokens.target_provider_shards.expected, 2);
  assert.equal(tokens.target_provider, "openai");
});

test("a platform that does not answer cannot abort publish — neither POST fails the run (#2020)", async () => {
  // Port 9 on loopback: nothing listens, so both requests are refused. Before this the
  // run POST's curl exited 7 under `set -e` and phase_publish died on the spot, taking
  // the token POST, the history, the removal, the issue, Slack and the verdict with it.
  const r = await publishTokens({ endpoint: "http://127.0.0.1:9/runs" });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.match(r.out, /the QA Platform POST failed \(HTTP 000\)/);
  assert.match(r.out, /the token POST could not be sent/);
});

test("a curl that prints no status is reported as 000, not as an empty code (#2020)", async () => {
  const r = await publishTokens({ curl: "silent" });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.match(r.out, /the QA Platform POST failed \(HTTP 000\)/);
});

test("the run POST is bounded in time (#2020)", async () => {
  // A platform that accepts and never answers would otherwise hold the run with no
  // bound — and everything downstream of publish with it. Read off the argv curl was
  // actually started with, since waiting the bound out is a minute per test.
  const r = await publishTokens({ curl: "record" });
  assert.match(r.out, /REACHED_AFTER_PUBLISH/, r.out);
  assert.ok(r.curlArgs, "curl was never called");
  const at = r.curlArgs.findIndex((a) => a === "--max-time" || a === "-m");
  assert.ok(at >= 0, `the run POST has no time bound: ${r.curlArgs.join(" ")}`);
  const seconds = Number(r.curlArgs[at + 1]);
  assert.ok(seconds > 0 && seconds <= 300, `unexpected bound: ${r.curlArgs[at + 1]}`);
  assert.equal(r.received.length, 2, "the wrapper must still deliver the POST");
});

// ---------------------------------------------------------------------------
// The suite commit on the platform record (#2203)
// ---------------------------------------------------------------------------

test("suite_revision prints the clone's HEAD, and nothing outside a clone", () => {
  const head = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const inside = sourced("suite_revision");
  assert.equal(inside.status, 0, inside.stderr);
  assert.equal(inside.stdout.trim(), head);

  // REPO_DIR is assigned when the script is sourced, so it is overridden after that.
  const outside = sourced(`REPO_DIR=${JSON.stringify(makeTempDir("not-a-clone-"))}; suite_revision`);
  assert.equal(outside.status, 0, "a clone that cannot answer must not abort the phase (set -e)");
  assert.equal(outside.stdout, "", "and it must print nothing rather than a guess");
});

test("the platform record and the history row name the suite through one expression", () => {
  // Two copies of the derivation are two chances to disagree about which suite ran,
  // which is exactly what the platform pairs runs on. Both calls go through
  // suite_revision, and neither carries a derivation of its own.
  const script = readFileSync(SCRIPT, "utf8");
  const publish = script.slice(script.indexOf("phase_publish() {"), script.indexOf("phase_verdict() {"));
  const callOf = (marker, tool) => {
    const from = publish.indexOf(marker);
    assert.ok(from > 0, `${marker} moved out of phase_publish`);
    return publish.slice(from, publish.indexOf(tool, from));
  };
  // Cut at the invocation, not at the script's name: comments between the log line
  // and the call mention it too.
  const payload = callOf('log "Building the run payload"', "node scripts/build-run-payload.mjs");
  const history = callOf('log "Recording the daily history"', "node scripts/append-weekly-history.mjs");
  for (const [name, call] of [["payload", payload], ["history", history]]) {
    assert.match(call, /SUITE_SHA="\$\(suite_revision\)"/, `the ${name} call must take SUITE_SHA from suite_revision`);
    assert.doesNotMatch(call, /SUITE_SHA="\$\(git /, `the ${name} call must not derive the commit itself`);
  }
});

// ---- #2486: secrets out of the merged report before anything reads it -------------

const SCRUB_KEY = "SECRET-SCRUB-2486-provider-key-value";

function mergeWithFakeReport(dir) {
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-blobs"), { recursive: true });
  writeFileSync(join(dir, "all-blobs", "shard-1.zip"), "");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // merge-reports, faked: the report and results.json carry the key the way Playwright
  // writes it (an error's call log printing the request header).
  writeFileSync(
    join(bin, "npx"),
    [
      "#!/usr/bin/env bash",
      'mkdir -p "$PLAYWRIGHT_HTML_REPORT/data"',
      `echo '<html>api-key: ${SCRUB_KEY}</html>' > "$PLAYWRIGHT_HTML_REPORT/index.html"`,
      `echo '{"suites":[],"errors":[{"message":"api-key: ${SCRUB_KEY}"}],"stats":{"expected":1}}' > "$PLAYWRIGHT_JSON_OUTPUT_NAME"`,
      "exit 0",
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  return sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1 TEST_JOB_FAILED=0`,
      "CHECK_TARGET_VERSION=0 TARGET_EXPECTED_VERSION= TARGET_EXPECTED_REF= TARGET_EXPECTED_SHA=",
      "TARGET_RESOLUTION= TARGET_PREPARED_SHA= TARGET_REBUILT=no TARGET_REBUILD_REASON= TARGET_PREPARE_S=",
      "TARGET_VERSION_MATCH=yes",
      "phase_merge",
      'echo "SCRUB_REPORT_OK=$SCRUB_REPORT_OK"',
    ].join("\n"),
    { PATH: `${bin}:${process.env.PATH}`, PROVIDER_TEST_API_KEY: SCRUB_KEY },
  );
}

test("phase_merge removes the provider keys from the report and results.json before anything reads them (#2486)", () => {
  const dir = makeTempDir("scrub-merge-");
  try {
    const r = mergeWithFakeReport(dir);
    const out = r.stdout + r.stderr;
    assert.match(out, /SCRUB_REPORT_OK=true/, out);
    const html = readFileSync(join(dir, "playwright-report", "index.html"), "utf8");
    const results = readFileSync(join(dir, "results.json"), "utf8");
    assert.ok(!html.includes(SCRUB_KEY), "the key is still in the HTML report");
    assert.ok(!results.includes(SCRUB_KEY), "the key is still in results.json");
    assert.match(results, /\[REDACTED:PROVIDER_TEST_API_KEY\]/);
    // The order half: check-run-integrity, the first reader after the merge, prints
    // results.json's top-level error. With the scrub after the readers, the key would
    // reach this log; with it first, the log carries the marker.
    assert.match(out, /\[REDACTED:PROVIDER_TEST_API_KEY\]/, "the first reader did not see a scrubbed results.json");
    assert.ok(!out.includes(SCRUB_KEY), "the log printed the value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("phase_publish uploads a report only when the scrub verified it (#2486)", () => {
  // Fail-closed in both directions the flag can be wrong: false (the scrub failed) and
  // unset (it never ran). The `true` case is here too, or a gate that never uploads at
  // all would pass this test.
  for (const flag of ["SCRUB_REPORT_OK=true", "SCRUB_REPORT_OK=false", "unset SCRUB_REPORT_OK"]) {
    const verified = flag === "SCRUB_REPORT_OK=true";
    const dir = makeTempDir("scrub-publish-");
    try {
      mkdirSync(join(dir, "logs"), { recursive: true });
      mkdirSync(join(dir, "playwright-report"), { recursive: true });
      writeFileSync(join(dir, "playwright-report", "index.html"), "<html></html>");
      const r = sourced(
        [
          `RUN_DIR=${JSON.stringify(dir)} SHARD_TOTAL=1 TEST_JOB_FAILED=0`,
          "RUN_EMPTY=true RUN_UNREADABLE=true",
          flag,
          "phase_publish",
          'echo "REACHED_AFTER_PUBLISH"',
        ].join("\n"),
        {
          POST_QA_PLATFORM: "1",
          EVIDENCE_UPLOAD_BASE: "http://127.0.0.1:9/never",
          KEEP_LEDGER: "0",
          CREATE_ISSUE: "0",
          NOTIFY_SLACK: "0",
        },
      );
      const out = r.stdout + r.stderr;
      assert.match(out, /REACHED_AFTER_PUBLISH/, `${flag}: publish must not abort\n${out}`);
      if (verified) {
        assert.match(out, /Uploading the evidence/, `${flag}: a verified report was not uploaded\n${out}`);
        assert.doesNotMatch(out, /not verified free of secrets/);
      } else {
        assert.match(out, /not verified free of secrets — it is NOT uploaded/, `${flag}\n${out}`);
        assert.doesNotMatch(out, /Uploading the evidence/, `${flag}: the upload ran anyway`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Scheduled lanes (#2142): @destructive after shard 1's round, @serving after the shards
// ---------------------------------------------------------------------------

/**
 * A target_ssh that records WHICH script it was handed (they share an environment
 * string, so only the script tells them apart) and swallows it.
 */
function targetSshStub(log) {
  return `target_ssh() { local body; body="$(cat)"; case "$body" in *"Stop the worker"*) echo stop-worker ;; *"Start a \\\`langflow worker\\\`"*) echo "start-worker env=[$1]" ;; *) echo stop-backend ;; esac >> ${JSON.stringify(log)}; return \${WORKER_START_RC:-0}; }`;
}

/** A lane verdict file in `dir`, as scripts/lane-selection.mjs writes it. */
function writeLaneVerdict(dir, lane, over = {}) {
  const v = { version: 1, lane, tests: 0, files: [], missing: [], unexpected: [], unmapped: [], runs: [], verified: true, reason: "", ...over };
  writeFileSync(join(dir, `lane-${lane}.json`), JSON.stringify(v));
}

test("E2E_LANES takes only the lanes the table knows, and serving only where it can run", () => {
  assert.equal(sourced("echo ok", { E2E_LANES: "destructive serving" }).stdout.trim(), "ok");
  assert.equal(sourced("echo ok", { E2E_LANES: "" }).stdout.trim(), "ok", "off by default");
  for (const [env, why] of [
    [{ E2E_LANES: "enterprise" }, /E2E_LANES may name destructive, serving and background, got: 'enterprise'/],
    [{ E2E_LANES: "destructive  servng" }, /got: 'servng'/],
    [{ E2E_LANES: "serving", TARGET_KIND: "image" }, /runs only on a source target \(TARGET_KIND=image\)/],
    [{ E2E_LANES: "serving", BASE_PORT: "7870", SHARDS: "4", LANE_PORT: "7872" }, /LANE_PORT=7872 is one of the shards' ports \(7870\.\.7873\)/],
    [{ E2E_LANES: "background", LANE_PORT: "78x" }, /LANE_PORT must be a port number/],
    [{ E2E_LANES: "background", TARGET_KIND: "image" }, /E2E_LANES names background, which runs only on a source target \(TARGET_KIND=image\)/],
  ]) {
    const r = sourced("echo ok", env);
    assert.equal(r.status, 1, JSON.stringify(env));
    assert.match(r.stderr, why, JSON.stringify(env));
  }
  // The default serving port sits beside the shards', never on them.
  assert.equal(sourced('echo "$LANE_PORT"', { BASE_PORT: "7870" }).stdout.trim(), "7878");
  assert.equal(sourced("echo ok", { E2E_LANES: "destructive serving background", TARGET_SSH: "local", LANGFLOW_SRC_RUN_CMD: "/v/bin/langflow run" }).stdout.trim(), "ok");
  for (const [env, why] of [
    [{ E2E_LANES: "background", TARGET_SSH: "qa-box", LANGFLOW_SRC_RUN_CMD: "/v/bin/langflow run" }, /runs only on a local target \(TARGET_SSH=local\): a remote worker would die with its ssh session/],
    [{ E2E_LANES: "background", TARGET_SSH: "local", LANGFLOW_SRC_RUN_CMD: "" }, /needs LANGFLOW_SRC_RUN_CMD ending in ' run'/],
    [{ E2E_LANES: "serving", SERVING_PORT: "7999" }, /SERVING_PORT is now LANE_PORT .* set LANE_PORT=7999 instead/],
  ]) {
    const r = sourced("echo ok", env);
    assert.equal(r.status, 1, JSON.stringify(env));
    assert.match(r.stderr, why, JSON.stringify(env));
  }
});

test("a serving variant's switches reach the starter, quoted, and a shard's launch carries none", () => {
  const plain = sourced('backend_launch_env 7870');
  assert.doesNotMatch(plain.stdout, /LANGFLOW_SERVING_/);
  const r = sourced(`BACKEND_EXTRA_ENV="LANGFLOW_SERVING_TRUST_PROXY_HEADERS='false' "; backend_launch_env 7878`);
  assert.match(r.stdout, /LANGFLOW_SERVING_TRUST_PROXY_HEADERS='false' LANGFLOW_PORT=7878$/);
});

test("a lane's blob never stands in for a shard that died", () => {
  const { stderr, meta } = metadataFrom({}, `SHARD_TOTAL=2; : > "$RUN_DIR/all-blobs/lane-destructive-destructive-report.zip"`);
  assert.match(stderr, /only 1\/2 blobs present/);
  assert.equal(meta.lanes_complete, "true", "no lane was asked for, so none is owed");
});

test("every run a lane selected must leave its blob, and the metadata says which did not", () => {
  const after = [
    `printf '%s' '${JSON.stringify({ tests: 2, runs: [{ name: "destructive" }], verified: true, missing: [] })}' > "$RUN_DIR/lane-destructive.json"`,
    `printf '%s' '${JSON.stringify({ tests: 5, runs: [{ name: "trusted" }, { name: "required" }], verified: true, missing: [] })}' > "$RUN_DIR/lane-serving.json"`,
    `: > "$RUN_DIR/all-blobs/lane-destructive-destructive-report.zip"`,
    `: > "$RUN_DIR/all-blobs/lane-serving-trusted-report.zip"`,
  ].join("\n");
  const { meta, stderr } = metadataFrom({ E2E_LANES: "destructive serving" }, after);
  assert.equal(meta.lanes, "destructive serving");
  assert.equal(meta.lanes_selected, "destructive=2 serving=5");
  assert.equal(meta.lanes_complete, "false");
  assert.equal(meta.lanes_missing, "serving/required");
  assert.match(stderr, /lane blob\(s\) missing: serving\/required/);
  // The shards' own count is untouched by the lanes' blobs.
  assert.match(stderr + "", /^(?![\s\S]*only \d+\/1 blobs)/);
});

test("an empty lane owes no blob: nothing promoted, nothing started, nothing missing", () => {
  const after = `printf '%s' '${JSON.stringify({ tests: 0, runs: [], verified: true, missing: [] })}' > "$RUN_DIR/lane-serving.json"`;
  const { meta } = metadataFrom({ E2E_LANES: "serving" }, after);
  assert.equal(meta.lanes_complete, "true");
  assert.equal(meta.lanes_selected, "serving=0");
});

/** phase_verdict with lanes: a clean shard state, and the lane files written into RUN_DIR. */
function laneVerdict(lanes, write, extra = "") {
  const dir = makeTempDir("run-e2e-lane-verdict-");
  write(dir);
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)} RUN_EMPTY=false RUN_PARTIAL=false SHARD_COMPLETE=true TEST_JOB_FAILED=0`,
      `LISTING_VERIFIED=true LISTING_MISSING='[]' LISTING_UNEXPECTED='[]' TARGET_VERSION_MATCH=yes`,
      extra,
      `set +e; phase_verdict; code=$?; set -e; echo "EXIT=$code"`,
    ].join("\n"),
    { E2E_LANES: lanes },
  );
  return { code: Number(r.stdout.match(/EXIT=(\d+)/)?.[1] ?? -1), stdout: r.stdout, stderr: r.stderr };
}

test("the verdict fails on a lane it cannot verify, a file its listing lost, or a run with no blob", () => {
  const green = laneVerdict("destructive serving", (d) => { writeLaneVerdict(d, "destructive"); writeLaneVerdict(d, "serving"); });
  assert.equal(green.code, 0, green.stderr);

  const unverified = laneVerdict("destructive", (d) => writeLaneVerdict(d, "destructive", { verified: false, reason: "the lane's listing could not be read" }));
  assert.equal(unverified.code, 1);
  assert.match(unverified.stderr, /the destructive lane could not verify what it runs: the lane's listing could not be read/);

  // A verdict file that is not there at all is unknown, never a verified empty lane.
  const absent = laneVerdict("serving", () => {});
  assert.equal(absent.code, 1);
  assert.match(absent.stderr, /the serving lane could not verify what it runs/);

  const missing = laneVerdict("destructive", (d) => writeLaneVerdict(d, "destructive", { missing: ["tests-automations/regression/governance/x.spec.ts"] }));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /ABSENT from that lane's listing: tests-automations\/regression\/governance\/x\.spec\.ts/);

  const incomplete = laneVerdict("serving", (d) => writeLaneVerdict(d, "serving"), `LANES_COMPLETE=false LANES_MISSING="serving/required"`);
  assert.equal(incomplete.code, 1);
  assert.match(incomplete.stderr, /scheduled lane run\(s\) left no blob: serving\/required/);

  const red = laneVerdict("destructive", (d) => writeLaneVerdict(d, "destructive"), "TEST_JOB_FAILED=1");
  assert.equal(red.code, 1);
  assert.match(red.stderr, /at least one shard or scheduled lane had a failing test/);
});

/** A run directory and an npx that records how it was called and leaves a blob. */
function laneRoundFixture(exitCode = 0) {
  const dir = makeTempDir("run-e2e-lane-round-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "all-blobs"), { recursive: true });
  mkdirSync(join(dir, "wd"), { recursive: true });
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "npx"),
    `#!/usr/bin/env bash
printf 'flag=%s|%s blob=%s retries=%s args=%s\\n' "\${PW_DESTRUCTIVE:-}" "\${PW_SERVING_IDENTITY:-}" "\${PW_SHARD_FILE_LEVEL:-}" "\${PLAYWRIGHT_RETRIES-unset}" "$*" >> ${JSON.stringify(join(dir, "npx.log"))}
[ -n "\${PW_SHARD_FILE_LEVEL:-}" ] || exit 0  # the config writes no blob without it
mkdir -p "$PLAYWRIGHT_BLOB_OUTPUT_DIR" && : > "$PLAYWRIGHT_BLOB_OUTPUT_DIR/report-abc.zip"
exit ${exitCode}
`,
    { mode: 0o755 },
  );
  return { dir, bin };
}

test("a lane round runs under its flag and --grep, and files its blob and status for the merge", () => {
  const { dir, bin } = laneRoundFixture(0);
  writeLaneVerdict(dir, "destructive", { tests: 2, runs: [{ name: "destructive", env: {}, files: ["a.spec.ts", "b.spec.ts"], tests: 2 }] });
  writeFileSync(join(dir, "lane-destructive.grep"), "(?=.*(?:@destructive))(?=.*(?:@stable))");
  const r = sourced(
    `RUN_DIR=${JSON.stringify(dir)}; cd ${JSON.stringify(join(dir, "wd"))}; cp -R ${JSON.stringify(join(REPO_ROOT, "scripts"))} scripts; ln -s ${JSON.stringify(join(REPO_ROOT, "node_modules"))} node_modules
set +e; run_lane_round destructive destructive "a.spec.ts b.spec.ts" ${JSON.stringify(join(dir, "logs", "lane.log"))}; echo "RC=$?"`,
    { PATH: `${bin}:${process.env.PATH}`, RETRIES: "1" },
  );
  assert.match(r.stdout, /RC=0/, r.stderr);
  const call = readFileSync(join(dir, "npx.log"), "utf8");
  assert.match(call, /^flag=1\| blob=1 retries=1 args=playwright test --grep \(\?=\.\*\(\?:@destructive\)\)\(\?=\.\*\(\?:@stable\)\) a\.spec\.ts b\.spec\.ts$/m);
  assert.ok(existsSync(join(dir, "all-blobs", "lane-destructive-destructive-report-abc.zip")), "the blob is filed under the lane's prefix");
  assert.equal(readFileSync(join(dir, "logs", "lane-destructive-destructive.status"), "utf8").trim(), "0");

  const red = laneRoundFixture(1);
  writeLaneVerdict(red.dir, "destructive", { tests: 1, runs: [{ name: "destructive", env: {}, files: ["a.spec.ts"], tests: 1 }] });
  writeFileSync(join(red.dir, "lane-destructive.grep"), "(?=.*(?:@destructive))(?=.*(?:@stable))");
  const f = sourced(
    `RUN_DIR=${JSON.stringify(red.dir)}; cd ${JSON.stringify(join(red.dir, "wd"))}; cp -R ${JSON.stringify(join(REPO_ROOT, "scripts"))} scripts; ln -s ${JSON.stringify(join(REPO_ROOT, "node_modules"))} node_modules
set +e; run_lane_round destructive destructive "a.spec.ts" ${JSON.stringify(join(red.dir, "logs", "lane.log"))}; echo "RC=$?"`,
    { PATH: `${red.bin}:${process.env.PATH}` },
  );
  assert.match(f.stdout, /RC=1/, f.stderr);
  assert.equal(readFileSync(join(red.dir, "logs", "lane-destructive-destructive.status"), "utf8").trim(), "1");
});

test("the serving lane starts each variant with its switches, in order, and a failure reddens the run", () => {
  const dir = makeTempDir("run-e2e-serving-lane-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeLaneVerdict(dir, "serving", {
    tests: 3,
    runs: [
      { name: "trusted", env: { LANGFLOW_SERVING_TRUST_PROXY_HEADERS: "true" }, files: ["iso.spec.ts"], tests: 2 },
      { name: "untrusted", env: { LANGFLOW_SERVING_TRUST_PROXY_HEADERS: "false" }, files: ["untr.spec.ts"], tests: 1 },
    ],
  });
  const log = join(dir, "calls.log");
  // The machine-facing functions replaced after sourcing: what the lane decides is under
  // test, not the starter.
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)}; TEST_JOB_FAILED=0`,
      `start_backend_for_shard() { echo "start $1 $2 extra=[$BACKEND_EXTRA_ENV]" >> ${JSON.stringify(log)}; }`,
      `prepare_shard_workdir() { mkdir -p "$RUN_DIR/shard-$1"; }`,
      `run_lane_round() { echo "round $1 $2 files=[$3] url=$PLAYWRIGHT_BASE_URL" >> ${JSON.stringify(log)}; [ "$2" = trusted ]; }`,
      targetSshStub(log),
      `phase_lanes; echo "FAILED=$TEST_JOB_FAILED"`,
    ].join("\n"),
    { E2E_LANES: "serving", BASE_PORT: "7870", TARGET_SSH: "local" },
  );
  assert.match(r.stdout, /FAILED=1/, r.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    "start lane-serving-trusted 7878 extra=[LANGFLOW_SERVING_TRUST_PROXY_HEADERS='true' ]",
    "round serving trusted files=[iso.spec.ts] url=http://localhost:7878/",
    "stop-worker",
    "stop-backend",
    "start lane-serving-untrusted 7878 extra=[LANGFLOW_SERVING_TRUST_PROXY_HEADERS='false' ]",
    "round serving untrusted files=[untr.spec.ts] url=http://localhost:7878/",
    "stop-worker",
    "stop-backend",
  ]);

  // Nothing selected: no backend at all.
  writeLaneVerdict(dir, "serving", { tests: 0, runs: [] });
  const idle = sourced(`RUN_DIR=${JSON.stringify(dir)}; start_backend_for_shard() { echo STARTED; }; phase_lanes`, { E2E_LANES: "serving" });
  assert.doesNotMatch(idle.stdout, /STARTED/);
  assert.match(idle.stdout, /nothing selected, no variant started/);
});

test("a variant whose backend never comes up records a failed status and no blob", () => {
  const dir = makeTempDir("run-e2e-serving-down-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeLaneVerdict(dir, "serving", { tests: 1, runs: [{ name: "required", env: {}, files: ["req.spec.ts"], tests: 1 }] });
  const r = sourced(
    `RUN_DIR=${JSON.stringify(dir)}; TEST_JOB_FAILED=0; start_backend_for_shard() { return 1; }; run_lane_round() { echo RAN; }; phase_lanes; echo "FAILED=$TEST_JOB_FAILED"`,
    { E2E_LANES: "serving", TARGET_SSH: "local" },
  );
  assert.match(r.stdout, /FAILED=1/, r.stderr);
  assert.doesNotMatch(r.stdout, /RAN/);
  assert.equal(readFileSync(join(dir, "logs", "lane-serving-required.status"), "utf8").trim(), "1");
});

test("the destructive lane runs on shard 1 only, after its round and before its backend stops", () => {
  const body = readFileSync(SCRIPT, "utf8");
  const shard = body.slice(body.indexOf("run_shard() {"), body.indexOf("phase_shards() {"));
  const round = shard.indexOf('npx playwright test --grep "$STABLE_GREP"');
  const lane = shard.indexOf('status="$(destructive_after_round "$idx" "$status" "$log")"');
  const stop = shard.lastIndexOf("backend_stopper");
  assert.ok(round > 0 && lane > round && stop > lane, "order: @stable round, destructive lane, backend stop");
  assert.equal(sourced("echo $DESTRUCTIVE_SHARD").stdout.trim(), "1");
});

test("a destructive failure fails its shard, on shard 1 only and only when the lane selected something", () => {
  const dir = makeTempDir("run-e2e-destructive-after-");
  writeLaneVerdict(dir, "destructive", { tests: 1, runs: [{ name: "destructive", env: {}, files: ["a.spec.ts"], tests: 1 }] });
  const after = (idx, status, roundRc, lanes = "destructive") => sourced(
    `RUN_DIR=${JSON.stringify(dir)}; run_lane_round() { echo "ROUND $1 $3" >&2; return ${roundRc}; }; destructive_after_round ${idx} ${status} /dev/null`,
    { E2E_LANES: lanes },
  );
  const red = after(1, 0, 1);
  assert.equal(red.stdout, "1", red.stderr);
  assert.match(red.stderr, /ROUND destructive a\.spec\.ts/);
  assert.equal(after(1, 0, 0).stdout, "0", "a green lane leaves a green shard green");
  assert.equal(after(1, 2, 0).stdout, "2", "the round's own failure is kept");
  assert.equal(after(1, 2, 1).stdout, "2", "and not overwritten by the lane's");
  const other = after(2, 0, 1);
  assert.equal(other.stdout, "0");
  assert.doesNotMatch(other.stderr, /ROUND/, "only DESTRUCTIVE_SHARD runs the lane");
  assert.doesNotMatch(after(1, 0, 1, "serving").stderr, /ROUND/, "nor when the lane is off");
  writeLaneVerdict(dir, "destructive", { tests: 0, runs: [] });
  assert.doesNotMatch(after(1, 0, 1).stderr, /ROUND/, "nor when nothing is promoted");
});

test("a lane round that collects nothing is red, never a valid empty blob", () => {
  // No --pass-with-no-tests: a round starts only when the listing found tests, so zero
  // collected is a loss (#1764's shape per lane), and Playwright's own exit says so.
  const body = readFileSync(SCRIPT, "utf8");
  const fn = body.slice(body.indexOf("run_lane_round() {"), body.indexOf("destructive_after_round() {"));
  assert.ok(fn.includes("npx playwright test"), "could not isolate run_lane_round");
  assert.doesNotMatch(fn.replace(/^\s*#.*$/gm, ""), /--pass-with-no-tests/);
});

test("a shard working copy needs no idx in its caller's scope", () => {
  // `local idx="$1" wd=".../shard-$idx"` expanded the CALLER's idx: right inside
  // run_shard, `idx: unbound variable` for the serving lane, whose first live run
  // died there (#2142).
  const dir = makeTempDir("run-e2e-workdir-");
  const r = sourced(`RUN_DIR=${JSON.stringify(dir)}; unset idx; prepare_shard_workdir lane-serving-trusted && echo MADE`);
  assert.match(r.stdout, /MADE/, r.stderr);
  assert.ok(existsSync(join(dir, "shard-lane-serving-trusted", "scripts", "run-e2e.sh")), "the copy is in the variant's own directory");
  assert.ok(existsSync(join(dir, "shard-lane-serving-trusted", "node_modules")), "node_modules is linked");
});

test("a serving variant that dies with its backend up still stops it, so the next one can start", () => {
  const dir = makeTempDir("run-e2e-serving-abort-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeLaneVerdict(dir, "serving", {
    tests: 2,
    runs: [
      { name: "trusted", env: {}, files: ["iso.spec.ts"], tests: 1 },
      { name: "required", env: {}, files: ["req.spec.ts"], tests: 1 },
    ],
  });
  const log = join(dir, "calls.log");
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)}; TEST_JOB_FAILED=0`,
      `start_backend_for_shard() { echo "start $1" >> ${JSON.stringify(log)}; }`,
      `prepare_shard_workdir() { mkdir -p "$RUN_DIR/shard-$1"; }`,
      // The first variant aborts the subshell outright, as a `set -e` failure would.
      `run_lane_round() { echo "round $2" >> ${JSON.stringify(log)}; [ "$2" = trusted ] && exit 3; return 0; }`,
      targetSshStub(log),
      `phase_lanes; echo "FAILED=$TEST_JOB_FAILED"`,
    ].join("\n"),
    { E2E_LANES: "serving", TARGET_SSH: "local" },
  );
  assert.match(r.stdout, /FAILED=1/, r.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start lane-serving-trusted", "round trusted", "stop-worker", "stop-backend", "start lane-serving-required", "round required", "stop-worker", "stop-backend"]);
});

test("the background lane starts its worker after the instance, on the same port, and stops it first", () => {
  const dir = makeTempDir("run-e2e-background-lane-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeLaneVerdict(dir, "background", {
    tests: 3,
    runs: [
      { name: "queued", env: { LANGFLOW_BACKGROUND_BACKEND: "scaled" }, worker: false, files: ["held.spec.ts"], tests: 1 },
      { name: "worker", env: { LANGFLOW_BACKGROUND_BACKEND: "scaled" }, worker: true, files: ["run.spec.ts"], tests: 2 },
    ],
  });
  const log = join(dir, "calls.log");
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)}; TEST_JOB_FAILED=0`,
      `start_backend_for_shard() { echo "start $1 $2 extra=[$BACKEND_EXTRA_ENV]" >> ${JSON.stringify(log)}; }`,
      `prepare_shard_workdir() { mkdir -p "$RUN_DIR/shard-$1"; }`,
      `run_lane_round() { echo "round $1 $2 files=[$3]" >> ${JSON.stringify(log)}; }`,
      targetSshStub(log),
      `phase_lanes; echo "FAILED=$TEST_JOB_FAILED"`,
    ].join("\n"),
    { E2E_LANES: "background", BASE_PORT: "7870", TARGET_SSH: "local", LANGFLOW_SRC_RUN_CMD: "/venv/bin/langflow run" },
  );
  assert.match(r.stdout, /FAILED=0/, r.stderr);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(calls.map((l) => l.replace(/ env=\[.*\]$/, "")), [
    "start lane-background-queued 7878 extra=[LANGFLOW_BACKGROUND_BACKEND='scaled' ]",
    "round background queued files=[held.spec.ts]",
    "stop-worker",
    "stop-backend",
    "start lane-background-worker 7878 extra=[LANGFLOW_BACKGROUND_BACKEND='scaled' ]",
    "start-worker",
    "round background worker files=[run.spec.ts]",
    "stop-worker",
    "stop-backend",
  ]);
  // The worker is pointed at the instance's port, with the command that serves it.
  const start = calls.find((l) => l.startsWith("start-worker"));
  assert.match(start, /LANGFLOW_SRC_RUN_CMD='\/venv\/bin\/langflow run' /);
  assert.match(start, /LANGFLOW_BACKGROUND_BACKEND='scaled' LANGFLOW_PORT=7878 bash -s\]$/);
});

test("a worker that does not start reddens the run, records the variant's status, and stops the instance", () => {
  const dir = makeTempDir("run-e2e-background-noworker-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeLaneVerdict(dir, "background", { tests: 1, runs: [{ name: "worker", env: {}, worker: true, files: ["run.spec.ts"], tests: 1 }] });
  const log = join(dir, "calls.log");
  const r = sourced(
    [
      `RUN_DIR=${JSON.stringify(dir)}; TEST_JOB_FAILED=0`,
      `start_backend_for_shard() { echo "start" >> ${JSON.stringify(log)}; }`,
      `prepare_shard_workdir() { mkdir -p "$RUN_DIR/shard-$1"; }`,
      `run_lane_round() { echo RAN >> ${JSON.stringify(log)}; }`,
      targetSshStub(log),
      `phase_lanes; echo "FAILED=$TEST_JOB_FAILED"`,
    ].join("\n"),
    { E2E_LANES: "background", TARGET_SSH: "local", LANGFLOW_SRC_RUN_CMD: "/v/bin/langflow run", WORKER_START_RC: "1" },
  );
  assert.match(r.stdout, /FAILED=1/, r.stderr);
  assert.match(r.stderr, /lane background\/worker: the worker did not start/);
  const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => l.replace(/ env=\[.*\]$/, ""));
  assert.deepEqual(calls.slice(0, 2), ["start", "start-worker"]);
  assert.ok(!calls.includes("RAN"), "no round without its worker");
  assert.ok(calls.includes("stop-backend"), "the instance is stopped");
  assert.ok(calls.indexOf("stop-worker") > -1 && calls.indexOf("stop-worker") < calls.indexOf("stop-backend"), `the worker is stopped before the instance it holds: ${calls}`);
  assert.equal(readFileSync(join(dir, "logs", "lane-background-worker.status"), "utf8").trim(), "1");
});

test("the run's own cleanup stops a lane's worker, then its instance, and only when a variant lane ran", () => {
  const dir = makeTempDir("run-e2e-lane-cleanup-");
  const cleanupCalls = (lanes) => {
    const log = join(dir, `cleanup-${lanes.replace(/\W+/g, "_") || "none"}.log`);
    writeFileSync(log, "");
    const r = sourced(
      [targetSshStub(log), `SHARD_TOTAL=1 WITH_ECHO=0 WITH_OLLAMA=0 KEEP_BACKENDS=0; HELD_SESSIONS=(); set +e; cleanup; echo DONE`].join("\n"),
      { E2E_LANES: lanes, TARGET_SSH: "local", LANGFLOW_SRC_RUN_CMD: "/v/bin/langflow run" },
    );
    assert.match(r.stdout, /DONE/, r.stderr);
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  };
  // One shard's stop, then the lane port's worker and instance, in that order.
  assert.deepEqual(cleanupCalls("background"), ["stop-backend", "stop-worker", "stop-backend"]);
  assert.deepEqual(cleanupCalls("serving"), ["stop-backend", "stop-worker", "stop-backend"]);
  assert.deepEqual(cleanupCalls("destructive"), ["stop-backend"], "no variant lane, no lane port to clear");
});
