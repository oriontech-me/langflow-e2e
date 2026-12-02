// Unit tests for the @stable auto-removal script (issue #1017).
// Run with: npm run test:units
//
// This is the only script in the repo that EDITS SPEC FILES AND COMMITS THEM TO
// `main` with no human review (leadership decision — restoring a tag is the
// human-gated step, removing one is not). Its mass-failure guard is the last
// thing between an infra-red day and the whole stable suite being quarantined
// at once, and until now nothing asserted that the guard fires.
//
// The tests drive the REAL script as a subprocess, through the contract
// `scripts/run-e2e.sh` uses (`PLAYWRIGHT_JSON` +
// `MAX_AUTO_REMOVE` in, one JSON object on stdout), against throwaway spec
// files in a temp dir. Anything less would test a reimplementation of the guard
// rather than the guard: `main()` reads its threshold at module scope and writes
// to disk, so the file mutation IS the behaviour under test.
//
// The "path resolution (#476)" block at the bottom absorbs
// `tests/scripts/remove-stable-from-failures.spec.ts`, deleted with this file's
// arrival. Those three cases were Playwright specs, so running three assertions
// over a pure function booted a Langflow container and waited on the credential
// pre-flight — the cost #1017's lane exists to remove.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import {
  attemptKey,
  collectHardFailures,
  earlierFailedAttempts,
  lastFailureError,
  normalizeSpecPath,
  templateTitlePattern,
} from "./remove-stable-from-failures";
// The corroboration join is a string compare ACROSS two scripts in two
// languages, so both read the ONE normaliser and this asserts they do.
import { normalizeSpecPath as sharedNormalize } from "./lib/spec-path.mjs";
import { classifyInfraError } from "./lib/infra-signatures";
import { makeTempDir } from "./lib/tmp-dir.mjs";

const SCRIPT = path.join(__dirname, "remove-stable-from-failures.ts");

interface Result {
  status: "removed" | "none" | "guard_tripped";
  threshold: number;
  hardFailures: number;
  attributableFailures: number;
  unexpectedPasses: number;
  guardCount: number;
  removed: Array<{ file: string; title: string; line: number; soleTag: boolean }>;
  skipped: Array<{
    file: string;
    title: string;
    line: number;
    reason: string;
    parameterized?: { template: string; testLine: number; unexpectedPass: boolean };
  }>;
  exempt: Array<{
    file: string;
    title: string;
    line: number;
    signature: string;
    why: string;
    error: string;
    via: "last-attempt" | "earlier-attempt";
    attempt: number;
  }>;
  disagreements: Array<{
    file: string;
    title: string;
    line: number;
    signature: string;
    why: string;
    attempt: number;
    declined: string;
    error: string;
  }>;
  corroborationMeasured: boolean;
  corroborationUnavailable?: string;
  backendWedged: string;
}

/** Real signatures, copied from `reports/daily-history.jsonl`. */
const INFRA_ERROR = "TimeoutError: apiRequestContext.get: Timeout 20000ms exceeded.";
const PRODUCT_ERROR = "TimeoutError: locator.click: Timeout 20000ms exceeded.";

/** A minimal spec carrying one `@stable` test per title, plus decoy prose. */
function specSource(titles: string[]): string {
  return [
    "import { test } from '../fixtures/fixtures';",
    "",
    "// Promoted to @stable in the 1.10.x cycle — this comment is not a tag.",
    ...titles.flatMap((t) => [
      `test("${t}", { tag: ["@stable", "@regression"] }, async ({ page }) => {`,
      "  await page.goto('/');",
      "});",
      "",
    ]),
  ].join("\n");
}

/**
 * Run the real script over a temp workspace. `specs` maps a spec filename to
 * the titles it declares; `failures` names the (file, title) pairs the report
 * marks `unexpected`. Returns the parsed stdout plus the on-disk sources after,
 * so a test can assert that NOTHING was rewritten.
 */
function runScript(opts: {
  specs: Record<string, string[]>;
  failures?: Array<{
    file: string;
    title: string;
    status?: string;
    error?: string;
    /** Raw `tests[].results` override, for shapes `error` alone cannot express. */
    results?: unknown[];
  }>;
  maxAutoRemove?: string;
  reportPath?: string;
  reportBody?: string;
  /** The #1030 liveness verdict the action forwards; "" when unmeasured. */
  backendWedged?: string;
  /**
   * The collateral-attempt payload `report-backend-outages.mjs` writes (#1589),
   * dropped into the temp dir and pointed at through `OUTAGE_ATTEMPTS`.
   * `undefined` leaves the variable unset — the fail-closed path.
   */
  outageAttempts?: {
    measured: boolean;
    wedged?: boolean;
    /** Whether the reporter could parse the merged report at all (#1589). */
    reportRead?: boolean;
    /** Per spec path: did the shard that claims it produce probes? */
    specMeasured?: Record<string, boolean>;
    attempts: Array<{ file: string; title: string; retry: number }>;
  };
  /** Raw text for the corroboration file, for the malformed-input cases. */
  outageAttemptsBody?: string;
}): { result: Result; after: Record<string, string> } {
  const dir = makeTempDir("autoremove-");
  try {
    for (const [file, titles] of Object.entries(opts.specs)) {
      fs.writeFileSync(path.join(dir, file), specSource(titles));
    }

    // Playwright's JSON reporter emits `spec.file` relative to its rootDir, and
    // records the absolute rootDir in `config` — the shape #476 taught the
    // script to resolve. Reproduce it rather than shortcutting to absolute paths.
    const report = {
      config: { rootDir: dir },
      suites: (opts.failures ?? []).map((f, i) => ({
        title: f.file,
        file: f.file,
        specs: [
          {
            title: f.title,
            file: f.file,
            line: 4 + i,
            tests: [
              {
                status: f.status ?? "unexpected",
                // The retry shape Playwright actually emits, so the exemption is
                // exercised through `results[].error`, not a shortcut field.
                ...(f.results
                  ? { results: f.results }
                  : f.error
                    ? { results: [{ status: "failed", error: { message: f.error } }] }
                    : {}),
              },
            ],
          },
        ],
      })),
    };

    const reportPath = path.join(dir, opts.reportPath ?? "results.json");
    if (opts.reportBody !== undefined) {
      fs.writeFileSync(reportPath, opts.reportBody);
    } else if (opts.reportPath !== "missing.json") {
      fs.writeFileSync(reportPath, JSON.stringify(report));
    }

    let outageAttemptsPath = "";
    if (opts.outageAttempts || opts.outageAttemptsBody !== undefined) {
      outageAttemptsPath = path.join(dir, "outage-attempts.json");
      fs.writeFileSync(
        outageAttemptsPath,
        opts.outageAttemptsBody ?? JSON.stringify(opts.outageAttempts),
      );
    }

    const stdout = execFileSync(
      process.execPath,
      ["--require", "ts-node/register", SCRIPT],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          PLAYWRIGHT_JSON: reportPath,
          MAX_AUTO_REMOVE: opts.maxAutoRemove ?? "5",
          BACKEND_WEDGED: opts.backendWedged ?? "",
          OUTAGE_ATTEMPTS: outageAttemptsPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const after: Record<string, string> = {};
    for (const file of Object.keys(opts.specs)) {
      after[file] = fs.readFileSync(path.join(dir, file), "utf-8");
    }
    return { result: JSON.parse(stdout) as Result, after };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ─── The mass-failure guard ──────────────────────────────────────────────────

test("guard trips above the threshold and rewrites NOTHING", () => {
  // A red day where everything fails is almost always infra (container did not
  // boot, provider outage) — not per-test rot. Removing @stable from all of it
  // would quarantine the stable suite in one unreviewed commit.
  const titles = ["t1", "t2", "t3", "t4", "t5", "t6"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": titles },
    failures: titles.map((title) => ({ file: "fixture-1017-a.spec.ts", title })),
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 6);
  assert.equal(result.threshold, 5);
  assert.deepEqual(result.removed, []);
  // The assertion that matters: the file on disk is byte-identical.
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

test("exactly at the threshold still proceeds (the guard is strictly greater-than)", () => {
  const titles = ["t1", "t2", "t3", "t4", "t5"];
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": titles },
    failures: titles.map((title) => ({ file: "fixture-1017-a.spec.ts", title })),
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "removed");
  assert.equal(result.removed.length, 5);
  // No `tag` array still holds it. (The prose mention in the header comment is
  // expected to survive — that is the point of the AST-located edit.)
  assert.equal(after["fixture-1017-a.spec.ts"].includes('"@stable"'), false);
  assert.match(after["fixture-1017-a.spec.ts"], /Promoted to @stable in the 1\.10\.x cycle/);
  // Every other tag survives — removal is per-element, not per-array.
  assert.equal(after["fixture-1017-a.spec.ts"].match(/@regression/g)?.length, 5);
});

test("the threshold is read from MAX_AUTO_REMOVE, not hardcoded", () => {
  // The workflow passes it as an input (default 5); a stricter day can lower it.
  const titles = ["t1", "t2"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": titles },
    failures: titles.map((title) => ({ file: "fixture-1017-a.spec.ts", title })),
    maxAutoRemove: "1",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.threshold, 1);
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

test("guard counts failures ACROSS files, not per file", () => {
  // Three files failing twice each is still a six-failure day.
  const titles = ["t1", "t2"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": titles, "fixture-1017-b.spec.ts": titles, "fixture-1017-c.spec.ts": titles },
    failures: ["fixture-1017-a.spec.ts", "fixture-1017-b.spec.ts", "fixture-1017-c.spec.ts"].flatMap((file) =>
      titles.map((title) => ({ file, title })),
    ),
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 6);
  for (const file of ["fixture-1017-a.spec.ts", "fixture-1017-b.spec.ts", "fixture-1017-c.spec.ts"]) {
    assert.equal(after[file], before);
  }
});

// ─── Unexpected passes and the guard (#2116) ─────────────────────────────────
//
// A `test.fail()` whose body passed is reported `unexpected` — a hard failure for
// its own tag, on purpose (#2027) — but it is the fix-day signal of a declared bug,
// the opposite of an infra day, so the guard does not count it. The shape below is
// what Playwright 1.58.2 emits for one (see scripts/lib/unexpected-pass.mjs).
const PASSED_ATTEMPTS = [
  { status: "passed", retry: 0 },
  { status: "passed", retry: 1 },
  { status: "passed", retry: 2 },
];

test("2026-09-30: five hard failures plus two unexpected passes do NOT trip the guard", () => {
  // The VM run 20260930T080030Z: 7 `unexpected`, 2 of them `test.fail()` bodies
  // that passed (memory-base-ingestion:367, flow-lock:292). The guard tripped on
  // 7 > 5 and five real failures needed a manual quarantine.
  const real = ["r1", "r2", "r3", "r4", "r5"];
  const fixed = ["memory-base-ingestion", "flow-lock"];
  const { result, after } = runScript({
    specs: { "fixture-2116-a.spec.ts": [...real, ...fixed] },
    failures: [
      ...real.map((title) => ({ file: "fixture-2116-a.spec.ts", title, error: PRODUCT_ERROR })),
      ...fixed.map((title) => ({ file: "fixture-2116-a.spec.ts", title, results: PASSED_ATTEMPTS })),
    ],
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "removed");
  assert.equal(result.hardFailures, 7);
  assert.equal(result.unexpectedPasses, 2);
  assert.equal(result.guardCount, 5);
  // The unexpected passes' own tag handling is unchanged (#2027): all seven go.
  assert.deepEqual(
    result.removed.map((r) => r.title).sort(),
    [...real, ...fixed].sort(),
  );
  assert.equal(after["fixture-2116-a.spec.ts"].includes('"@stable"'), false);
});

test("unexpected passes never HIDE a real mass-failure day", () => {
  // Six real failures still trip the guard whatever else passed unexpectedly.
  const real = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const titles = [...real, "fixed"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-2116-a.spec.ts": titles },
    failures: [
      ...real.map((title) => ({ file: "fixture-2116-a.spec.ts", title, error: PRODUCT_ERROR })),
      { file: "fixture-2116-a.spec.ts", title: "fixed", results: PASSED_ATTEMPTS },
    ],
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 7);
  assert.equal(result.guardCount, 6);
  assert.equal(after["fixture-2116-a.spec.ts"], before);
});

test("an earlier timed-out attempt does not stop a passing last attempt being excluded", () => {
  // `[timedOut, passed]` is still an unexpected pass: a `timedOut` is not the
  // `failed` a `test.fail()` expects, and the last attempt decides (#2009).
  const real = ["r1", "r2", "r3", "r4", "r5"];
  const { result } = runScript({
    specs: { "fixture-2116-a.spec.ts": [...real, "fixed"] },
    failures: [
      ...real.map((title) => ({ file: "fixture-2116-a.spec.ts", title, error: PRODUCT_ERROR })),
      {
        file: "fixture-2116-a.spec.ts",
        title: "fixed",
        results: [
          { status: "timedOut", retry: 0, error: { message: PRODUCT_ERROR } },
          { status: "passed", retry: 1 },
        ],
      },
    ],
    maxAutoRemove: "5",
  });

  assert.equal(result.unexpectedPasses, 1);
  assert.equal(result.guardCount, 5);
  assert.equal(result.status, "removed");
});

test("a failure whose LAST attempt failed is counted, even after an earlier pass", () => {
  // The predicate keys on the last attempt; a `[passed, failed]` test is a real
  // hard failure for the guard, not a fix day. A SYNTHETIC shape — Playwright
  // would report it `flaky`, not `unexpected` — kept because it pins the
  // "last, not any, attempt" half of the predicate, which no real shape does.
  const titles = ["r1", "r2", "r3", "r4", "r5", "late"];
  const { result } = runScript({
    specs: { "fixture-2116-a.spec.ts": titles },
    failures: [
      ...titles.slice(0, 5).map((title) => ({ file: "fixture-2116-a.spec.ts", title, error: PRODUCT_ERROR })),
      {
        file: "fixture-2116-a.spec.ts",
        title: "late",
        results: [
          { status: "passed", retry: 0 },
          { status: "failed", retry: 1, error: { message: PRODUCT_ERROR } },
        ],
      },
    ],
    maxAutoRemove: "5",
  });

  assert.equal(result.unexpectedPasses, 0);
  assert.equal(result.guardCount, 6);
  assert.equal(result.status, "guard_tripped");
});

// ─── The infra-signature exemption (#1031) ───────────────────────────────────
//
// The mass-failure guard above only covers the WIDE wedge. The hole these cases
// close is the NARROW one: on run 30374528125 the backend wedged and 14 of 19
// hard failures described that one backend — we escaped by luck, because 19 > 5
// tripped the guard. A wedge costing FIVE tests would have stripped five
// innocent tags in an unreviewed commit to `main`.

test("a narrow wedge (at the threshold) exempts every collateral spec and rewrites NOTHING", () => {
  const titles = ["t1", "t2", "t3", "t4", "t5"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": titles },
    failures: titles.map((title) => ({ file: "fixture-1031-a.spec.ts", title, error: INFRA_ERROR })),
    maxAutoRemove: "5",
  });

  // Pre-#1031 this exact report returned "removed" with five removals.
  assert.equal(result.status, "none");
  assert.equal(result.hardFailures, 5);
  assert.equal(result.attributableFailures, 0);
  assert.equal(result.removed.length, 0);
  assert.equal(result.exempt.length, 5);
  assert.deepEqual([...new Set(result.exempt.map((e) => e.signature))], ["api-request-timeout"]);
  assert.equal(after["fixture-1031-a.spec.ts"], before);
});

test("collateral is exempted while the attributable failure in the same run is still removed", () => {
  // The mixed shape of a real wedged day. The exemption must not become a blanket
  // amnesty: a spec that failed on its own error still loses the tag.
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": ["wedged", "broken"] },
    failures: [
      { file: "fixture-1031-a.spec.ts", title: "wedged", error: INFRA_ERROR },
      { file: "fixture-1031-a.spec.ts", title: "broken", error: PRODUCT_ERROR },
    ],
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "removed");
  assert.equal(result.hardFailures, 2);
  assert.equal(result.attributableFailures, 1);
  assert.deepEqual(result.removed.map((r) => r.title), ["broken"]);
  assert.deepEqual(result.exempt.map((e) => e.title), ["wedged"]);
  const after1 = after["fixture-1031-a.spec.ts"];
  assert.match(after1, /test\("wedged", \{ tag: \["@stable", "@regression"\] \}/);
  assert.match(after1, /test\("broken", \{ tag: \["@regression"\] \}/);
});

test("an ambiguous error does NOT exempt — the list must stay narrow", () => {
  // `locator.click: Timeout` is the single most common signature in
  // reports/daily-history.jsonl and a wedge produces plenty of it. Exempting it
  // would switch auto-removal off for most genuine regressions too.
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": ["t1"] },
    failures: [{ file: "fixture-1031-a.spec.ts", title: "t1", error: PRODUCT_ERROR }],
  });

  assert.equal(result.status, "removed");
  assert.deepEqual(result.exempt, []);
  // Quoted: `specSource` also plants the tag in prose, which must survive.
  assert.equal(after["fixture-1031-a.spec.ts"].includes('"@stable"'), false);
});

test("a failure with NO error at all is treated as attributable, not exempt", () => {
  // Fail-closed in the direction that keeps the mechanism working: an absent
  // error is not evidence of a wedge. (`error_signature: "unknown"` appears 13
  // times in the history file.)
  const { result } = runScript({
    specs: { "fixture-1031-a.spec.ts": ["t1"] },
    failures: [{ file: "fixture-1031-a.spec.ts", title: "t1" }],
  });

  assert.equal(result.status, "removed");
  assert.equal(result.attributableFailures, 1);
  assert.deepEqual(result.exempt, []);
});

test("the guard still counts collateral — and still labels it", () => {
  // Deliberate: netting the exempt failures out of the count would make the
  // guard fire LESS often than before #1031 and remove tags a pre-#1031 run
  // would have left alone. The removal set stays a subset. The labelling,
  // though, has to survive the early return — the wide wedge is the run that
  // most needs the issue body to name the cause.
  const titles = ["t1", "t2", "t3", "t4", "t5", "t6"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": titles },
    failures: titles.map((title, i) => ({
      file: "fixture-1031-a.spec.ts",
      title,
      error: i < 4 ? INFRA_ERROR : PRODUCT_ERROR,
    })),
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 6);
  assert.equal(result.attributableFailures, 2);
  assert.equal(result.exempt.length, 4);
  assert.equal(after["fixture-1031-a.spec.ts"], before);
});

test("the exemption does not depend on the liveness verdict", () => {
  // BACKEND_WEDGED is wording only. It has to be, or the exemption would fold
  // on exactly the run where the recorder produced nothing — the run whose
  // backend state is least known.
  for (const backendWedged of ["", "false", "true"]) {
    const { result } = runScript({
      specs: { "fixture-1031-a.spec.ts": ["t1"] },
      failures: [{ file: "fixture-1031-a.spec.ts", title: "t1", error: INFRA_ERROR }],
      backendWedged,
    });
    assert.equal(result.exempt.length, 1, `wedged=${JSON.stringify(backendWedged)}`);
    assert.equal(result.backendWedged, backendWedged);
    assert.equal(result.removed.length, 0);
  }
});

test("the signature is matched anywhere in the error, not only on line one", () => {
  // A wedge frequently surfaces as an assertion header whose CAUSE line is the
  // transport error. Matching the first line only (what build-run-payload.mjs
  // stores as `error_signature`) would miss it.
  const { result } = runScript({
    specs: { "fixture-1031-a.spec.ts": ["t1"] },
    failures: [
      {
        file: "fixture-1031-a.spec.ts",
        title: "t1",
        error: "Error: flow build failed\nCause: connect ECONNREFUSED 127.0.0.1:7860",
      },
    ],
  });

  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].signature, "connection-refused");
});

test("a transport cause DEEP in the message still exempts — truncation is display-only", () => {
  // The regression this pins: the error was cut to ERROR_MAX chars BEFORE being
  // classified, so an assertion header plus a Playwright call log pushed the
  // `Cause:` line out of range and the innocent spec lost its tag anyway — the
  // exact harm #1031 exists to prevent.
  const deepCause =
    "Error: expect(received).toBeVisible() failed\n\n" +
    "Locator: getByTestId('chat-message-ai-response')\nExpected: visible\n" +
    "Received: <element(s) not found>\nTimeout: 30000ms\n\nCall log:\n" +
    Array.from(
      { length: 6 },
      (_, i) => `  - waiting for getByTestId('chat-message-ai-response') attempt ${i}`,
    ).join("\n") +
    "\nCause: connect ECONNREFUSED 127.0.0.1:7860";
  assert.ok(
    deepCause.indexOf("ECONNREFUSED") > 240,
    "fixture must push the cause past the display limit to be meaningful",
  );

  const titles = ["t1"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": titles },
    failures: [{ file: "fixture-1031-a.spec.ts", title: "t1", error: deepCause }],
  });

  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].signature, "connection-refused");
  assert.equal(after["fixture-1031-a.spec.ts"], before);
  // The issue body still carries a bounded excerpt, not the whole call log.
  assert.ok(result.exempt[0].error.length <= 241, String(result.exempt[0].error.length));
  assert.match(result.exempt[0].error, /…$/);
});

test("the transport error is found past errors[0] — the timedOut wrapper shape", () => {
  // A test that times out while an API call hangs: Playwright puts the timeout
  // wrapper in `error` and the pending call in a later `errors[]` entry. Reading
  // only `error`/`errors[0]` would classify this as attributable.
  const { result } = runScript({
    specs: { "fixture-1031-a.spec.ts": ["t1"] },
    failures: [
      {
        file: "fixture-1031-a.spec.ts",
        title: "t1",
        results: [
          {
            status: "timedOut",
            error: { message: "Test timeout of 300000ms exceeded." },
            errors: [
              { message: "Test timeout of 300000ms exceeded." },
              { message: INFRA_ERROR },
            ],
          },
        ],
      },
    ],
  });

  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].signature, "api-request-timeout");
});

test("a wide wedge with NO attributable failure still reports guard_tripped", () => {
  // `status` has to keep meaning "would the guard have tripped". The triage
  // skill's own detectGuard recomputes the guard from totals.failed, so an
  // all-collateral mass-failure day reported as "none" would contradict it.
  const titles = ["t1", "t2", "t3", "t4", "t5", "t6"];
  const before = specSource(titles);
  const { result, after } = runScript({
    specs: { "fixture-1031-a.spec.ts": titles },
    failures: titles.map((title) => ({
      file: "fixture-1031-a.spec.ts",
      title,
      error: INFRA_ERROR,
    })),
    maxAutoRemove: "5",
  });

  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 6);
  assert.equal(result.attributableFailures, 0);
  assert.equal(result.exempt.length, 6);
  assert.equal(after["fixture-1031-a.spec.ts"], before);
});

test("classifyInfraError covers the transport signatures and rejects product ones", () => {
  const infra: Array<[string, string]> = [
    ["TimeoutError: apiRequestContext.get: Timeout 20000ms exceeded.", "api-request-timeout"],
    ["TimeoutError: apiRequestContext.post: Timeout 30000ms exceeded.", "api-request-timeout"],
    [
      "Error: [preflight] Langflow backend at http://localhost:7860/ is not reachable after 120000ms",
      "preflight-unreachable",
    ],
    ["Error: connect ECONNREFUSED 127.0.0.1:7860", "connection-refused"],
    ["Error: page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:7860/", "connection-refused"],
    ["Error: socket hang up", "connection-dropped"],
    ["Error: read ECONNRESET", "connection-dropped"],
    ["Error: getaddrinfo EAI_AGAIN localhost", "host-unresolvable"],
  ];
  for (const [error, id] of infra) {
    assert.equal(classifyInfraError(error)?.id, id, error);
  }

  const product = [
    "TimeoutError: locator.click: Timeout 20000ms exceeded.",
    "TimeoutError: page.waitForSelector: Timeout 30000ms exceeded.",
    "Error: expect(locator).toBeVisible() failed",
    "Error: Playground must show a 'Called tool' indicator",
    "",
    null,
    undefined,
  ];
  for (const error of product) {
    assert.equal(classifyInfraError(error), null, String(error));
  }
});

test("lastFailureError reads the LAST failed attempt, ANSI stripped", () => {
  // Retries are what a wedge burns; the final attempt is the one that decided
  // the verdict, so a first-attempt product error must not mask a wedge (or the
  // other way round).
  const test0 = {
    results: [
      { status: "failed", error: { message: PRODUCT_ERROR } },
      { status: "failed", error: { message: INFRA_ERROR } },
    ],
  };
  assert.equal(lastFailureError(test0), INFRA_ERROR);

  // The escape-stripped form the history file actually carries.
  assert.equal(
    lastFailureError({ results: [{ status: "failed", error: { message: "Error: [2mexpect([22mx)" } }] }),
    "Error: expect(x)",
  );

  // `errors[]` instead of `error`, and the no-result case.
  assert.equal(
    lastFailureError({ results: [{ status: "failed", errors: [{ message: INFRA_ERROR }] }] }),
    INFRA_ERROR,
  );
  assert.equal(lastFailureError({}), "");

  // Every error of the attempt is kept, and the `error === errors[0]` duplication
  // Playwright normally emits is collapsed rather than repeated.
  assert.equal(
    lastFailureError({
      results: [
        {
          status: "timedOut",
          error: { message: PRODUCT_ERROR },
          errors: [{ message: PRODUCT_ERROR }, { message: INFRA_ERROR }],
        },
      ],
    }),
    `${PRODUCT_ERROR}\n${INFRA_ERROR}`,
  );

  // No truncation here — the classifier needs the full text (#1031 review).
  const long = `${"x".repeat(400)} ECONNREFUSED`;
  assert.equal(
    lastFailureError({ results: [{ status: "failed", error: { message: long } }] }),
    long,
  );
});

// ─── Nothing to do ───────────────────────────────────────────────────────────

test("a green report removes nothing", () => {
  const before = specSource(["t1"]);
  const { result, after } = runScript({ specs: { "fixture-1017-a.spec.ts": ["t1"] }, failures: [] });

  assert.equal(result.status, "none");
  assert.equal(result.hardFailures, 0);
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

test("a missing report removes nothing", () => {
  // The suite never really ran — same conclusion as the guard, reached earlier.
  const before = specSource(["t1"]);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": ["t1"] },
    reportPath: "missing.json",
  });

  assert.equal(result.status, "none");
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

test("an unparseable report removes nothing", () => {
  const before = specSource(["t1"]);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": ["t1"] },
    reportBody: "{ this is not json",
  });

  assert.equal(result.status, "none");
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

test("a FLAKY test keeps @stable", () => {
  // Triage policy: passing on a retry is a flake, tracked by an issue, not a
  // reason to drop the tag. Only status "unexpected" counts.
  const before = specSource(["t1"]);
  const { result, after } = runScript({
    specs: { "fixture-1017-a.spec.ts": ["t1"] },
    failures: [{ file: "fixture-1017-a.spec.ts", title: "t1", status: "flaky" }],
  });

  assert.equal(result.status, "none");
  assert.equal(result.hardFailures, 0);
  assert.equal(after["fixture-1017-a.spec.ts"], before);
});

// ─── Splicing ────────────────────────────────────────────────────────────────

test("removes only the @stable element, preserving comments and the other tags", () => {
  const dir = makeTempDir("autoremove-splice-");
  try {
    const source = [
      "import { test } from '../fixtures/fixtures';",
      "",
      "/**",
      " * Promoted to @stable after the 1.10.x validation run.",
      " */",
      'test("middle", { tag: ["@release", "@stable", "@agents"] }, async () => {});',
      "",
      '// tag: ["@stable"] <- do not touch',
      'test("last", { tag: ["@release", "@stable"] }, async () => {});',
      "",
      'test("sole", { tag: ["@stable"] }, async () => {});',
      "",
      'test("untouched", { tag: ["@stable"] }, async () => {});',
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "fixture-1017-a.spec.ts"), source);
    const report = {
      config: { rootDir: dir },
      suites: [
        {
          file: "fixture-1017-a.spec.ts",
          specs: ["middle", "last", "sole"].map((title, i) => ({
            title,
            file: "fixture-1017-a.spec.ts",
            line: 6 + i,
            tests: [{ status: "unexpected" }],
          })),
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));

    const stdout = execFileSync(
      process.execPath,
      ["--require", "ts-node/register", SCRIPT],
      {
        encoding: "utf-8",
        env: { ...process.env, PLAYWRIGHT_JSON: path.join(dir, "results.json"), MAX_AUTO_REMOVE: "5" },
      },
    );
    const result = JSON.parse(stdout) as Result;
    const after = fs.readFileSync(path.join(dir, "fixture-1017-a.spec.ts"), "utf-8");

    assert.equal(result.status, "removed");
    assert.equal(result.removed.length, 3);
    assert.match(after, /test\("middle", \{ tag: \["@release", "@agents"\] \}/);
    assert.match(after, /test\("last", \{ tag: \["@release"\] \}/);
    assert.match(after, /test\("sole", \{ tag: \[\] \}/);
    // The prose survives untouched — the edit is AST-located, not textual.
    assert.match(after, / \* Promoted to @stable after the 1\.10\.x validation run\./);
    assert.match(after, /\/\/ tag: \["@stable"\] <- do not touch/);
    // A test that did not fail keeps its tag.
    assert.match(after, /test\("untouched", \{ tag: \["@stable"\] \}/);
    // `soleTag` is reported so the caller can flag an emptied array for review.
    // Sorted by title on purpose: the script splices back-to-front, so
    // `removed[]` comes out in reverse source order — an ordering the issue body
    // does not depend on and this test should not freeze.
    assert.deepEqual(
      result.removed
        .map((r) => ({ title: r.title, soleTag: r.soleTag }))
        .sort((a, b) => a.title.localeCompare(b.title)),
      [
        { title: "last", soleTag: false },
        { title: "middle", soleTag: false },
        { title: "sole", soleTag: true },
      ],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unresolvable spec path is reported, not silently swallowed", () => {
  // The #476 failure mode: every failure skipped as "spec file not found" while
  // the script exits with a clean `none`. It must surface a warning annotation.
  const dir = makeTempDir("autoremove-missing-");
  try {
    const report = {
      config: { rootDir: dir },
      suites: [
        {
          file: "fixture-1017-ghost.spec.ts",
          specs: [
            { title: "t1", file: "fixture-1017-ghost.spec.ts", line: 4, tests: [{ status: "unexpected" }] },
          ],
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));

    const proc = execFileSync(
      process.execPath,
      ["--require", "ts-node/register", SCRIPT],
      {
        encoding: "utf-8",
        env: { ...process.env, PLAYWRIGHT_JSON: path.join(dir, "results.json"), MAX_AUTO_REMOVE: "5" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const result = JSON.parse(proc) as Result;

    assert.equal(result.status, "none");
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].reason, "spec file not found");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── The report parser (exported, so tested directly) ────────────────────────

test("collectHardFailures reads nested suites and counts only 'unexpected'", () => {
  const dir = makeTempDir("autoremove-parse-");
  try {
    fs.writeFileSync(path.join(dir, "fixture-1017-deep.spec.ts"), specSource(["hard", "flaky"]));
    const reportPath = path.join(dir, "results.json");
    fs.writeFileSync(
      reportPath,
      JSON.stringify({
        config: { rootDir: dir },
        suites: [
          {
            file: "fixture-1017-deep.spec.ts",
            suites: [
              {
                file: "fixture-1017-deep.spec.ts",
                specs: [
                  { title: "hard", file: "fixture-1017-deep.spec.ts", line: 4, tests: [{ status: "unexpected" }] },
                  { title: "flaky", file: "fixture-1017-deep.spec.ts", line: 8, tests: [{ status: "flaky" }] },
                  { title: "ok", file: "fixture-1017-deep.spec.ts", line: 12, tests: [{ status: "expected" }] },
                ],
              },
            ],
          },
        ],
      }),
    );

    const failures = collectHardFailures(reportPath);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].title, "hard");
    assert.equal(failures[0].file, path.join(dir, "fixture-1017-deep.spec.ts"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectHardFailures returns [] for a missing or unparseable report", () => {
  assert.deepEqual(collectHardFailures(path.join(os.tmpdir(), "does-not-exist-1017.json")), []);

  const dir = makeTempDir("autoremove-bad-");
  try {
    const bad = path.join(dir, "results.json");
    fs.writeFileSync(bad, "{ nope");
    assert.deepEqual(collectHardFailures(bad), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Path resolution (#476) ──────────────────────────────────────────────────
//
// Absorbed from `tests/scripts/remove-stable-from-failures.spec.ts`, deleted
// with this block's arrival. These cases need a fixture UNDER `<repo>/tests`,
// not in a temp dir, because the behaviour under test is precisely the base the
// script falls back to: the Playwright JSON reporter emits `spec.file` relative
// to its rootDir (`<repo>/tests`, from `testDir: "./tests"`), and the original
// code resolved against REPO_ROOT — so every hard failure was skipped as "spec
// file not found" and the auto-remove feature never removed a single tag.
//
// The fixture name matches `tests/scripts/.auto-remove-fixture-*.ts`, which is
// git-ignored (`.gitignore:32`); the leading dot also keeps `tsc` from compiling
// it if a crash ever leaks one, since TypeScript's include globs skip dotfiles.

const TESTS_ROOT = path.join(__dirname, "..", "tests");
const FIXTURE_DIR = path.join(TESTS_ROOT, "scripts");
const FIXTURE_TITLE = "auto-remove fixture: sample stable test";
const FIXTURE_SOURCE = `import { test } from "@playwright/test";

test(
  "${FIXTURE_TITLE}",
  { tag: ["@release", "@stable"] },
  async () => {
    // Fixture for scripts/remove-stable-from-failures — never run as a real test.
  },
);
`;

/**
 * Write the throwaway fixture under `tests/scripts/` and hand back both paths:
 * `abs` to read it, `rel` in the reporter's own form (relative to `tests/`).
 * `label` keys the filename so two cases never share a file.
 */
function withTestsRootFixture<T>(
  label: string,
  fn: (paths: { abs: string; rel: string }) => T,
): T {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const abs = path.join(FIXTURE_DIR, `.auto-remove-fixture-${label}.ts`);
  fs.writeFileSync(abs, FIXTURE_SOURCE);
  try {
    return fn({ abs, rel: path.relative(TESTS_ROOT, abs) });
  } finally {
    fs.rmSync(abs, { force: true });
  }
}

/** A one-hard-failure report for the fixture, optionally carrying a rootDir. */
function fixtureReport(specFile: string, rootDir?: string): string {
  const dir = makeTempDir("autoremove-476-");
  const reportPath = path.join(dir, "results.json");
  fs.writeFileSync(
    reportPath,
    JSON.stringify({
      config: rootDir ? { rootDir } : {},
      suites: [
        {
          specs: [
            { title: FIXTURE_TITLE, file: specFile, line: 3, tests: [{ status: "unexpected" }] },
          ],
          suites: [],
        },
      ],
    }),
  );
  return reportPath;
}

test("resolves a rootDir-relative report path against tests/, not the repo root", () => {
  withTestsRootFixture("no-rootdir", ({ abs, rel }) => {
    // No `config.rootDir` at all — the exact shape that regressed in #476, where
    // REPO_ROOT was the only base tried and nothing ever resolved.
    const failures = collectHardFailures(fixtureReport(rel));

    assert.equal(failures.length, 1);
    assert.ok(path.isAbsolute(failures[0].file));
    assert.equal(failures[0].file, abs);
    assert.ok(fs.existsSync(failures[0].file));
  });
});

test("prefers the report's own config.rootDir when it is present", () => {
  withTestsRootFixture("with-rootdir", ({ abs, rel }) => {
    const failures = collectHardFailures(fixtureReport(rel, TESTS_ROOT));

    assert.equal(failures.length, 1);
    assert.equal(failures[0].file, abs);
  });
});

test("end-to-end through the tests/-relative path: @stable out, @release kept", () => {
  // The two above prove resolution; this one proves the script ACTS on it, which
  // is what #476 broke — resolution failing looked exactly like "nothing to do".
  withTestsRootFixture("end-to-end", ({ abs, rel }) => {
    const stdout = execFileSync(
      process.execPath,
      ["--require", "ts-node/register", SCRIPT],
      {
        encoding: "utf-8",
        env: { ...process.env, PLAYWRIGHT_JSON: fixtureReport(rel), MAX_AUTO_REMOVE: "5" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const result = JSON.parse(stdout) as Result;

    assert.equal(result.status, "removed");
    assert.equal(result.removed.length, 1);
    assert.equal(result.removed[0].title, FIXTURE_TITLE);
    assert.deepEqual(result.skipped, []);

    const after = fs.readFileSync(abs, "utf-8");
    assert.equal(after.includes("@stable"), false);
    assert.ok(after.includes("@release"));
  });
});

// ─── The attempt the exemption reads (#1589) ─────────────────────────────────
//
// Run 32827671203's shape, which is what this block exists for: shard 3 measured
// 156 of 894 probes down across 15 outage windows as short as 6-8 s, so the
// wedge CYCLED THROUGH the 30 s retry budget instead of burning it. Four of the
// seven hard failures carried a transport-level signature on an earlier attempt
// and lost it on the last — and the exemption, which reads only the last, scored
// all seven as attributable while the umbrella's collateral block rendered empty.
//
// The rule that lands here is deliberately narrow: an earlier attempt exempts
// ONLY with measured corroboration that the same attempt overlapped an outage on
// its own shard. Every other path keeps #1031's behaviour exactly, so the removal
// set can only ever shrink — the invariant #1031 pins.

/** attempt 0 fails transport-level, attempt 1 fails with a product error. */
function intermittentWedgeResults() {
  return [
    { status: "failed", retry: 0, error: { message: INFRA_ERROR } },
    { status: "failed", retry: 1, error: { message: PRODUCT_ERROR } },
  ];
}

test("an earlier transport-level attempt is exempt when a measured outage overlaps it", () => {
  const { result, after } = runScript({
    specs: { "fixture-1589-a.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-a.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-a.spec.ts": true },
      attempts: [{ file: "fixture-1589-a.spec.ts", title: "intermittent", retry: 0 }],
    },
  });
  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].via, "earlier-attempt");
  assert.equal(result.exempt[0].attempt, 0);
  assert.equal(result.exempt[0].signature, "api-request-timeout");
  assert.equal(result.attributableFailures, 0);
  assert.deepEqual(result.disagreements, []);
  assert.match(
    after["fixture-1589-a.spec.ts"],
    /tag: \["@stable"/,
    "the tag stays — this is collateral, not per-test rot",
  );
});

test("without corroboration the same failure stays attributable, and is NAMED", () => {
  // Branch 3 of #1589, kept as the fallback rather than the answer: the rule
  // does not widen, but the case is never silent again.
  const { result, after } = runScript({
    specs: { "fixture-1589-b.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-b.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-b.spec.ts": true },
      attempts: [],
    },
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.attributableFailures, 1);
  assert.equal(result.disagreements.length, 1);
  assert.equal(result.disagreements[0].attempt, 0);
  assert.equal(result.disagreements[0].signature, "api-request-timeout");
  assert.match(
    result.disagreements[0].declined,
    /measured the shard that ran this spec, and this attempt did not overlap/,
  );
  // The fixture carries a decoy `@stable` in a COMMENT, so the assertion has to
  // be about the tag array, not about the string appearing in the file.
  assert.doesNotMatch(
    after["fixture-1589-b.spec.ts"],
    /tag: \["@stable"/,
    "the tag IS removed — reporting the disagreement is not exempting it",
  );
});

test("corroboration for a DIFFERENT attempt of the same test does not exempt", () => {
  // The join key is (spec, title, retry). Matching on the test alone would let
  // an outage during another attempt launder the failing one.
  const { result } = runScript({
    specs: { "fixture-1589-c.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-c.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-c.spec.ts": true },
      attempts: [{ file: "fixture-1589-c.spec.ts", title: "intermittent", retry: 1 }],
    },
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.disagreements.length, 1);
});

test("corroboration for a different TEST in the same spec does not exempt", () => {
  const { result } = runScript({
    specs: { "fixture-1589-d.spec.ts": ["intermittent", "other"] },
    failures: [
      {
        file: "fixture-1589-d.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-d.spec.ts": true },
      attempts: [{ file: "fixture-1589-d.spec.ts", title: "other", retry: 0 }],
    },
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.disagreements.length, 1);
});

test("an attempt with a PRODUCT error is not exempted however well corroborated", () => {
  // The corroboration widens WHICH ATTEMPT may be read, never which signatures
  // qualify. A measured outage does not make a `locator.click` timeout
  // transport-level.
  const { result, after } = runScript({
    specs: { "fixture-1589-e.spec.ts": ["product"] },
    failures: [
      {
        file: "fixture-1589-e.spec.ts",
        title: "product",
        results: [
          { status: "failed", retry: 0, error: { message: PRODUCT_ERROR } },
          { status: "failed", retry: 1, error: { message: PRODUCT_ERROR } },
        ],
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-e.spec.ts": true },
      attempts: [
        { file: "fixture-1589-e.spec.ts", title: "product", retry: 0 },
        { file: "fixture-1589-e.spec.ts", title: "product", retry: 1 },
      ],
    },
  });
  assert.deepEqual(result.exempt, []);
  assert.deepEqual(result.disagreements, []);
  assert.doesNotMatch(after["fixture-1589-e.spec.ts"], /tag: \["@stable"/);
});

test("the LAST-attempt exemption never depends on corroboration", () => {
  // #1031's rule is untouched: a caller with no liveness data still gets it, on the
  // very run where the backend state is least known.
  const { result, after } = runScript({
    specs: { "fixture-1589-f.spec.ts": ["sustained"] },
    failures: [
      {
        file: "fixture-1589-f.spec.ts",
        title: "sustained",
        results: [
          { status: "failed", retry: 0, error: { message: PRODUCT_ERROR } },
          { status: "failed", retry: 1, error: { message: INFRA_ERROR } },
        ],
      },
    ],
  });
  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].via, "last-attempt");
  assert.equal(result.corroborationMeasured, false);
  assert.match(after["fixture-1589-f.spec.ts"], /tag: \["@stable"/);
});

test("no corroboration file at all is fail-closed, and says so", () => {
  const { result } = runScript({
    specs: { "fixture-1589-g.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-g.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.disagreements.length, 1);
  assert.match(result.disagreements[0].declined, /no corroboration file was provided/);
  assert.match(result.corroborationUnavailable ?? "", /no corroboration file/);
});

test("a malformed corroboration file is fail-closed, and names the reason", () => {
  // Reading it as "everything is corroborated" would widen auto-removal's reach
  // on the one input nobody validates — the opposite of what #1031 asks.
  const { result } = runScript({
    specs: { "fixture-1589-h.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-h.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttemptsBody: "{ not json",
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.disagreements.length, 1);
  assert.match(result.corroborationUnavailable ?? "", /could not be read/);
});

test("an unmeasured run is reported as unmeasured, not as 'no outage overlapped'", () => {
  // #1012: the absence of evidence and evidence of absence must not read alike.
  const { result } = runScript({
    specs: { "fixture-1589-i.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-i.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: false,
      reportRead: true,
      specMeasured: { "fixture-1589-i.spec.ts": false },
      attempts: [],
    },
  });
  assert.equal(result.corroborationMeasured, false);
  assert.equal(result.disagreements.length, 1);
  assert.match(
    result.disagreements[0].declined,
    /the shard that ran this spec produced no liveness probes/,
  );
});

test("the mass-failure guard still counts EVERY hard failure, exempt included", () => {
  // #1031's invariant, re-pinned because #1589 changes what counts as exempt:
  // netting the exempt ones out would make auto-removal strictly more
  // aggressive than it is today.
  const failures = Array.from({ length: 6 }, (_, i) => ({
    file: "fixture-1589-j.spec.ts",
    title: `t${i}`,
    results: intermittentWedgeResults(),
  }));
  const { result, after } = runScript({
    specs: { "fixture-1589-j.spec.ts": failures.map((f) => f.title) },
    failures,
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-j.spec.ts": true },
      attempts: failures.map((f) => ({ file: f.file, title: f.title, retry: 0 })),
    },
  });
  assert.equal(result.status, "guard_tripped");
  assert.equal(result.hardFailures, 6);
  assert.equal(result.exempt.length, 6);
  assert.equal(
    (after["fixture-1589-j.spec.ts"].match(/tag: \["@stable"/g) || []).length,
    6,
  );
});

test("earlierFailedAttempts excludes the attempt lastFailureError reads", () => {
  const testNode = {
    results: [
      { status: "failed", retry: 0, error: { message: INFRA_ERROR } },
      { status: "failed", retry: 1, error: { message: PRODUCT_ERROR } },
    ],
  };
  assert.equal(lastFailureError(testNode), PRODUCT_ERROR);
  assert.deepEqual(earlierFailedAttempts(testNode), [
    { retry: 0, error: INFRA_ERROR },
  ]);
});

test("a skipped retry is not an attempt — it carries no error to classify", () => {
  // The `test.describe.serial` abort shape (#1310): the real message sits on
  // attempt 0 and the later result is a skipped attempt with nothing in it.
  const testNode = {
    results: [
      { status: "failed", retry: 0, error: { message: INFRA_ERROR } },
      { status: "skipped", retry: 1 },
    ],
  };
  assert.equal(lastFailureError(testNode), INFRA_ERROR);
  assert.deepEqual(
    earlierFailedAttempts(testNode),
    [],
    "the only failed attempt IS the last one — it must not also be an earlier one",
  );
});

test("the join key spells spec paths the way the outage reporter does", () => {
  // The join is a string compare across two scripts in two languages; a
  // near-miss here corroborates nothing and is invisible.
  for (const spelling of ["./tests/a/b.spec.ts", "tests/a/b.spec.ts", "a/b.spec.ts"]) {
    assert.equal(normalizeSpecPath(spelling), sharedNormalize(spelling));
    assert.equal(normalizeSpecPath(spelling), "a/b.spec.ts");
  }
  assert.equal(
    attemptKey("a/b.spec.ts", "t", 0),
    ["a/b.spec.ts", "t", "0"].join("\u0000"),
  );
});

// ─── Review findings, pinned ─────────────────────────────────────────────────

test("an UNMEASURED shard is never described as measured-and-clean", () => {
  // The #1012 violation the review found and reproduced end to end: `measured`
  // is RUN-level ("any shard produced probes"), so on a run where shard 1
  // uploaded a clean summary and shard 2 uploaded nothing, a failure from shard
  // 2 was declined with "the recorder measured this shard and this attempt did
  // not overlap any outage window". The recorder never measured that shard.
  const { result } = runScript({
    specs: { "fixture-1589-k.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-k.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true, // …but that is some OTHER shard.
      reportRead: true,
      specMeasured: { "fixture-1589-k.spec.ts": false },
      attempts: [],
    },
  });
  assert.equal(result.disagreements.length, 1);
  assert.match(
    result.disagreements[0].declined,
    /the shard that ran this spec produced no liveness probes/,
  );
  assert.doesNotMatch(result.disagreements[0].declined, /did not overlap/);
});

test("a spec on NO shard summary is a third state, not a measured one", () => {
  const { result } = runScript({
    specs: { "fixture-1589-l.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-l.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "some-other.spec.ts": true },
      attempts: [],
    },
  });
  assert.match(
    result.disagreements[0].declined,
    /no shard summary claims this spec/,
  );
});

test("an unreadable merged report means no attempt was EXAMINED, not that none overlapped", () => {
  // `collectAttempts(null)` yields zero attempts, so an empty list there is the
  // absence of a check rather than its result.
  const { result } = runScript({
    specs: { "fixture-1589-m.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-m.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: { measured: true, reportRead: false, attempts: [] },
  });
  assert.match(
    result.disagreements[0].declined,
    /did not report reading the merged report, so no attempt was examined/,
  );
});

test("a payload written before this field existed does not claim a check happened", () => {
  // `reportRead` absent ⇒ treated as not read. A pre-#1589 artifact replayed by
  // hand must not produce a sentence asserting an overlap was computed.
  const { result } = runScript({
    specs: { "fixture-1589-n.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-n.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: { measured: true, attempts: [] },
  });
  assert.match(result.disagreements[0].declined, /no attempt was examined/);
});

test("a STRUCTURALLY wrong corroboration file is fail-closed, like an unparseable one", () => {
  // The `attempts` key present but not an array. The malformed branch was
  // reachable only through `JSON.parse` throwing, so mutating this return to
  // `{ measured: true, keys: new Set() }` left the whole suite green — and that
  // mutation produces the false "measured and did not overlap" sentence.
  const { result } = runScript({
    specs: { "fixture-1589-o.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-o.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttemptsBody: JSON.stringify({ measured: true, attempts: "nope" }),
  });
  assert.deepEqual(result.exempt, []);
  assert.equal(result.corroborationMeasured, false);
  assert.match(result.corroborationUnavailable ?? "", /has no `attempts` array/);
  assert.match(result.disagreements[0].declined, /no corroboration was available/);
});

test("the corroborated attempt is looked up at its OWN retry, not always at 0", () => {
  // Two of run 32827671203's four cases carry the signature on attempt 1
  // (`llm-invalid-api-key-ui.spec.ts:20` and `:88`). Hardcoding the lookup at
  // attempt 0 kept every existing test green while silently dropping exactly
  // those — every other case here puts the classifying attempt at retry 0.
  const { result, after } = runScript({
    specs: { "fixture-1589-p.spec.ts": ["late blip"] },
    failures: [
      {
        file: "fixture-1589-p.spec.ts",
        title: "late blip",
        results: [
          { status: "failed", retry: 0, error: { message: PRODUCT_ERROR } },
          { status: "failed", retry: 1, error: { message: INFRA_ERROR } },
          { status: "failed", retry: 2, error: { message: PRODUCT_ERROR } },
        ],
      },
    ],
    outageAttempts: {
      measured: true,
      reportRead: true,
      specMeasured: { "fixture-1589-p.spec.ts": true },
      attempts: [{ file: "fixture-1589-p.spec.ts", title: "late blip", retry: 1 }],
    },
  });
  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].via, "earlier-attempt");
  assert.equal(result.exempt[0].attempt, 1);
  assert.match(after["fixture-1589-p.spec.ts"], /tag: \["@stable"/);
});

test("a last-attempt exemption reports the RETRY it happened on, not a count", () => {
  // `Exempt.attempt` promises `result.retry`; deriving it from
  // `earlierAttempts.length` diverges the moment the report omits `retry` or
  // interleaves a skipped result.
  const { result } = runScript({
    specs: { "fixture-1589-q.spec.ts": ["sustained"] },
    failures: [
      {
        file: "fixture-1589-q.spec.ts",
        title: "sustained",
        results: [
          { status: "failed", retry: 0, error: { message: PRODUCT_ERROR } },
          { status: "skipped", retry: 1 },
          { status: "failed", retry: 2, error: { message: INFRA_ERROR } },
        ],
      },
    ],
  });
  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].via, "last-attempt");
  assert.equal(
    result.exempt[0].attempt,
    2,
    "the skipped result is not an attempt, so a count would say 1",
  );
});

test("whoever reads the corroboration file is in the lane that writes it", () => {
  // Two independent string literals that must agree. If either is renamed the widened
  // exemption goes dead and the umbrella prints "no corroboration file was provided" —
  // which reads as an ordinary unmeasured day, not as a misconfiguration.
  //
  // Scoped by mechanism rather than by file since #1943: the daily stopped calling the
  // auto-remove action when the VM took the verdict, so on that lane the reader is now
  // the history appender (#1763), which asks the same per-attempt question. The
  // coupling is asserted wherever a reader exists. The VM lane, which removes tags
  // since #1945, writes and reads the file inside `scripts/run-e2e.sh`, and is checked
  // below by the same rule.
  const wfDir = path.join(__dirname, "..", ".github", "workflows");
  const lanes = ["daily-stable.yml"];
  let readersFound = 0;

  for (const lane of lanes) {
    const wf = fs.readFileSync(path.join(wfDir, lane), "utf-8");
    const written = wf.match(/OUTAGE_ATTEMPTS_OUT:\s*(\S+)/)?.[1];
    // Every way this file is consumed: the action's input, and the appender's env.
    for (const [label, re] of [
      ["the auto-remove action", /outage_attempts:\s*(\S+)/],
      ["the history appender", /OUTAGE_ATTEMPTS:\s*(\S+)/],
    ] as const) {
      const read = wf.match(re)?.[1];
      if (!read) continue;
      readersFound += 1;
      assert.ok(written, `${lane}: ${label} reads a file this lane never writes`);
      assert.equal(written, read, `${lane}: the writer and ${label} name different files`);
      // And in that ORDER. A path agreement says nothing about which step runs first,
      // and reordering fails exactly the way a rename does — indistinguishable from an
      // ordinary unmeasured day (#1012).
      assert.ok(
        wf.indexOf("OUTAGE_ATTEMPTS_OUT:") < wf.search(re),
        `${lane}: ${label} reads the file before the step that writes it`,
      );
    }
  }
  // The VM lane: one writer, then every reader (the remover and the history appender),
  // all naming the same file, and none of them before the writer.
  const sh = fs.readFileSync(path.join(__dirname, "run-e2e.sh"), "utf-8");
  const writer = /OUTAGE_ATTEMPTS_OUT="([^"]+)"/.exec(sh);
  assert.ok(writer, "run-e2e.sh: nothing writes the corroboration file");
  const vmReaders = [...sh.matchAll(/(?<![A-Z_])OUTAGE_ATTEMPTS="([^"]+)"/g)];
  assert.ok(vmReaders.length > 0, "run-e2e.sh: nothing reads the corroboration file");
  for (const r of vmReaders) {
    readersFound += 1;
    assert.equal(r[1], writer[1], "run-e2e.sh: a reader names a different file than the writer");
    assert.ok(writer.index < (r.index ?? -1), "run-e2e.sh: a reader comes before the step that writes the file");
  }

  // The guard against this test quietly protecting nothing, which is what it would do
  // if both readers were renamed at once.
  assert.ok(readersFound > 0, "no lane reads the corroboration file any more");
});

test("a spec with no `file` of its own inherits the suite's, like the outage reporter does", () => {
  // The two walkers read the same merged report and their results are joined on
  // this string, so a spec one can name and the other cannot leaves the
  // corroboration matching nothing — silently, because an unmatched attempt
  // reads as "no outage overlapped it". `collectAttempts()` has always
  // inherited; this one did not.
  const dir = makeTempDir("autoremove-inherit-");
  try {
    const reportPath = path.join(dir, "results.json");
    fs.writeFileSync(
      reportPath,
      JSON.stringify({
        config: { rootDir: dir },
        suites: [
          {
            title: "outer",
            file: "inherited.spec.ts",
            suites: [
              {
                title: "inner",
                specs: [
                  {
                    title: "t",
                    line: 4,
                    tests: [
                      {
                        status: "unexpected",
                        results: [{ status: "failed", error: { message: PRODUCT_ERROR } }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const [failure] = collectHardFailures(reportPath);
    assert.equal(failure.specPath, "inherited.spec.ts");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a payload that does not claim BOTH measured and reportRead corroborates nothing", () => {
  // Today's producer cannot emit this — `measured: false` means no windows,
  // which means no collateral attempts — so no real run changes. It is pinned
  // because the documented guarantee ("a run whose shards produced no probes
  // degrades to exactly the last-attempt rule") was a property of the PRODUCER
  // and not of this reader: probed before the fix, a hand-built payload with
  // `measured: false` and an attempt list EXEMPTED. A guarantee that holds only
  // because the other side happens to behave is the shape #1084 was raised about.
  const attempts = [
    { file: "fixture-1589-r.spec.ts", title: "intermittent", retry: 0 },
  ];
  const specMeasured = { "fixture-1589-r.spec.ts": true };
  for (const partial of [
    { measured: false, reportRead: true },
    { measured: true, reportRead: false },
    { measured: false, reportRead: false },
  ]) {
    const { result } = runScript({
      specs: { "fixture-1589-r.spec.ts": ["intermittent"] },
      failures: [
        {
          file: "fixture-1589-r.spec.ts",
          title: "intermittent",
          results: intermittentWedgeResults(),
        },
      ],
      outageAttempts: { ...partial, specMeasured, attempts },
    });
    assert.equal(
      result.exempt.length,
      0,
      `exempted on ${JSON.stringify(partial)}`,
    );
    assert.equal(result.attributableFailures, 1);
  }

  // The control, without which this passes against a reader that ignores the
  // file entirely: with both halves claimed, the same attempts DO corroborate.
  const { result } = runScript({
    specs: { "fixture-1589-r.spec.ts": ["intermittent"] },
    failures: [
      {
        file: "fixture-1589-r.spec.ts",
        title: "intermittent",
        results: intermittentWedgeResults(),
      },
    ],
    outageAttempts: { measured: true, reportRead: true, specMeasured, attempts },
  });
  assert.equal(result.exempt.length, 1);
  assert.equal(result.exempt[0].via, "earlier-attempt");
});

// ─── Parameterized titles (#2604) ────────────────────────────────────────────
//
// A `test()` generated in a loop over provider targets has ONE `@stable` element
// shared by every variant. Removing it for one failing variant would drop the
// others from the daily, so the decision on #2604 was to keep the tag and say so.
// Before #2604 the same failure was skipped too, but as a generic "title
// mismatch", indistinguishable from a matcher bug.

/** The shape of `batch-run-component.spec.ts`: a literal test, then a loop. */
const LOOP_SPEC = [
  "import { test } from '../fixtures/fixtures';",
  "",
  'test("literal sibling", { tag: ["@stable", "@components"] }, async () => {});',
  "",
  "for (const { label } of targets) {",
  "  test(",
  "    `N rows in, N outputs (${label})`,",
  '    { tag: ["@stable", "@components"] },',
  "    async () => {},",
  "  );",
  "}",
  "",
].join("\n");

const VARIANTS = [
  "N rows in, N outputs (openai / gpt-4o-mini)",
  "N rows in, N outputs (anthropic / claude-haiku-4-5)",
  "N rows in, N outputs (google / gemini-2.5-flash)",
];

/** Runs the script over LOOP_SPEC with the given report specs; returns result + source after. */
function runLoopSpec(specs: Array<{ title: string; line: number; status: string; results?: unknown[] }>): {
  result: Result;
  after: string;
} {
  const dir = makeTempDir("autoremove-2604-");
  try {
    fs.writeFileSync(path.join(dir, "fixture-2604.spec.ts"), LOOP_SPEC);
    const report = {
      config: { rootDir: dir },
      suites: [
        {
          file: "fixture-2604.spec.ts",
          specs: specs.map((s) => ({
            title: s.title,
            file: "fixture-2604.spec.ts",
            line: s.line,
            tests: [{ status: s.status, ...(s.results ? { results: s.results } : {}) }],
          })),
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));
    const stdout = execFileSync(process.execPath, ["--require", "ts-node/register", SCRIPT], {
      encoding: "utf-8",
      env: { ...process.env, PLAYWRIGHT_JSON: path.join(dir, "results.json"), MAX_AUTO_REMOVE: "5" },
    });
    return {
      result: JSON.parse(stdout) as Result,
      after: fs.readFileSync(path.join(dir, "fixture-2604.spec.ts"), "utf-8"),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("one failing variant of a loop keeps the shared @stable, and the skip names the parameterized case", () => {
  const { result, after } = runLoopSpec([
    { title: "literal sibling", line: 3, status: "expected" },
    { title: VARIANTS[0], line: 6, status: "expected" },
    { title: VARIANTS[1], line: 6, status: "expected" },
    { title: VARIANTS[2], line: 6, status: "unexpected" },
  ]);

  assert.equal(result.status, "none");
  assert.equal(after, LOOP_SPEC, "the spec is not rewritten");
  assert.equal(result.skipped.length, 1);
  const [skip] = result.skipped;
  assert.equal(skip.title, VARIANTS[2]);
  assert.equal(skip.reason, "parameterized title: @stable is shared by every variant of this test()");
  assert.deepEqual(skip.parameterized, {
    template: "N rows in, N outputs (${label})",
    testLine: 6,
    unexpectedPass: false,
  });
});

test("the fix day of a declared variant (an unexpected pass) keeps the shared @stable too", () => {
  // The case that ruled out "match by line, then remove": the google variant is
  // declared with test.fail() (LE-3562). The day upstream fixes it, its body passes,
  // Playwright reports `unexpected`, and the tag must not go for all three.
  const { result, after } = runLoopSpec([
    { title: VARIANTS[0], line: 6, status: "expected" },
    { title: VARIANTS[1], line: 6, status: "expected" },
    {
      title: VARIANTS[2],
      line: 6,
      status: "unexpected",
      results: [{ status: "passed", retry: 0 }],
    },
  ]);

  assert.equal(result.unexpectedPasses, 1);
  assert.equal(result.status, "none");
  assert.equal(after, LOOP_SPEC);
  assert.equal(result.skipped[0].parameterized?.testLine, 6);
  assert.equal(result.skipped[0].parameterized?.unexpectedPass, true, "the umbrella words a fix day apart");
});

test("a literal-titled sibling in the same file is still removed in the same run", () => {
  const { result, after } = runLoopSpec([
    { title: "literal sibling", line: 3, status: "unexpected" },
    { title: VARIANTS[0], line: 6, status: "expected" },
    { title: VARIANTS[2], line: 6, status: "unexpected" },
  ]);

  assert.equal(result.status, "removed");
  assert.deepEqual(result.removed.map((r) => r.title), ["literal sibling"]);
  assert.match(after, /test\("literal sibling", \{ tag: \["@components"\] \}/);
  // The loop's tag survives.
  assert.match(after, /\{ tag: \["@stable", "@components"\] \},\n {4}async/);
  assert.equal(result.skipped[0].parameterized?.testLine, 6);
});

test("a title no template can produce keeps the generic reason", () => {
  const { result } = runLoopSpec([{ title: "something else entirely", line: 40, status: "unexpected" }]);

  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, "no per-test @stable (describe-level tag or title mismatch)");
  assert.equal(result.skipped[0].parameterized, undefined);
});

test("templateTitlePattern keeps the literal parts exact, regex metacharacters included", () => {
  const source = ts.createSourceFile(
    "x.ts",
    "test(`run (${p} / ${m}) [x] $1.5?`, {}, () => {});",
    ts.ScriptTarget.Latest,
    true,
  );
  let node: ts.TemplateExpression | undefined;
  const find = (n: ts.Node): void => {
    if (ts.isTemplateExpression(n)) node = n;
    ts.forEachChild(n, find);
  };
  find(source);
  const pattern = templateTitlePattern(node!);

  assert.ok(pattern.test("run (openai / gpt-4o) [x] $1.5?"));
  assert.ok(pattern.test("run ( / ) [x] $1.5?"), "a substitution may expand to nothing");
  assert.ok(!pattern.test("run (openai / gpt-4o) [x] $1x5?"), "a literal `.` is not a wildcard");
  assert.ok(!pattern.test("prefix run (a / b) [x] $1.5?"), "anchored at the start");
  assert.ok(!pattern.test("run (a / b) [x] $1.5? suffix"), "anchored at the end");
});

test("the daily's single-provider report keeps the tag too — it covers the other days' providers", () => {
  // The daily rotates one provider per day, so its report holds ONE variant of the
  // loop (run 20261202T080018Z). The tag still covers every provider on its day.
  const { result, after } = runLoopSpec([{ title: VARIANTS[2], line: 6, status: "unexpected" }]);

  assert.equal(result.status, "none");
  assert.equal(after, LOOP_SPEC);
  assert.equal(result.skipped[0].reason, "parameterized title: @stable is shared by every variant of this test()");
});

test("a describe-tagged literal test whose title fits a template is NOT reported as its variant", () => {
  // Every variant of a template test() reports that call's line, so a failure at
  // another line is a different test — here one whose @stable comes from its
  // describe block, which keeps the generic reason.
  const dir = makeTempDir("autoremove-2604-line-");
  try {
    const source = [
      'test.describe("suite", { tag: ["@stable"] }, () => {',
      '  test("upload a broken file through the Files page", async () => {});',
      "});",
      "for (const ext of exts) {",
      '  test(`upload a ${ext} file through the Files page`, { tag: ["@stable"] }, async () => {});',
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "fixture-2604-line.spec.ts"), source);
    const report = {
      config: { rootDir: dir },
      suites: [
        {
          file: "fixture-2604-line.spec.ts",
          specs: [
            {
              title: "upload a broken file through the Files page",
              file: "fixture-2604-line.spec.ts",
              line: 2,
              tests: [{ status: "unexpected" }],
            },
          ],
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));
    const stdout = execFileSync(process.execPath, ["--require", "ts-node/register", SCRIPT], {
      encoding: "utf-8",
      env: { ...process.env, PLAYWRIGHT_JSON: path.join(dir, "results.json"), MAX_AUTO_REMOVE: "5" },
    });
    const result = JSON.parse(stdout) as Result;

    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].reason, "no per-test @stable (describe-level tag or title mismatch)");
    assert.equal(result.skipped[0].parameterized, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("two templates in one file: the failure is attributed to the one at its line", () => {
  const dir = makeTempDir("autoremove-2604-two-");
  try {
    const source = [
      "for (const p of ps) {",
      '  test(`run ${p}`, { tag: ["@stable"] }, async () => {});',
      "}",
      "for (const q of qs) {",
      '  test(`run ${q} again`, { tag: ["@stable"] }, async () => {});',
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "fixture-2604-two.spec.ts"), source);
    // "run x again" fits BOTH templates (`run ${p}` takes "x again").
    const report = {
      config: { rootDir: dir },
      suites: [
        {
          file: "fixture-2604-two.spec.ts",
          specs: [{ title: "run x again", file: "fixture-2604-two.spec.ts", line: 5, tests: [{ status: "unexpected" }] }],
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));
    const stdout = execFileSync(process.execPath, ["--require", "ts-node/register", SCRIPT], {
      encoding: "utf-8",
      env: { ...process.env, PLAYWRIGHT_JSON: path.join(dir, "results.json"), MAX_AUTO_REMOVE: "5" },
    });
    const result = JSON.parse(stdout) as Result;

    assert.equal(result.status, "none");
    assert.deepEqual(result.skipped[0].parameterized, {
      template: "run ${q} again",
      testLine: 5,
      unexpectedPass: false,
    });
    assert.equal(fs.readFileSync(path.join(dir, "fixture-2604-two.spec.ts"), "utf-8"), source);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
