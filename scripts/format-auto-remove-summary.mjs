#!/usr/bin/env node
// Turn the JSON output of remove-stable-from-failures.ts into a Markdown block
// for the triage issue body. Usage: node format-auto-remove-summary.mjs <json-file>
//
// Since #1031 the block has TWO halves, and the order is deliberate: what was
// NOT attributable comes first. A wedged backend produces a list of unrelated
// specs that reads as per-test rot, and triage that starts from that list pays a
// full cycle to rediscover the cause (run 30374528125: 14 of 19 hard failures
// described one wedged backend).
import { readFileSync } from "node:fs";
// The two past-tense sentences below are shared with the consumer that has to take
// them back when the commit step fails (#1822) — one copy, or the consumer fails
// by silently matching nothing. See scripts/lib/auto-remove-claim.mjs.
import {
  COMMITTED_FOOTER,
  SOLE_TAG_NOTE,
  removedHeadline,
} from "./lib/auto-remove-claim.mjs";

const r = JSON.parse(readFileSync(process.argv[2], "utf8"));
const lines = [];

/**
 * Make text safe inside a single-backtick code span. An error message is
 * arbitrary product text — one backtick in it closes the span and the rest of
 * the line renders as prose, mid-issue-body.
 */
const code = (text) => String(text).replaceAll("`", "'");

const exempt = Array.isArray(r.exempt) ? r.exempt : [];
// `attributableFailures` is absent on output produced before #1031; fall back to
// the total so an older artifact still renders something truthful.
const attributable = Number.isFinite(r.attributableFailures)
  ? r.attributableFailures
  : r.hardFailures;
// What the guard compared against the threshold (#2116): every hard failure except
// the unexpected passes. Absent on output produced before #2116, when the guard
// counted every hard failure — so the fallback is the truthful number for it.
const guardCount = Number.isFinite(r.guardCount) ? r.guardCount : r.hardFailures;
const unexpectedPasses = Number.isFinite(r.unexpectedPasses) ? r.unexpectedPasses : 0;

if (exempt.length) {
  // The liveness verdict (#1030) only strengthens or weakens the wording — the
  // exemption itself stands on the error signature, so it survives a run where
  // the recorder measured nothing.
  const corroboration =
    r.backendWedged === "true"
      ? " The in-run liveness recorder **measured a mid-run outage** on this run (#1030), which corroborates it."
      : r.backendWedged === "false"
        ? " The in-run liveness recorder measured **no** outage (#1030) — the exemption stands on the error alone, since a transport error is still not a product assertion."
        : " Backend liveness was **not measured** on this run (#1030), so the exemption stands on the error alone.";

  lines.push(
    `🔌 **${exempt.length} hard failure(s) are NOT attributable to their spec** — wedge collateral. ` +
      `Their last error is transport-level (the harness could not reach or talk to the backend), ` +
      `so \`@stable\` was **left in place** regardless of the mass-failure guard (#1031).${corroboration}`,
  );
  lines.push("");
  for (const e of exempt) {
    // #1589: say WHICH attempt carried the signature. An `earlier-attempt`
    // exemption is a different claim from a `last-attempt` one — it only holds
    // because the in-run recorder measured an outage overlapping that very
    // attempt on its own shard — and reading the two as the same would hide
    // that the widened branch fired at all.
    const via =
      e.via === "earlier-attempt"
        ? ` _(attempt ${e.attempt}, corroborated by a measured outage overlapping it — #1589)_`
        : "";
    lines.push(`- \`${e.file}\` — ${e.title} _(${e.signature}: ${e.why})_${via}`);
    lines.push(`  \`${code(String(e.error).split("\n")[0])}\``);
  }
  lines.push("");
  lines.push(
    "**Do not open a per-spec issue for these.** Triage the backend outage instead — start from the " +
      "backend liveness section above and the Langflow service container log (`WORKER TIMEOUT` ⇒ #1048).",
  );
  lines.push("");
}

// #1589's cheap branch, kept as the fallback rather than as the answer: a hard
// failure whose EARLIER attempt classified transport-level but which nothing
// corroborated is still counted as attributable — and named here, because the
// alternative is what run 32827671203 produced, an empty collateral block on a
// day the recorder measured 17.4 % of probes down on the only red shard.
const disagreements = Array.isArray(r.disagreements) ? r.disagreements : [];
if (disagreements.length) {
  lines.push(
    `🕵️ **${disagreements.length} hard failure(s) carried a transport-level signature on an EARLIER attempt** ` +
      "and were still counted as attributable, because the last attempt's error was not transport-level " +
      "and nothing corroborated the earlier one (#1589). Look at these before clustering them as per-test rot: " +
      "an intermittent wedge cycles through the retry budget instead of burning it, so the informative attempt " +
      "is not always the last.",
  );
  lines.push("");
  for (const d of disagreements) {
    lines.push(
      `- \`${d.file}\` — ${d.title} _(attempt ${d.attempt}: ${d.signature} — ${d.why})_`,
    );
    lines.push(`  declined: ${d.declined}`);
    lines.push(`  \`${code(String(d.error).split("\n")[0])}\``);
  }
  lines.push("");
}

// The guard's "every hard failure" stopped being literal at #2116; say what it skips.
const exceptPasses = unexpectedPasses > 0 ? " except unexpected passes (below)" : "";

if (r.status === "guard_tripped") {
  lines.push(
    `⚠️ **Mass-failure guard tripped** — ${guardCount} hard failures exceed the ` +
      `threshold of ${r.threshold}, so \`@stable\` was **left untouched**. A run where ` +
      `this many stable tests fail at once is almost always infra (Langflow didn't boot, ` +
      `network/model outage), not per-test rot. Triage manually.`,
  );
  if (exempt.length) {
    lines.push("");
    lines.push(
      attributable === 0
        ? `The guard counts **every** hard failure${exceptPasses}, collateral included, so the collateral ` +
            `exemption never adds to what it removes — but here **all ${r.hardFailures} were collateral** (above). There is no per-spec ` +
            `evidence to triage on this run.`
        : `The guard counts **every** hard failure${exceptPasses}, collateral included (${exempt.length} of ${r.hardFailures} ` +
            `here), so the collateral exemption never adds to what it removes — the ${attributable} attributable ` +
            `failure(s) above are for manual triage.`,
    );
  }
} else if (r.status === "removed") {
  lines.push(removedHeadline(r.removed.length));
  lines.push("");
  for (const t of r.removed) {
    const note = t.soleTag ? SOLE_TAG_NOTE : "";
    lines.push(`- \`${t.file}\` — ${t.title}${note}`);
  }
  lines.push("");
  lines.push(COMMITTED_FOOTER);
} else if (exempt.length && attributable === 0) {
  // Every hard failure was collateral. Saying "nothing was auto-removed" alone
  // would read as a clean triage over a run that was anything but.
  lines.push(
    `No \`@stable\` tag was touched: **all ${r.hardFailures} hard failure(s) were non-attributable** (above). ` +
      "There is no per-spec evidence to triage on this run.",
  );
} else {
  lines.push("No per-test `@stable` hard failures were auto-removed.");
}

// Whenever the two numbers differ, say so in every branch (#2116): on a guard day
// the reader needs to know the count was not inflated by declared bugs being fixed,
// and on a removal day why a run with more hard failures than the threshold still
// removed tags.
if (unexpectedPasses > 0) {
  lines.push("");
  lines.push(
    `🎯 **Guard count ${guardCount} of ${r.hardFailures} hard failures** — ` +
      `${unexpectedPasses} unexpected pass(es) (a \`test.fail()\` body that passed, #2009) ` +
      `are not counted by the mass-failure guard: a declared upstream bug being fixed is the ` +
      `opposite of an infra day (#2116). They are still hard failures for their own \`@stable\` tag (#2027).`,
  );
}

// A failing variant of a loop-generated test() keeps its tag ON PURPOSE (#2604):
// the one `@stable` element is shared by every variant. Rendered apart from the
// other skips so a triager cannot read it as removed, nor as a matcher accident.
const skipped = Array.isArray(r.skipped) ? r.skipped : [];
// A declared variant whose `test.fail()` body passed is a possible fix day, not a
// failure (#2009), so it gets its own wording rather than "failing variant".
const parameterized = skipped.filter((s) => s.parameterized && !s.parameterized.unexpectedPass);
const parameterizedPasses = skipped.filter((s) => s.parameterized?.unexpectedPass);
const otherSkips = skipped.filter((s) => !s.parameterized);

if (parameterized.length) {
  lines.push("");
  lines.push(
    `🔁 **${parameterized.length} failing variant(s) of a parameterized test — \`@stable\` is still on \`main\`.** ` +
      "Each comes from a `test()` generated in a loop, whose one `@stable` tag is shared by every variant: " +
      "removing it would take every other variant out of the daily too (for a loop over providers, " +
      "including the providers the rotation runs on other days), so it was **not removed** (#2604). " +
      "Each failing variant needs a dedicated issue, which owns the variant until it passes again or is declared with `test.fail()`.",
  );
  lines.push("");
  for (const s of parameterized) {
    const p = s.parameterized;
    lines.push(
      `- \`${s.file}:${p.testLine}\` — **${s.title}** ` +
        `_(one tag for every variant of \`${code(p.template)}\`)_`,
    );
  }
}

if (parameterizedPasses.length) {
  lines.push("");
  lines.push(
    `🧪 **${parameterizedPasses.length} declared variant(s) of a parameterized test passed — \`@stable\` is still on \`main\`.** ` +
      "Each is a `test.fail()` body that passed (#2009): a **possible fix day** of the declared bug, not a failure. " +
      "Its `@stable` tag is shared by every variant of one `test()` call, so it was **not removed** (#2604). " +
      "The issue the `test.fail()` cites owns confirming the fix and removing the declaration.",
  );
  lines.push("");
  for (const s of parameterizedPasses) {
    lines.push(
      `- \`${s.file}:${s.parameterized.testLine}\` — **${s.title}** ` +
        `_(one tag for every variant of \`${code(s.parameterized.template)}\`)_`,
    );
  }
}

if (otherSkips.length) {
  lines.push("");
  lines.push(`⏭️ **Skipped ${otherSkips.length}** (needs manual review):`);
  for (const s of otherSkips) lines.push(`- \`${s.file}\` — ${s.title} _(${s.reason})_`);
}

process.stdout.write(lines.join("\n"));
