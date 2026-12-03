// Unit tests for scripts/issues-ingest.mjs, the issues-ingest routine's work (#2614).
// Run with: npm run test:scripts
//
// Both sides are fakes: the destination answers GitHub's issues API, the platform answers
// like /fn/e2e-issues-ingest. What these pin: what is sent meets the endpoint's contract
// (no pull request, no NUL or lone surrogate, at most 100 issues and the byte budget per
// request), the verdict follows who failed (red only for a request the platform refuses
// as invalid), and the cursor is given only when everything was accepted.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BYTE_BUDGET,
  CURSOR_OVERLAP_MS,
  buildRequests,
  clean,
  fitIssue,
  main,
  nextLink,
  slimIssue,
} from "./issues-ingest.mjs";

const ENV = {
  ISSUES_INGEST_HOST: "ghe.example.invalid",
  ISSUES_INGEST_REPO: "org/repo",
  ISSUES_INGEST_TOKEN: "dest-token",
  ISSUES_INGEST_ENDPOINT: "https://platform.example.invalid/fn/e2e-issues-ingest",
  ISSUES_INGEST_AUTH: "platform-token",
};
const NOW = Date.parse("2026-12-03T14:00:00Z");

const raw = (number, extra = {}) => ({
  number,
  title: `issue ${number}`,
  state: "open",
  html_url: `https://ghe.example.invalid/org/repo/issues/${number}`,
  body: `body ${number}`,
  user: { login: "someone", avatar_url: "https://ghe.example.invalid/a.png" },
  assignees: [],
  labels: [{ name: "daily-failure", color: "d73a4a", description: null }],
  milestone: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  closed_at: null,
  comments: 0,
  ...extra,
});

const json = (status, data, headers = {}) => ({
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => {
    if (data === undefined) throw new SyntaxError("no body");
    return data;
  },
});

/** A destination with `pages` of issues and `comments` per issue number. */
function destination({ pages = [[]], comments = {}, status = 200, headers = {} } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (status !== 200) return json(status, { message: "no" }, headers);
    const u = new URL(url);
    const m = u.pathname.match(/\/issues\/(\d+)\/comments$/);
    if (m) return json(200, (comments[m[1]] ?? []).map((body) => ({ body })));
    const page = Number(u.searchParams.get("page") || "1");
    const link = page < pages.length ? `<${u.origin}${u.pathname}?page=${page + 1}>; rel="next"` : null;
    return json(200, pages[page - 1], link ? { link } : {});
  };
  return { fn, calls };
}

/** A platform that answers each request with `answers[i]` (default: success). */
function platform(answers = []) {
  const sent = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, init, body });
    const a = answers[sent.length - 1];
    if (a instanceof Error) throw a;
    if (a) return json(a.status, a.body);
    return json(200, { success: true, issues_received: body.issues.length, issues_synced: body.issues.length, spec_refs_synced: 0, spec_ref_failures: 0 });
  };
  return { fn, sent };
}

async function run({ argv = [], env = ENV, dest = destination(), plat = platform() } = {}) {
  const lines = [];
  const orig = console.log;
  console.log = (s) => lines.push(String(s));
  let code;
  try {
    code = await main(argv, env, { destinationFetch: dest.fn, platformFetch: plat.fn, now: NOW });
  } finally {
    console.log = orig;
  }
  const out = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { code, out, dest, plat };
}

test("clean removes NUL and replaces lone surrogates, and keeps pairs", () => {
  assert.equal(clean("a\u0000b"), "ab");
  assert.equal(clean("x\uD800y"), "x�y");
  assert.equal(clean("x\uDC00"), "x�");
  assert.equal(clean("ok 😀"), "ok 😀");
  assert.equal(clean(null), null);
});

test("slimIssue keeps the endpoint's fields, cleaned, and the milestone's title", () => {
  const s = slimIssue(raw(7, { title: "t\u0000", milestone: { title: "Wave 12", number: 3 }, labels: ["plain"] }), ["c1", "", "c\uD800"]);
  assert.equal(s.title, "t");
  assert.equal(s.milestone, "Wave 12");
  assert.deepEqual(s.labels, [{ name: "plain", color: null, description: null }]);
  assert.deepEqual(s.comments, ["c1", "c�"]);
  assert.deepEqual(Object.keys(s).sort(), ["assignees", "body", "closed_at", "comments", "created_at", "html_url", "labels", "milestone", "number", "state", "title", "updated_at", "user"]);
});

test("slimIssue sends at most 100 comments", () => {
  const s = slimIssue(raw(1), Array.from({ length: 150 }, (_, i) => `c${i}`));
  assert.equal(s.comments.length, 100);
  assert.equal(s.comments[99], "c99");
});

test("fitIssue drops the last comments first, then cuts the body, and marks it", () => {
  const big = slimIssue(raw(1, { body: "b".repeat(5000) }), ["first", "x".repeat(3000)]);
  const a = fitIssue(big, 6000);
  assert.equal(a.trimmed, true);
  assert.deepEqual(a.issue.comments, ["first"]);
  assert.equal(a.issue.body, "b".repeat(5000), "the body stays when dropping comments is enough");
  const b = fitIssue(big, 3000);
  assert.deepEqual(b.issue.comments, []);
  assert.match(b.issue.body, /\[truncated by the issues-ingest routine/);
  assert.ok(Buffer.byteLength(JSON.stringify(b.issue)) <= 3000);
  assert.equal(fitIssue(big, 1e6).trimmed, false);
});

test("fitIssue counts bytes, not characters, and never splits a surrogate pair", () => {
  const big = slimIssue(raw(1, { body: "😀".repeat(2000) }));
  const f = fitIssue(big, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(f.issue)) <= 2000);
  assert.equal(clean(f.issue.body), f.issue.body, "no lone surrogate left by the cut");
});

test("buildRequests keeps every request within 100 issues and the byte budget", () => {
  const many = Array.from({ length: 250 }, (_, i) => slimIssue(raw(i + 1)));
  const { requests, trimmed } = buildRequests(many, { repo: "org/repo" });
  assert.deepEqual(requests.map((r) => r.length), [100, 100, 50]);
  assert.equal(trimmed, 0);

  const heavy = Array.from({ length: 10 }, (_, i) => slimIssue(raw(i + 1, { body: "y".repeat(3000) })));
  const small = buildRequests(heavy, { repo: "org/repo", budget: 10_000 });
  for (const r of small.requests) {
    assert.ok(Buffer.byteLength(JSON.stringify({ version: 1, repo: "org/repo", issues: r })) <= 10_000);
  }
  assert.equal(small.requests.flat().length, 10, "no issue is lost");
});

test("buildRequests trims an issue too large to fit alone, and counts it", () => {
  const huge = slimIssue(raw(1, { body: "z".repeat(BYTE_BUDGET + 10) }));
  const { requests, trimmed } = buildRequests([huge, slimIssue(raw(2))], { repo: "org/repo" });
  assert.equal(trimmed, 1);
  for (const r of requests) {
    assert.ok(Buffer.byteLength(JSON.stringify({ version: 1, repo: "org/repo", issues: r })) <= BYTE_BUDGET);
  }
});

test("nextLink reads rel=next among other relations", () => {
  assert.equal(nextLink('<https://h/a?page=1>; rel="prev", <https://h/a?page=3>; rel="next"'), "https://h/a?page=3");
  assert.equal(nextLink('<https://h/a?page=1>; rel="first"'), null);
  assert.equal(nextLink(null), null);
});

test("a first run sends every issue, skips pull requests, and gives the cursor", async () => {
  const dest = destination({ pages: [[raw(1, { comments: 2 }), raw(2, { pull_request: { url: "x" } })], [raw(3)]], comments: { 1: ["one", "two"] } });
  const r = await run({ dest });
  assert.equal(r.code, 0);
  assert.equal(r.out.STATUS, "green");
  assert.equal(r.out.MODE, "full");
  assert.equal(r.out.READ, "2");
  assert.equal(r.out.SENT, "2");
  assert.equal(r.out.CURSOR, new Date(NOW - CURSOR_OVERLAP_MS).toISOString());
  const [req] = r.plat.sent;
  assert.equal(req.init.headers.Authorization, "Bearer platform-token");
  assert.equal(req.body.version, 1);
  assert.equal(req.body.repo, "org/repo");
  assert.deepEqual(req.body.issues.map((i) => i.number), [1, 3]);
  assert.deepEqual(req.body.issues[0].comments, ["one", "two"]);
  const first = new URL(dest.calls[0].url);
  assert.equal(first.origin + first.pathname, "https://ghe.example.invalid/api/v3/repos/org/repo/issues");
  assert.equal(first.searchParams.get("state"), "all");
  assert.equal(first.searchParams.get("since"), null);
  assert.equal(dest.calls[0].init.headers.Authorization, "Bearer dest-token");
});

test("a later run asks only for what changed since the cursor", async () => {
  const dest = destination({ pages: [[]] });
  const r = await run({ env: { ...ENV, ISSUES_INGEST_SINCE: "2026-12-03T11:50:00.000Z" }, dest });
  assert.equal(r.out.STATUS, "green");
  assert.match(r.out.MODE, /^incremental since 2026-12-03T11:50/);
  assert.equal(new URL(dest.calls[0].url).searchParams.get("since"), "2026-12-03T11:50:00.000Z");
  assert.equal(r.plat.sent.length, 0, "nothing to send is not a request");
  assert.match(r.out.REASON, /nothing changed/);
  assert.ok(r.out.CURSOR, "the cursor still moves");
});

test("a cursor that is not a time is a failed run, before any read", async () => {
  const r = await run({ env: { ...ENV, ISSUES_INGEST_SINCE: "yesterday" } });
  assert.equal(r.code, 3);
  assert.equal(r.dest.calls.length, 0);
});

test("a dry run reads and builds, sends nothing, and gives no cursor", async () => {
  const { ISSUES_INGEST_ENDPOINT, ISSUES_INGEST_AUTH, ...noPlatform } = ENV;
  const r = await run({ argv: ["--dry-run"], env: noPlatform, dest: destination({ pages: [[raw(1)]] }) });
  assert.equal(r.code, 0);
  assert.equal(r.out.STATUS, "green");
  assert.equal(r.plat.sent.length, 0);
  assert.equal(r.out.CURSOR, undefined);
  assert.match(r.out.REASON, /dry run/);
});

test("missing configuration is a failed run naming what is missing", async () => {
  const r = await run({ env: { ...ENV, ISSUES_INGEST_AUTH: "" } });
  assert.equal(r.code, 3);
  assert.match(r.out.REASON, /missing: ISSUES_INGEST_AUTH/);
});

test("an unknown argument is a usage error", async () => {
  const r = await run({ argv: ["--full"] });
  assert.equal(r.code, 2);
});

test("a destination that refuses the credential is failed, not red", async () => {
  const r = await run({ dest: destination({ status: 401 }) });
  assert.equal(r.code, 3);
  assert.equal(r.out.STATUS, "failed");
  assert.match(r.out.REASON, /refused the credential/);
  assert.equal(r.plat.sent.length, 0);
  assert.equal(r.out.CURSOR, undefined);
});

test("a platform that refuses the token, is down or unreachable is failed", async () => {
  for (const a of [{ status: 401, body: {} }, { status: 503, body: undefined }, { status: 429, body: {} }, new TypeError("fetch failed")]) {
    const r = await run({ dest: destination({ pages: [[raw(1)]] }), plat: platform([a]) });
    assert.equal(r.out.STATUS, "failed", JSON.stringify(a));
    assert.equal(r.out.CURSOR, undefined);
  }
});

test("a request the platform refuses as invalid is red, with the platform's error", async () => {
  const r = await run({ dest: destination({ pages: [[raw(1)]] }), plat: platform([{ status: 400, body: { success: false, error: "issues[0].created_at: required" } }]) });
  assert.equal(r.code, 1);
  assert.equal(r.out.STATUS, "red");
  assert.match(r.out.REASON, /HTTP 400\): issues\[0\]\.created_at: required/);
  assert.equal(r.out.CURSOR, undefined);
});

test("a 2xx without success is red, never green", async () => {
  const r = await run({ dest: destination({ pages: [[raw(1)]] }), plat: platform([{ status: 200, body: { ok: true } }]) });
  assert.equal(r.out.STATUS, "red");
});

test("a failure after an accepted request says so and gives no cursor", async () => {
  const pages = [Array.from({ length: 150 }, (_, i) => raw(i + 1))];
  const r = await run({ dest: destination({ pages }), plat: platform([null, { status: 502, body: undefined }]) });
  assert.equal(r.out.STATUS, "failed");
  assert.equal(r.out.SENT, "100");
  assert.match(r.out.REASON, /after 100 issue\(s\) were accepted/);
  assert.equal(r.out.CURSOR, undefined);
});

test("spec references the platform could not write are an alarm on a green run", async () => {
  const r = await run({
    dest: destination({ pages: [[raw(1)]] }),
    plat: platform([{ status: 200, body: { success: true, issues_received: 1, issues_synced: 1, spec_refs_synced: 0, spec_ref_failures: 2 } }]),
  });
  assert.equal(r.out.STATUS, "green");
  assert.match(r.out.ALARM, /could not write 2 spec reference/);
});

test("issues are read newest update first", async () => {
  const r = await run({ dest: destination({ pages: [[raw(1)]] }) });
  const q = new URL(r.dest.calls[0].url).searchParams;
  assert.deepEqual([q.get("sort"), q.get("direction")], ["updated", "desc"]);
});

test("an issue read twice across pages (the list shifted mid-read) is sent once, the newest copy", async () => {
  const dest = destination({ pages: [[raw(5, { title: "newest" }), raw(4)], [raw(4, { title: "older copy" }), raw(3)]] });
  const r = await run({ dest });
  assert.equal(r.out.STATUS, "green");
  assert.equal(r.out.READ, "3");
  const issues = r.plat.sent.flatMap((x) => x.body.issues);
  assert.deepEqual(issues.map((i) => i.number), [5, 4, 3]);
  assert.equal(issues[1].title, "issue 4");
});

test("comments are read for every issue that has them, in the issues' order", async () => {
  const pages = [Array.from({ length: 30 }, (_, i) => raw(i + 1, { comments: 1 }))];
  const comments = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i + 1), [`c${i + 1}`]]));
  const r = await run({ dest: destination({ pages, comments }) });
  const issues = r.plat.sent.flatMap((x) => x.body.issues);
  assert.deepEqual(issues.map((i) => i.number), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.ok(issues.every((i) => i.comments[0] === `c${i.number}`));
});

test("a rate-limited read is failed and says so, not a refused credential", async () => {
  for (const [status, headers] of [[403, { "x-ratelimit-remaining": "0" }], [403, { "retry-after": "60" }], [429, {}]]) {
    const r = await run({ dest: destination({ status, headers }) });
    assert.equal(r.out.STATUS, "failed");
    assert.match(r.out.REASON, /rate-limited/, `${status} ${JSON.stringify(headers)}`);
  }
});
