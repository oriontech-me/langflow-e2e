// The weekly rotation of the destination's personal token (#2610): what the reminder and
// the late-afternoon check say, decided from one question asked of the destination.
//
// While there is no GitHub App, the QA VM holds a personal access token that the
// destination lets live at most 7 days, rotated by hand every Friday at 17:00 UTC
// (ops/runbooks/destination-unreachable.md, step 1b, #2422). The destination has no API
// that creates one, so the rotation stays a person's job. What this automates is making
// sure it happened:
//
//   remind   Friday morning: says the token expires today, and when. Silent when it was
//            already renewed.
//   check    Friday after the rotation slot: silent when the token was renewed, an alert
//            when it was not.
//
// "Renewed" means the token outlives the next Friday's reminder: at least MIN_REMAINING
// (6 days 16 hours, which is 7 days less the 8 hours from the 12:00 reminder to the 20:00
// check) left, read from the `github-authentication-token-expiration` header. A flat 6 days
// would pass a token rotated on Thursday night, which then dies before the next Friday's
// daily. "It still works" is not the test either: a token that nobody rotated keeps
// answering until the hour it dies, and a check that asked only that would stay silent on
// exactly the day it exists for.
//
// A 2xx with no readable expiry is FAILED, not green: these routines run only for the
// weekly token, which always has one, so a missing or unparseable header means this
// check cannot see it, and the watchdog must say so.
//
// Usage (ops/vm/run-token-rotation.sh, which hands over only these names):
//   TOKEN_ROTATION_TOKEN=… ISSUE_HOST=… ISSUE_REPO=… [DESTINATION_PROXY=…] \
//     node scripts/check-token-rotation.mjs remind|check
//
// Prints STATUS=, NOTIFY= and REASON= lines for the routine, and exits with the routine's
// code for the status: 0 green, 1 red, 3 failed (ops/vm/lib/routine.sh).
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseExpiry } from "./check-issue-credential.mjs";
import { destinationFetch } from "./lib/destination-fetch.mjs";

export const MIN_REMAINING_MS = (7 * 24 - 8) * 3_600_000;
const RUNBOOK = "ops/runbooks/destination-unreachable.md, step 1b";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "2026-12-11 17:00 UTC" */
function stamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** "in 5 h", "in 2 days" */
function left(ms) {
  if (ms < DAY) return `in ${Math.max(0, Math.floor(ms / HOUR))} h`;
  return `in ${Math.floor(ms / DAY)} day(s)`;
}

/**
 * The verdict, pure. `status` is the HTTP status of the repository read, or null when no
 * answer came; `expiresAt` the parsed expiry header in epoch ms, or null; `rawExpiry` the
 * header as sent, for the reason when it could not be parsed.
 * Returns { status: "green" | "red" | "failed", notify: boolean, reason: string }.
 */
export function rotationVerdict({ mode, status, expiresAt, rawExpiry = null, now, minRemaining = MIN_REMAINING_MS }) {
  if (mode !== "remind" && mode !== "check") throw new Error(`unknown mode '${mode}'`);
  if (status == null) {
    // Not red: nothing is known about the token. The routine's watchdog says a failed
    // day, so the silence of a check that could not ask is not mistaken for a renewal.
    return { status: "failed", notify: false, reason: "no answer from the destination: the token could not be checked (network or proxy)" };
  }
  if (status === 401 || status === 403) {
    return {
      status: "red",
      notify: true,
      reason: `the destination refuses the token (HTTP ${status}): it has expired or was revoked, and the daily stops at its credential preflight until it is replaced. Rotate it now (${RUNBOOK}).`,
    };
  }
  if (status < 200 || status >= 300) {
    return { status: "failed", notify: false, reason: `the destination answered HTTP ${status}: the token could not be checked` };
  }
  if (expiresAt == null) {
    const why = rawExpiry
      ? `its expiry header could not be read ('${rawExpiry}')`
      : "the destination sent no expiry header for it";
    return { status: "failed", notify: false, reason: `the token works, but ${why}: whether it was renewed cannot be told` };
  }
  const remaining = expiresAt - now;
  if (remaining >= minRemaining) {
    return { status: "green", notify: false, reason: `renewed: the token expires on ${stamp(expiresAt)} (${left(remaining)})` };
  }
  if (mode === "remind") {
    return {
      status: "green",
      notify: true,
      reason: `the destination's token expires on ${stamp(expiresAt)} (${left(remaining)}). Rotate it today, before then (${RUNBOOK}); a check at 20:00 UTC confirms it.`,
    };
  }
  return {
    status: "red",
    notify: true,
    reason: `the token was not renewed: it expires on ${stamp(expiresAt)} (${left(remaining)}). Rotate it (${RUNBOOK}).`,
  };
}

const CODE = { green: 0, red: 1, failed: 3 };

export async function main(argv = process.argv.slice(2), env = process.env, fetchImpl = null, now = Date.now()) {
  const mode = argv[0];
  if (mode !== "remind" && mode !== "check") {
    console.error("usage: check-token-rotation.mjs remind|check");
    return 2;
  }
  const host = env.ISSUE_HOST || "";
  const repo = env.ISSUE_REPO || "";
  const token = env.TOKEN_ROTATION_TOKEN || "";
  let result;
  if (!host || !repo || !token) {
    result = { status: "failed", notify: false, reason: "ISSUE_HOST, ISSUE_REPO or the token is missing: nothing to ask" };
  } else {
    const base = env.TOKEN_ROTATION_API_URL || `https://${host}/api/v3`;
    let res = null;
    try {
      // Through the lane's proxy when it names one (#2422), as every caller of the destination.
      const doFetch = fetchImpl || destinationFetch({ proxy: env.DESTINATION_PROXY, host });
      res = await doFetch(`${base}/repos/${repo}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(Number(env.TOKEN_ROTATION_TIMEOUT_MS || 20_000)),
      });
    } catch {
      res = null;
    }
    let expiresAt = null;
    let rawExpiry = null;
    try {
      rawExpiry = res?.headers?.get("github-authentication-token-expiration") ?? null;
      expiresAt = parseExpiry(rawExpiry);
    } catch {
      expiresAt = null;
    }
    result = rotationVerdict({ mode, status: res ? res.status : null, expiresAt, rawExpiry, now });
  }
  console.log(`STATUS=${result.status}`);
  console.log(`NOTIFY=${result.notify ? 1 : 0}`);
  console.log(`REASON=${result.reason.replace(/[\r\n]+/g, " ")}`);
  return CODE[result.status];
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = await main();
