// The destination's issues, sent to the QA platform (#2614): what the issues-ingest
// routine runs (ops/vm/run-issues-ingest.sh).
//
// ## Why
//
// The QA platform measures issue SLA across both repositories, and it holds no credential
// for the destination: nothing that reaches the destination may live on the platform's
// host (migration plan, revision 17.4). So the QA VM, which already holds one, reads the
// destination's issues and POSTs them to the platform's ingestion endpoint,
// `POST /fn/e2e-issues-ingest` (quality-platform PR 351). The platform upserts them on
// (repo, number), through the same writer its pull sync uses for the source.
//
// ## What it does
//
//   1. Reads the destination's issues, open and closed, pull requests left out, through
//      the lane's proxy when it names one (scripts/lib/destination-fetch.mjs). With a
//      cursor, only those updated since it (GitHub's `since`); without one, all of them.
//   2. For each issue with comments, reads the first 100 comment bodies: the platform
//      keeps the first 100, as its pull sync does.
//   3. Sends them in requests the endpoint accepts: at most 100 issues, and a body under
//      its 1 MiB limit, measured in bytes. An issue too large for one request alone loses
//      its last comments first, then the tail of its body, and is counted as trimmed.
//   4. Prints a new cursor only when every request was accepted. The cursor is the time
//      the read started, less an overlap, so an issue updated while the run was reading is
//      read again next time: re-sending is idempotent, missing one is not.
//
// Text the endpoint would refuse as a whole request (a NUL, a lone UTF-16 surrogate:
// Postgres refuses both) is cleaned here, so one odd issue does not stop every run.
//
// ## Verdicts
//
//   green    every request was accepted (or nothing changed since the cursor)
//   red      the platform refused a request as invalid (400, 413, 422...): this script
//            sent something the contract does not accept, which a person must fix
//   failed   the destination or the platform could not be asked, or refused the
//            credential: the machine's or the network's, and the next run tries again
//            from the same cursor
//
// ## Usage (ops/vm/run-issues-ingest.sh hands over only these names)
//
//   ISSUES_INGEST_HOST=… ISSUES_INGEST_REPO=owner/name ISSUES_INGEST_TOKEN=… \
//   ISSUES_INGEST_ENDPOINT=https://…/fn/e2e-issues-ingest ISSUES_INGEST_AUTH=… \
//   [ISSUES_INGEST_SINCE=<ISO time>] [DESTINATION_PROXY=…] \
//     node scripts/issues-ingest.mjs [--dry-run]
//
// --dry-run reads and builds the requests, sends nothing, and prints no cursor.
//
// Prints KEY=VALUE lines (STATUS, REASON, MODE, READ, SENT, REQUESTS, TRIMMED, CURSOR,
// ALARM) and exits with the routine's code: 0 green, 1 red, 3 failed (ops/vm/lib/routine.sh).
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { destinationFetch } from "./lib/destination-fetch.mjs";

export const MAX_ISSUES_PER_REQUEST = 100;
export const MAX_COMMENTS_PER_ISSUE = 100;
/** The endpoint's limit is 1 MiB (Fastify's default); this leaves room for the envelope. */
export const BYTE_BUDGET = 1024 * 1024 - 16 * 1024;
export const CURSOR_OVERLAP_MS = 10 * 60_000;
/** 200 pages of 100: two orders of magnitude above the destination today. */
const MAX_PAGES = 200;
const COMMENT_READERS = 8;
const TRUNCATED = "\n\n[truncated by the issues-ingest routine: too large for one request]";

class Verdict extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
  }
}

const NUL = /\u0000/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** A string the endpoint accepts: no NUL, no lone surrogate. null stays null. */
export function clean(s) {
  if (s === null || s === undefined) return null;
  return String(s).replace(NUL, "").replace(LONE_SURROGATE, "�");
}

const person = (p) => (p && p.login ? { login: clean(p.login), avatar_url: clean(p.avatar_url ?? null) } : null);

/** GitHub's issue, down to the fields the endpoint reads, with its comment bodies. */
export function slimIssue(raw, comments = []) {
  return {
    number: raw.number,
    title: clean(raw.title) ?? "",
    state: raw.state,
    html_url: raw.html_url ?? null,
    body: clean(raw.body ?? null),
    user: person(raw.user),
    assignees: (raw.assignees ?? []).map(person).filter(Boolean),
    labels: (raw.labels ?? []).map((l) => ({
      name: clean(typeof l === "string" ? l : l.name) ?? "",
      color: typeof l === "string" ? null : clean(l.color ?? null),
      description: typeof l === "string" ? null : clean(l.description ?? null),
    })),
    milestone: raw.milestone ? clean(raw.milestone.title ?? null) : null,
    created_at: raw.created_at,
    updated_at: raw.updated_at ?? null,
    closed_at: raw.closed_at ?? null,
    comments: comments.slice(0, MAX_COMMENTS_PER_ISSUE).map((c) => clean(c) ?? "").filter((c) => c.length > 0),
  };
}

const bytes = (v) => Buffer.byteLength(JSON.stringify(v), "utf8");

/** One issue made to fit a request alone: its last comments go first, then its body's tail. */
export function fitIssue(issue, budget = BYTE_BUDGET, envelope = 0) {
  const room = budget - envelope;
  if (bytes(issue) <= room) return { issue, trimmed: false };
  const out = { ...issue, comments: [...issue.comments] };
  while (out.comments.length > 0 && bytes(out) > room) out.comments.pop();
  if (bytes(out) > room && out.body) {
    // Halve the body until it fits, then mark it. Bytes, not characters: the body may be
    // mostly multi-byte text.
    let body = out.body;
    while (body.length > 0 && bytes({ ...out, body: body + TRUNCATED }) > room) {
      body = body.slice(0, Math.floor(body.length / 2)).replace(/[\uD800-\uDBFF]$/, "");
    }
    out.body = body + TRUNCATED;
  }
  return { issue: out, trimmed: true };
}

/**
 * The requests: at most `max` issues each, and a JSON body of at most `budget` bytes.
 * Returns { requests: issue[][], trimmed: number }.
 */
export function buildRequests(issues, { repo, max = MAX_ISSUES_PER_REQUEST, budget = BYTE_BUDGET } = {}) {
  const envelope = bytes({ version: 1, repo, issues: [] });
  const requests = [];
  let current = [];
  let size = envelope;
  let trimmed = 0;
  for (const original of issues) {
    const fitted = fitIssue(original, budget, envelope);
    if (fitted.trimmed) trimmed += 1;
    const own = bytes(fitted.issue);
    // A comma before every issue but the first.
    if (current.length > 0 && (current.length >= max || size + 1 + own > budget)) {
      requests.push(current);
      current = [];
      size = envelope;
    }
    size += (current.length > 0 ? 1 : 0) + own;
    current.push(fitted.issue);
  }
  if (current.length > 0) requests.push(current);
  return { requests, trimmed };
}

/** The `rel="next"` URL of a Link header, or null. */
export function nextLink(link) {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (m) return m[1];
  }
  return null;
}

async function destinationGet(fetchFn, url, token, timeoutMs) {
  let res;
  try {
    res = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Verdict("failed", `the destination could not be asked (${e.cause?.message || e.message})`);
  }
  // A 403 or 429 with an exhausted or secondary rate limit is not a refused credential.
  const remaining = res.headers?.get?.("x-ratelimit-remaining") ?? null;
  if (res.status === 429 || (res.status === 403 && (remaining === "0" || res.headers?.get?.("retry-after")))) {
    throw new Verdict("failed", `the destination rate-limited the read (HTTP ${res.status}); the next run reads again`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Verdict("failed", `the destination refused the credential (HTTP ${res.status}): see ops/runbooks/destination-unreachable.md`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Verdict("failed", `the destination answered HTTP ${res.status} to ${new URL(url).pathname}`);
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Verdict("failed", `the destination's answer to ${new URL(url).pathname} is not JSON`);
  }
  return { data, link: res.headers?.get?.("link") ?? null };
}

/**
 * Every issue (no pull request) updated since `since`, or all of them, newest update
 * first, each number once.
 *
 * Newest first on purpose: an issue updated while the pages are read moves to the front,
 * so what shifts is the rest of the list moving back, and an already-read issue is read
 * again (dropped here as a duplicate) rather than one being skipped. The issue that
 * moved is newer than the cursor this run gives, so the next run reads it. Oldest first
 * would shift the list forward over a page boundary, skipping an issue older than the
 * cursor for good, and sending the moved one twice.
 */
export async function readIssues({ fetchFn, apiBase, repo, token, since = null, timeoutMs = 30_000 }) {
  const q = new URLSearchParams({ state: "all", per_page: "100", sort: "updated", direction: "desc" });
  if (since) q.set("since", since);
  let url = `${apiBase}/repos/${repo}/issues?${q}`;
  const byNumber = new Map();
  for (let page = 0; url; page += 1) {
    if (page >= MAX_PAGES) throw new Verdict("failed", `more than ${MAX_PAGES} pages of issues in ${repo}: refusing a partial read`);
    const { data, link } = await destinationGet(fetchFn, url, token, timeoutMs);
    if (!Array.isArray(data)) throw new Verdict("failed", `${repo}: the issues endpoint did not answer with a list`);
    // The first copy is the newest: the list is read newest first.
    for (const raw of data) if (!raw.pull_request && !byNumber.has(raw.number)) byNumber.set(raw.number, raw);
    url = nextLink(link);
  }
  return [...byNumber.values()];
}

/** The first 100 comment bodies of one issue, in the order GitHub keeps them. */
export async function readComments({ fetchFn, apiBase, repo, token, number, timeoutMs = 30_000 }) {
  const { data } = await destinationGet(fetchFn, `${apiBase}/repos/${repo}/issues/${number}/comments?per_page=${MAX_COMMENTS_PER_ISSUE}`, token, timeoutMs);
  if (!Array.isArray(data)) throw new Verdict("failed", `${repo}#${number}: the comments endpoint did not answer with a list`);
  return data.map((c) => c.body ?? "");
}

/** One request to the platform. Returns the parsed answer, or throws a Verdict. */
export async function sendRequest({ fetchFn, endpoint, auth, repo, issues, timeoutMs = 60_000 }) {
  let res;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, repo, issues }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Verdict("failed", `the QA platform could not be reached (${e.cause?.message || e.message})`);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const said = body && typeof body.error === "string" ? `: ${body.error}` : "";
  if (res.status === 401 || res.status === 403) {
    throw new Verdict("failed", `the QA platform refused QA_E2E_AUTOMATION_TOKEN (HTTP ${res.status})`);
  }
  if (res.status === 408 || res.status === 429 || res.status >= 500) {
    throw new Verdict("failed", `the QA platform answered HTTP ${res.status}${said}`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Verdict("red", `the QA platform refused a request of ${issues.length} issue(s) (HTTP ${res.status})${said}`);
  }
  if (!body || body.success !== true) {
    throw new Verdict("red", `the QA platform answered HTTP ${res.status} without success${said}`);
  }
  return body;
}

const CODE = { green: 0, red: 1, failed: 3 };

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const dryRun = argv.includes("--dry-run");
  const unknown = argv.filter((a) => a !== "--dry-run");
  if (unknown.length > 0) {
    console.error(`usage: issues-ingest.mjs [--dry-run]  (got ${unknown.join(" ")})`);
    return 2;
  }
  const now = deps.now ?? Date.now();
  const out = { MODE: "", READ: "0", SENT: "0", REQUESTS: "0", TRIMMED: "0" };
  let status = "green";
  let reason = "";
  let cursor = "";
  let alarm = "";
  try {
    const host = env.ISSUES_INGEST_HOST || "";
    const repo = env.ISSUES_INGEST_REPO || "";
    const token = env.ISSUES_INGEST_TOKEN || "";
    const endpoint = env.ISSUES_INGEST_ENDPOINT || "";
    const auth = env.ISSUES_INGEST_AUTH || "";
    const missing = [
      ["ISSUES_INGEST_HOST", host], ["ISSUES_INGEST_REPO", repo], ["ISSUES_INGEST_TOKEN", token],
      ...(dryRun ? [] : [["ISSUES_INGEST_ENDPOINT", endpoint], ["ISSUES_INGEST_AUTH", auth]]),
    ].filter(([, v]) => !v).map(([k]) => k);
    if (missing.length > 0) throw new Verdict("failed", `missing: ${missing.join(", ")}`);
    let since = env.ISSUES_INGEST_SINCE || null;
    if (since && Number.isNaN(Date.parse(since))) throw new Verdict("failed", `ISSUES_INGEST_SINCE='${since}' is not a time`);
    out.MODE = since ? `incremental since ${since}` : "full";

    const apiBase = env.ISSUES_INGEST_API_URL || `https://${host}/api/v3`;
    const destFetch = deps.destinationFetch || destinationFetch({ proxy: env.DESTINATION_PROXY, host });
    const platformFetch = deps.platformFetch || fetch;
    // Taken before the first read: whatever changes while the run reads is read again.
    const readStarted = now;

    const raws = await readIssues({ fetchFn: destFetch, apiBase, repo, token, since });
    // Comments a few issues at a time: the first run reads every issue's, each request
    // through the proxy's tunnel, and must fit the unit's 30 minutes.
    const issues = new Array(raws.length);
    let next = 0;
    const worker = async () => {
      while (next < raws.length) {
        const i = next++;
        const raw = raws[i];
        const comments = raw.comments > 0 ? await readComments({ fetchFn: destFetch, apiBase, repo, token, number: raw.number }) : [];
        issues[i] = slimIssue(raw, comments);
      }
    };
    await Promise.all(Array.from({ length: Math.min(COMMENT_READERS, raws.length) }, worker));
    out.READ = String(issues.length);
    const { requests, trimmed } = buildRequests(issues, { repo });
    out.REQUESTS = String(requests.length);
    out.TRIMMED = String(trimmed);

    if (dryRun) {
      reason = `dry run: ${issues.length} issue(s) read (${out.MODE}), ${requests.length} request(s) built, nothing sent`;
    } else {
      let sent = 0;
      let refFailures = 0;
      for (const batch of requests) {
        const answer = await sendRequest({ fetchFn: platformFetch, endpoint, auth, repo, issues: batch });
        sent += batch.length;
        out.SENT = String(sent);
        refFailures += Number(answer.spec_ref_failures) || 0;
      }
      cursor = new Date(readStarted - CURSOR_OVERLAP_MS).toISOString();
      reason = issues.length === 0
        ? `nothing changed in ${repo} (${out.MODE})`
        : `${sent} issue(s) of ${repo} sent in ${requests.length} request(s) (${out.MODE})`;
      if (trimmed > 0) reason += `; ${trimmed} trimmed to fit a request`;
      if (refFailures > 0) {
        alarm = `the QA platform took the issues but could not write ${refFailures} spec reference(s) from them: its log says why`;
      }
    }
  } catch (e) {
    if (!(e instanceof Verdict)) throw e;
    status = e.status;
    reason = e.message;
    if (out.SENT !== "0") reason += ` (after ${out.SENT} issue(s) were accepted; the next run sends them again from the same cursor)`;
  }
  console.log(`STATUS=${status}`);
  console.log(`REASON=${reason.replace(/[\r\n]+/g, " ")}`);
  for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
  if (cursor) console.log(`CURSOR=${cursor}`);
  if (alarm) console.log(`ALARM=${alarm}`);
  return CODE[status];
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
