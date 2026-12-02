// Unit tests for scripts/check-token-rotation.mjs (#2610). Run with: npm run test:scripts
//
// What these pin is the one thing a quiet Friday would not show: the check is silent only
// for a token that was RENEWED, never for one that merely still works.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rotationVerdict, main, MIN_REMAINING_MS } from "./check-token-rotation.mjs";

const NOW = Date.parse("2026-12-11T20:00:00Z"); // a Friday, the check's hour
const H = 3_600_000;
const D = 24 * H;

test("check: a token renewed today (about 7 days left) is silent", () => {
  const v = rotationVerdict({ mode: "check", status: 200, expiresAt: NOW + 7 * D - 3 * H, now: NOW });
  assert.equal(v.status, "green");
  assert.equal(v.notify, false);
  assert.match(v.reason, /^renewed: the token expires on 2026-12-18 17:00 UTC/);
});

test("check: a token that still works but was not renewed is red and alerts", () => {
  // The old token, created last Friday at 17:00 and not rotated: it dies in an hour today.
  const v = rotationVerdict({ mode: "check", status: 200, expiresAt: NOW + H, now: NOW });
  assert.equal(v.status, "red");
  assert.equal(v.notify, true);
  assert.match(v.reason, /not renewed: it expires on 2026-12-11 21:00 UTC \(in 1 h\)/);
  assert.match(v.reason, /step 1b/);
});

test("the threshold is 6 days 16 hours, inclusive: the token must outlive next Friday's 12:00 reminder", () => {
  assert.equal(MIN_REMAINING_MS, 6 * D + 16 * H);
  const nextReminder = Date.parse("2026-12-18T12:00:00Z");
  assert.equal(rotationVerdict({ mode: "check", status: 200, expiresAt: nextReminder, now: NOW }).status, "green");
  assert.equal(rotationVerdict({ mode: "check", status: 200, expiresAt: nextReminder - 1, now: NOW }).status, "red");
});

test("check: a token rotated Thursday night is red, since it would die before next Friday's daily", () => {
  const rotatedThursday = Date.parse("2026-12-10T21:00:00Z");
  const v = rotationVerdict({ mode: "check", status: 200, expiresAt: rotatedThursday + 7 * D, now: NOW });
  assert.equal(v.status, "red");
});

test("check: a refused token is red and alerts", () => {
  for (const status of [401, 403]) {
    const v = rotationVerdict({ mode: "check", status, expiresAt: null, now: NOW });
    assert.deepEqual([v.status, v.notify], ["red", true], String(status));
    assert.match(v.reason, new RegExp(`refuses the token \\(HTTP ${status}\\)`));
  }
});

test("no answer, or an unexpected status, is failed, not green and not red", () => {
  const none = rotationVerdict({ mode: "check", status: null, expiresAt: null, now: NOW });
  assert.deepEqual([none.status, none.notify], ["failed", false]);
  const five = rotationVerdict({ mode: "remind", status: 502, expiresAt: null, now: NOW });
  assert.deepEqual([five.status, five.notify], ["failed", false]);
  assert.match(five.reason, /HTTP 502/);
});

test("remind: a token expiring today is announced, as green", () => {
  const morning = Date.parse("2026-12-11T12:00:00Z");
  const v = rotationVerdict({ mode: "remind", status: 200, expiresAt: Date.parse("2026-12-11T17:00:00Z"), now: morning });
  assert.equal(v.status, "green");
  assert.equal(v.notify, true);
  assert.match(v.reason, /expires on 2026-12-11 17:00 UTC \(in 5 h\)\. Rotate it today/);
});

test("remind: an already renewed token is not announced", () => {
  const v = rotationVerdict({ mode: "remind", status: 200, expiresAt: NOW + 7 * D, now: NOW });
  assert.deepEqual([v.status, v.notify], ["green", false]);
});

test("remind: a refused token is red and alerts", () => {
  const v = rotationVerdict({ mode: "remind", status: 401, expiresAt: null, now: NOW });
  assert.deepEqual([v.status, v.notify], ["red", true]);
});

test("a 2xx with no readable expiry is failed, never a silent green, in both modes", () => {
  for (const mode of ["remind", "check"]) {
    const none = rotationVerdict({ mode, status: 200, expiresAt: null, now: NOW });
    assert.deepEqual([none.status, none.notify], ["failed", false], mode);
    assert.match(none.reason, /no expiry header/);
    const odd = rotationVerdict({ mode, status: 200, expiresAt: null, rawExpiry: "2026-12-18 17:00:00 -0300", now: NOW });
    assert.equal(odd.status, "failed", mode);
    assert.match(odd.reason, /could not be read \('2026-12-18 17:00:00 -0300'\)/);
  }
});

test("an unknown mode is refused", () => {
  assert.throws(() => rotationVerdict({ mode: "renew", status: 200, expiresAt: null, now: NOW }), /unknown mode/);
});

/** main with a fake destination; returns [code, parsed output, the request seen]. */
async function run(argv, env, answer) {
  const lines = [];
  const orig = console.log;
  console.log = (l) => lines.push(l);
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, auth: init.headers.Authorization };
    if (answer === "throw") throw new Error("ECONNREFUSED");
    return { status: answer.status, headers: new Map(Object.entries(answer.headers || {})) };
  };
  try {
    const code = await main(argv, env, fetchImpl, NOW);
    const out = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    return [code, out, seen];
  } finally {
    console.log = orig;
  }
}

const ENV = { ISSUE_HOST: "ghe.example.invalid", ISSUE_REPO: "org/repo", TOKEN_ROTATION_TOKEN: "pat-weekly" };

test("main reads the destination's expiry header and exits with the routine's code", async () => {
  const [code, out, seen] = await run(["check"], ENV, { status: 200, headers: { "github-authentication-token-expiration": "2026-12-11 21:00:00 UTC" } });
  assert.equal(code, 1);
  assert.equal(out.STATUS, "red");
  assert.equal(out.NOTIFY, "1");
  assert.equal(seen.url, "https://ghe.example.invalid/api/v3/repos/org/repo");
  assert.equal(seen.auth, "Bearer pat-weekly");

  const [ok, renewed] = await run(["check"], ENV, { status: 200, headers: { "github-authentication-token-expiration": "2026-12-18 17:00:00 UTC" } });
  assert.equal(ok, 0);
  assert.deepEqual([renewed.STATUS, renewed.NOTIFY], ["green", "0"]);
});

test("main: no answer is failed (3), and missing inputs are failed without a request", async () => {
  const [code, out] = await run(["remind"], ENV, "throw");
  assert.equal(code, 3);
  assert.equal(out.STATUS, "failed");
  const [code1, out1] = await run(["check"], ENV, { status: 200, headers: { "github-authentication-token-expiration": "2026-12-18 17:00:00 -0300" } });
  assert.equal(code1, 3, "an unparseable expiry is failed, never green");
  assert.match(out1.REASON, /-0300/);
  const [code2, out2, seen2] = await run(["check"], { ...ENV, TOKEN_ROTATION_TOKEN: "" }, { status: 200 });
  assert.equal(code2, 3);
  assert.match(out2.REASON, /missing/);
  assert.equal(seen2, null);
});

test("main refuses an unknown mode with 2", async () => {
  const [code] = await run(["renew"], ENV, { status: 200 });
  assert.equal(code, 2);
});
