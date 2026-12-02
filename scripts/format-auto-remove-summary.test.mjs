// Unit tests for the auto-removal issue-body formatter (issue #1031).
// Run with: npm run test:scripts
//
// This block IS the daily umbrella's `@stable` section. Its job since #1031 is
// to keep two things apart that a wedged run mashes together: failures the run
// can attribute to their spec, and failures that only describe a dead backend.
// Getting that wrong is expensive in a specific way — on run 30374528125 triage
// read 14 collateral specs as 14 broken specs and paid a full cycle for it.
//
// The script is a plain stdout filter, so drive it as one rather than importing:
// the argv-in/stdout-out contract is what `scripts/run-e2e.sh` actually uses (and
// what the retired `.github/actions/auto-remove-stable` used before #2171).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/tmp-dir.mjs";
import {
  COMMITTED_FOOTER,
  removedHeadline,
  withoutCommittedClaim,
} from "./lib/auto-remove-claim.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "format-auto-remove-summary.mjs");

function render(result) {
  const dir = makeTempDir("fmt-1031-");
  try {
    const file = path.join(dir, "auto-remove-result.json");
    fs.writeFileSync(file, JSON.stringify(result));
    return execFileSync(process.execPath, [SCRIPT, file], { encoding: "utf-8" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const collateral = (title) => ({
  file: `tests/x/${title}.spec.ts`,
  title,
  line: 4,
  signature: "api-request-timeout",
  why: "a direct REST call to the backend never answered",
  error: "TimeoutError: apiRequestContext.get: Timeout 20000ms exceeded.",
});

test("an all-collateral run says so instead of reading as a clean triage", () => {
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 3,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [collateral("a"), collateral("b"), collateral("c")],
    backendWedged: "true",
  });

  assert.match(md, /3 hard failure\(s\) are NOT attributable/);
  assert.match(md, /all 3 hard failure\(s\) were non-attributable/);
  // The pre-#1031 wording alone would have read as "nothing to see here".
  assert.doesNotMatch(md, /^No per-test `@stable` hard failures were auto-removed\./m);
  assert.match(md, /Do not open a per-spec issue for these/);
  assert.match(md, /measured a mid-run outage/);
});

test("collateral is rendered BEFORE the removals, and the two never merge", () => {
  const md = render({
    status: "removed",
    threshold: 5,
    hardFailures: 2,
    attributableFailures: 1,
    removed: [{ file: "tests/x/broken.spec.ts", title: "broken", line: 9, soleTag: false }],
    skipped: [],
    exempt: [collateral("wedged")],
    backendWedged: "true",
  });

  assert.ok(md.indexOf("NOT attributable") < md.indexOf("Auto-removed"), md);
  assert.match(md, /Auto-removed `@stable`\*\* from 1 hard-failing test\(s\)/);
  assert.match(md, /- `tests\/x\/wedged\.spec\.ts` — wedged _\(api-request-timeout/);
  assert.match(md, /- `tests\/x\/broken\.spec\.ts` — broken/);
});

test("the liveness verdict only changes the wording, never the claim", () => {
  const base = {
    status: "none",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [collateral("a")],
  };

  assert.match(render({ ...base, backendWedged: "false" }), /measured \*\*no\*\* outage/);
  assert.match(render({ ...base, backendWedged: "" }), /not measured/);
  // Whatever the verdict, the exemption itself is stated the same way.
  for (const backendWedged of ["true", "false", ""]) {
    assert.match(render({ ...base, backendWedged }), /`@stable` was \*\*left in place\*\*/);
  }
});

test("a guard-tripped run still names its collateral and explains the count", () => {
  // The early return in the script must not cost the labelling: the wide wedge
  // is precisely the run whose issue body has to lead with the cause.
  const md = render({
    status: "guard_tripped",
    threshold: 5,
    hardFailures: 19,
    attributableFailures: 5,
    removed: [],
    skipped: [],
    exempt: Array.from({ length: 14 }, (_, i) => collateral(`c${i}`)),
    backendWedged: "true",
  });

  assert.match(md, /14 hard failure\(s\) are NOT attributable/);
  assert.match(md, /Mass-failure guard tripped/);
  assert.match(md, /counts \*\*every\*\* hard failure, collateral included \(14 of 19/);
  assert.match(md, /the 5 attributable/);
});

// ─── The guard count beside hardFailures (#2116) ──────────────────────────────

test("2026-09-30: a removal day with unexpected passes shows the guard count beside hardFailures", () => {
  const md = render({
    status: "removed",
    threshold: 5,
    hardFailures: 7,
    attributableFailures: 7,
    unexpectedPasses: 2,
    guardCount: 5,
    removed: Array.from({ length: 7 }, (_, i) => ({
      file: `tests/x/t${i}.spec.ts`,
      title: `t${i}`,
      line: 4,
      soleTag: false,
    })),
    skipped: [],
    exempt: [],
    backendWedged: "",
  });

  assert.match(md, /Guard count 5 of 7 hard failures/);
  assert.match(md, /2 unexpected pass\(es\)/);
});

test("a guard-tripped day names the GUARD count, not hardFailures", () => {
  const md = render({
    status: "guard_tripped",
    threshold: 5,
    hardFailures: 9,
    attributableFailures: 9,
    unexpectedPasses: 2,
    guardCount: 7,
    removed: [],
    skipped: [],
    exempt: [collateral("c0")],
    backendWedged: "",
  });

  assert.match(md, /Mass-failure guard tripped\*\* — 7 hard failures exceed the threshold of 5/);
  assert.match(md, /Guard count 7 of 9 hard failures/);
  assert.match(md, /counts \*\*every\*\* hard failure except unexpected passes/);
  // The pre-#1031 subset promise is gone since #2116 widened the guard; the
  // exemption's own promise is what still holds.
  assert.doesNotMatch(md, /before #1031/);
  assert.match(md, /the collateral exemption never adds to what it removes/);
});

test("output from before #2116 (no guardCount) still renders the number the guard used then", () => {
  const md = render({
    status: "guard_tripped",
    threshold: 5,
    hardFailures: 7,
    attributableFailures: 7,
    removed: [],
    skipped: [],
    exempt: [],
    backendWedged: "",
  });

  assert.match(md, /— 7 hard failures exceed/);
  assert.doesNotMatch(md, /Guard count/);
});

test("a guard-tripped run that is ALL collateral does not promise attributable triage", () => {
  // The 0-attributable wording matters: "the 0 attributable failure(s) above are
  // for manual triage" would send the analyst looking for evidence that is not
  // there.
  const md = render({
    status: "guard_tripped",
    threshold: 5,
    hardFailures: 6,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: Array.from({ length: 6 }, (_, i) => collateral(`c${i}`)),
    backendWedged: "true",
  });

  assert.match(md, /Mass-failure guard tripped/);
  assert.match(md, /all 6 were collateral/);
  assert.match(md, /no per-spec evidence to triage/);
  assert.doesNotMatch(md, /the 0 attributable/);
});

test("a backtick in the error cannot break out of the code span", () => {
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [{ ...collateral("a"), error: "Error: connect ECONNREFUSED to `langflow`:7860" }],
    backendWedged: "",
  });

  // One line, and the backticks in it are only the two that open and close it.
  const line = md.split("\n").find((l) => l.includes("ECONNREFUSED"));
  assert.equal((line.match(/`/g) || []).length, 2, line);
  assert.match(line, /'langflow'/);
});

test("a run with no collateral renders exactly the pre-#1031 block", () => {
  const md = render({
    status: "removed",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 1,
    removed: [{ file: "tests/x/broken.spec.ts", title: "broken", line: 9, soleTag: true }],
    skipped: [],
    exempt: [],
    backendWedged: "false",
  });

  assert.doesNotMatch(md, /NOT attributable/);
  assert.match(md, /^🔻 \*\*Auto-removed/);
  assert.match(md, /the array was left empty, please review/);
});

test("output produced before #1031 still renders", () => {
  // The action writes and reads the JSON within one job, so this is only a
  // replay concern — but a formatter that throws on an older artifact would
  // take the umbrella issue's whole `@stable` section with it.
  const md = render({
    status: "guard_tripped",
    threshold: 5,
    hardFailures: 6,
    removed: [],
    skipped: [{ file: "tests/x/ghost.spec.ts", title: "t1", line: 4, reason: "spec file not found" }],
  });

  assert.match(md, /Mass-failure guard tripped/);
  assert.doesNotMatch(md, /NOT attributable/);
  assert.match(md, /Skipped 1/);
});

// ─── Which attempt carried the signature (#1589) ─────────────────────────────

const earlierAttemptCollateral = {
  ...collateral("intermittent"),
  via: "earlier-attempt",
  attempt: 0,
};

test("an earlier-attempt exemption says so, and names the attempt", () => {
  // It is a different claim from a last-attempt exemption: it only holds
  // because the recorder measured an outage overlapping that very attempt.
  // Rendering the two identically would hide that the widened branch fired.
  const md = render({
    status: "none",
    hardFailures: 1,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [earlierAttemptCollateral],
    disagreements: [],
  });
  assert.match(md, /attempt 0, corroborated by a measured outage overlapping it/);
});

test("a last-attempt exemption carries no attempt caveat", () => {
  const md = render({
    status: "none",
    hardFailures: 1,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [{ ...collateral("sustained"), via: "last-attempt", attempt: 1 }],
    disagreements: [],
  });
  assert.doesNotMatch(md, /corroborated by a measured outage/);
  assert.match(md, /NOT attributable to their spec/);
});

test("a declined earlier-attempt signature is NAMED, with the reason it was declined", () => {
  // The empty-collateral-block failure this exists to end: on run 32827671203
  // four of seven hard failures carried a transport-level signature on an
  // earlier attempt, and the umbrella said nothing at all about them.
  const md = render({
    status: "removed",
    hardFailures: 1,
    attributableFailures: 1,
    removed: [{ file: "tests/x/a.spec.ts", title: "a", line: 4, soleTag: false }],
    skipped: [],
    exempt: [],
    disagreements: [
      {
        file: "tests/x/a.spec.ts",
        title: "a",
        line: 4,
        signature: "api-request-timeout",
        why: "a direct REST call to the backend never answered",
        attempt: 0,
        declined: "no shard produced liveness probes, so nothing could corroborate it",
        error: "TimeoutError: apiRequestContext.get: Timeout 20000ms exceeded.",
      },
    ],
  });
  assert.match(md, /transport-level signature on an EARLIER attempt/);
  assert.match(md, /attempt 0: api-request-timeout/);
  assert.match(md, /declined: no shard produced liveness probes/);
});

test("no disagreements renders no disagreement block", () => {
  const md = render({
    status: "none",
    hardFailures: 0,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [],
    disagreements: [],
  });
  assert.doesNotMatch(md, /EARLIER attempt/);
});

test("a result produced before #1589 still renders", () => {
  // Older artifacts carry neither `disagreements` nor `via`; the formatter is
  // also run by hand over a downloaded result.
  const md = render({
    status: "none",
    hardFailures: 1,
    attributableFailures: 0,
    removed: [],
    skipped: [],
    exempt: [collateral("legacy")],
  });
  assert.match(md, /NOT attributable to their spec/);
  assert.doesNotMatch(md, /EARLIER attempt/);
  assert.doesNotMatch(md, /corroborated by a measured outage/);
});

test("the claim sentences are the shared ones, byte for byte (#1822)", () => {
  // The consumer that has to take these back when the commit fails
  // (`create-failure-issue.mjs` → `withoutCommittedClaim`) matches on these exact
  // strings. A copy on either side fails SILENTLY — by matching nothing, i.e. by
  // leaving "These were committed to `main` automatically" in an issue about a
  // commit that never happened. Same one-formatter-one-parser rule as
  // `provider-health-reason.mjs`.
  const out = render({
    status: "removed",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 1,
    removed: [{ file: "a.spec.ts", title: "t", soleTag: false }],
    skipped: [],
    exempt: [],
    disagreements: [],
  });
  assert.ok(out.includes(removedHeadline(1)), "the headline drifted from the shared copy");
  assert.ok(out.includes(COMMITTED_FOOTER), "the footer drifted from the shared copy");

  const { text, neutralized } = withoutCommittedClaim(out);
  assert.equal(neutralized, true, "the consumer no longer recognises this output");
  assert.ok(!text.includes(COMMITTED_FOOTER));
  assert.ok(!text.includes("Auto-removed"));
  assert.match(text, /a\.spec\.ts/, "the list itself must survive the correction");
});

// ─── Parameterized titles (#2604) ────────────────────────────────────────────
// A failing variant of a loop-generated test keeps its shared `@stable` on
// purpose. The umbrella must say the tag is still on `main` and why, in its own
// block: under "Skipped (needs manual review)" it read as a matcher accident.

const variantSkip = {
  file: "tests/x/batch-run-component.spec.ts",
  title: "N rows in, N outputs (google / gemini-2.5-flash)",
  line: 135,
  reason: "parameterized title: @stable is shared by every variant of this test()",
  parameterized: { template: "N rows in, N outputs (${label})", testLine: 135, unexpectedPass: false },
};

test("a failing variant of a parameterized test says the tag is still on main, and why", () => {
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 1,
    removed: [],
    skipped: [variantSkip],
    exempt: [],
  });

  assert.match(md, /1 failing variant\(s\) of a parameterized test — `@stable` is still on `main`/);
  assert.match(md, /\(for a loop over providers, including the providers the rotation runs on other days\), so it was \*\*not removed\*\* \(#2604\)/);
  assert.match(md, /needs a dedicated issue/);
  assert.match(
    md,
    /- `tests\/x\/batch-run-component\.spec\.ts:135` — \*\*N rows in, N outputs \(google \/ gemini-2\.5-flash\)\*\* _\(one tag for every variant of `N rows in, N outputs \(\$\{label\}\)`\)_/,
  );
  // Not mixed into the generic block, which a triager reads as a matcher accident.
  assert.doesNotMatch(md, /needs manual review/);
});

test("parameterized and other skips render in separate blocks", () => {
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 2,
    attributableFailures: 2,
    removed: [],
    skipped: [variantSkip, { file: "tests/x/ghost.spec.ts", title: "t1", line: 4, reason: "spec file not found" }],
    exempt: [],
  });

  assert.match(md, /1 failing variant\(s\) of a parameterized test/);
  assert.match(md, /⏭️ \*\*Skipped 1\*\* \(needs manual review\):\n- `tests\/x\/ghost\.spec\.ts` — t1 _\(spec file not found\)_/);
  assert.ok(
    md.indexOf("parameterized test") < md.indexOf("needs manual review"),
    "the kept-tag block comes first",
  );
});

test("a backtick in the template cannot break the issue body's code span", () => {
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 1,
    removed: [],
    skipped: [{ ...variantSkip, parameterized: { ...variantSkip.parameterized, template: "a `b` (${x})" } }],
    exempt: [],
  });

  assert.match(md, /every variant of `a 'b' \(\$\{x\}\)`/);
});

test("a declared variant that passed is worded as a possible fix day, not a failing variant", () => {
  // The fix day of LE-3562: the google variant's test.fail() body passes.
  const md = render({
    status: "none",
    threshold: 5,
    hardFailures: 1,
    attributableFailures: 1,
    unexpectedPasses: 1,
    guardCount: 0,
    removed: [],
    skipped: [{ ...variantSkip, parameterized: { ...variantSkip.parameterized, unexpectedPass: true } }],
    exempt: [],
  });

  assert.match(md, /1 declared variant\(s\) of a parameterized test passed — `@stable` is still on `main`/);
  assert.match(md, /possible fix day/);
  assert.match(md, /The issue the `test\.fail\(\)` cites owns confirming the fix/);
  assert.doesNotMatch(md, /failing variant/);
  assert.doesNotMatch(md, /needs a dedicated issue/);
});
