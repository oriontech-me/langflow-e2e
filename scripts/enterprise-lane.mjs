#!/usr/bin/env node
// The decisions of the @enterprise lane's executor (#2648), made here so
// scripts/run-enterprise-lane.sh only orchestrates: the lane logic lives in a script
// whose tests assert on its output, not inline in shell (#1226).
//
//   node scripts/enterprise-lane.mjs filter [--stable]
//       the --grep the lane lists and runs with: @enterprise, or @stable AND @enterprise.
//
//   node scripts/enterprise-lane.mjs select <listing.json> [--stable] [--only=a,b]
//       the lane's plan, as JSON on stdout: which spec files run under which variant,
//       and whether the variant map agrees with the listing (a listed file mapped to
//       no variant, or — without --stable — a mapped file the listing does not hold,
//       leaves it unverified). Always exits 0 with a plan.
//
//   node scripts/enterprise-lane.mjs runs <plan.json>
//       one tab-separated line per run: name, start env, test env (K=V, space-separated;
//       "-" when empty), the spec files.
//
//   node scripts/enterprise-lane.mjs summarize <plan.json> <dir>
//       the verdict over <dir>/<variant>.json (each variant's run report) and
//       <dir>/<variant>.started ("1" or "0"), as JSON on stdout. Exits 0 with a verdict.
//
//   node scripts/enterprise-lane.mjs render <summary.json> [<run-metadata.json>]
//       the verdict as text.
//
//   node scripts/enterprise-lane.mjs scrub
//       the variables removed from the caller's environment before every build, start
//       and run (space-separated): what a variant does not set on purpose must not leak
//       into it from a manual session.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGrepFilter } from "./build-grep-filter.mjs";
import { ENTERPRISE_TAG, SCRUBBED_ENV, renderSummary, runLines, selectRuns, summarize } from "./lib/enterprise-lane.mjs";

/** The lane's --grep. */
export function laneFilter({ stable = false } = {}) {
  return stable ? buildGrepFilter({ require: [ENTERPRISE_TAG], tag: "@stable" }) : buildGrepFilter({ tag: ENTERPRISE_TAG });
}

const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** The per-variant reports and start records a run directory holds for a plan. */
export function readRunDir(plan, dir) {
  const reports = {};
  const starts = {};
  for (const run of plan?.runs || []) {
    reports[run.name] = readJson(path.join(dir, `${run.name}.json`));
    const startFile = path.join(dir, `${run.name}.started`);
    starts[run.name] = existsSync(startFile) ? readFileSync(startFile, "utf8").trim() === "1" : false;
  }
  return { reports, starts };
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
};

if (process.argv[1] && isMain()) {
  const [mode, ...rest] = process.argv.slice(2);
  const flags = rest.filter((a) => a.startsWith("--"));
  const args = rest.filter((a) => !a.startsWith("--"));
  const stable = flags.includes("--stable");
  try {
    if (mode === "filter") {
      process.stdout.write(`${laneFilter({ stable })}\n`);
    } else if (mode === "select") {
      const only = (flags.find((a) => a.startsWith("--only=")) || "--only=").slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean);
      process.stdout.write(`${JSON.stringify(selectRuns(readJson(args[0]), { stable, only }), null, 2)}\n`);
    } else if (mode === "runs") {
      const lines = runLines(readJson(args[0]));
      if (lines.length) process.stdout.write(`${lines.join("\n")}\n`);
    } else if (mode === "summarize") {
      const plan = readJson(args[0]);
      const { reports, starts } = readRunDir(plan, args[1]);
      process.stdout.write(`${JSON.stringify(summarize(plan ?? { verified: false, reason: `no plan at ${args[0]}`, runs: [] }, reports, starts), null, 2)}\n`);
    } else if (mode === "render") {
      const summary = readJson(args[0]);
      if (!summary) throw new Error(`no summary at ${args[0]}`);
      process.stdout.write(renderSummary(summary, (args[1] && readJson(args[1])) || {}));
    } else if (mode === "scrub") {
      process.stdout.write(`${SCRUBBED_ENV.join(" ")}\n`);
    } else {
      throw new Error(`unknown mode '${mode ?? ""}' (filter, select, runs, summarize, render or scrub)`);
    }
  } catch (err) {
    process.stderr.write(`[enterprise-lane] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}
