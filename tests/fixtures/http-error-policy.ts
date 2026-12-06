/**
 * Decides which backend HTTP responses the base fixture reports as errors.
 *
 * Extracted from `fixtures.ts` (#1084) for two reasons:
 *
 * 1. **It was wrong and nobody could tell.** The filter matched four exact
 *    status codes — `400 || 404 || 422 || 500` — while `CLAUDE.md` advertised
 *    "4xx/5xx monitoring". Measured on 1.12.0.dev9: an in-page `405` and the
 *    `403 — No authentication credentials provided` that an unauthenticated
 *    `/api/v1/flows/` returns were both **invisible**, as were the `502`/`503`
 *    a wedged or restarting backend produces (#1030/#1048).
 * 2. **The fixture cannot be unit-tested.** It only runs inside a real browser
 *    session, so the classification was provable only by running the suite and
 *    reading a terminal. As a pure function it is covered by
 *    `npm run test:units` on every PR.
 *
 * ## This decides visibility, not pass/fail
 *
 * An `http_error` is **logged and never fails a test** — that is the fixture's
 * real, measured behaviour (see `fixtures.ts`, and `CLAUDE.md`'s validation
 * step). The load-bearing part of the mechanism is therefore a human reading
 * the log, which makes noise the actual defect: a log that always carries the
 * same three 500s is a log nobody reads carefully. That is what #1084 was
 * raised for — every entry in `IGNORED` below exists to keep a logged error
 * meaningful, and nothing is ignored merely because it is inconvenient.
 *
 * ## `409 flow_version_conflict` on `/api/v1/flows/{id}` stays advisory (#2346)
 *
 * Multi-edit safety (upstream #14903) lets a flow save be refused with
 * `409 flow_version_conflict`, and #2220 recorded the editor refusing ITSELF:
 * a second save sent while the first was in flight, carrying the same
 * `If-Match`. Three treatments were weighed and the 409 is left exactly as any
 * other 4xx — reported, never failing, never ignored:
 *
 * - **Not in `IGNORED`.** A refused save is the one signal that the user's work
 *   did not land. Hiding it suite-wide would hide a real conflict as well as the
 *   self-race, and the body (`flow_version_conflict`, printed under the
 *   `🚨` line) already tells the two apart from a 409 on another route — the only
 *   409s the four dailies on `1.13.0.dev27`–`dev30` logged were the MCP
 *   duplicate guard on `/api/v2/mcp/servers/{name}`, none on a flow.
 * - **Not declared with `expectKnownHttpError()`.** A declaration fails its test
 *   when the response does NOT fire, which suits a defect that fires every time.
 *   The self-race is intermittent: 4 of 5 runs on `1.13.0.dev35`, 1 of 30 on
 *   `1.14.0.dev8`. Declaring it would turn every run where it does not fire into
 *   a red test. Specs that stage a conflict on purpose
 *   (`flow-functionality/multi-edit/`) do declare their 409, because there it is
 *   deterministic.
 * - **Autosaves do not race each other.** They are queued per flow
 *   (`saveQueueTails` in `use-autosave-flow.ts`), so the next one is sent only
 *   after the previous one answers, with the token it returned. Measured 4 times
 *   on `1.14.0.dev8` with the first `PATCH` held for 9 s (#2346), and pinned by
 *   `flow-functionality/multi-edit/multi-edit-autosave-self-race.spec.ts`. The
 *   queue is older than multi-edit safety: that spec's queue test passes on
 *   `1.13.0.dev35` too, so the queue is not what made the 409 rarer.
 * - **The self-race is the leave-time save (#2220, measured on `1.14.0.dev49`
 *   and `1.13.0.dev35`).** Leaving the editor with unsaved changes saves through
 *   `saveBeforeLeaving`, which calls `saveFlow` outside the queue. With an
 *   autosave still in flight it carries the same `If-Match`, and when the canvas
 *   changed after that autosave was built it is refused `409` and the last edit is
 *   not saved. #2220's test opens Settings right after adding the MCP server, so
 *   it fires only when that autosave is still in flight: 4 of 5 runs on
 *   `1.13.0.dev35`, where the save took 11.7 s, and 1 of 30 on `1.14.0.dev8`. A
 *   known product defect, pinned by the same spec under `test.fail()`, and still
 *   left advisory here: it is intermittent wherever it is not staged on purpose.
 */

export interface HttpResponseFacts {
  url: string;
  status: number;
}

/**
 * One backend error a single test declares it **expects**, because a filed,
 * known defect fires it on a path the test has to walk.
 *
 * This is the narrow alternative to `page.allowHttpErrors()`, and the difference
 * is the whole reason it exists (#1008). `allowHttpErrors()` silences **every**
 * 4xx/5xx for the rest of the test, which is right for a spec that mocks one
 * response and asserts the UI around it. It is wrong for a spec that merely
 * *passes through* a state where a known product defect fires: the destructive
 * test in `folder-deletion-integrity.spec.ts` empties the account by deleting N
 * projects through the UI, and `DELETE /api/v1/projects/{id}` answering 500 while
 * the toast still reads "deleted successfully" is itself a filed defect
 * (#965/LE-2020) that this test is unusually well placed to observe. Blanket
 * silence would have traded one known error for blindness to the other.
 *
 * Three properties are deliberate:
 *
 * 1. **`pathname` is compared for equality, never as a pattern.** A regex is how
 *    a one-response exemption grows into a route-wide one without anybody
 *    re-reading it, which is the failure `IGNORED` is kept short to avoid.
 * 2. **The status is part of the match.** The declared 422 on
 *    `/api/v1/projects/undefined` must not hide a 500 on the same path.
 * 3. **A declaration is scoped to the test that makes it** and does not survive
 *    into the next one — unlike `IGNORED`, which is suite-wide and forever.
 *
 * The declaration is also a **claim about the product**, so the fixture verifies
 * it: a declared defect that does not fire fails the test rather than printing a
 * line nobody reads. See `fixtures.ts` for that half.
 *
 * ## Scoped to the fixture's own `page`
 *
 * The verification is driven by `page.on("response")` on the single `Page` the
 * fixture wraps, and Playwright fires those events per `Page`. So a defect that
 * only ever fires on a **second** page — one opened with `context.newPage()`, or a
 * popup — is never counted, and the declaration is then reported as stale on every
 * run: an unfixable failure rather than a flake. Declare the defect in a test that
 * reaches the state on the fixture's own page. (Responses on a second page are not
 * monitored for errors either, which is pre-existing fixture behaviour and not
 * something a declaration changes.)
 */
export interface KnownHttpDefect {
  /** Exact `pathname` of the response, query string excluded. */
  pathname: string;
  /** Exact status. A different status on the same path is still reported. */
  status: number;
  /**
   * Why this response is expected — an issue reference and the mechanism, not a
   * restatement of the URL. This string is printed on every run, and it is what
   * tells the next reader whether the exemption is still earned.
   */
  reason: string;
}

export type HttpErrorVerdict =
  /** Report it: `🚨 Backend Error` in the log and one entry in the test's error list. */
  | { monitored: true }
  /**
   * A 4xx/5xx the running test declared it expects. Not reported as an error,
   * but recorded so the fixture can tell whether the declaration still holds.
   */
  | { monitored: false; ignoreReason: string; knownDefect: KnownHttpDefect }
  /** Stay quiet, and say why — an ignore without a reason is indistinguishable from a bug. */
  | { monitored: false; ignoreReason: string };

/**
 * Endpoints whose error responses carry no signal about the product under test.
 *
 * Deliberately short. Anything added here becomes invisible to every spec in the
 * suite, so an entry needs a reason that survives review — not "it is noisy".
 */
const IGNORED: Array<{ matches: (pathname: string) => boolean; reason: string }> =
  [
    {
      // Pre-existing behaviour, kept: the auth specs drive these endpoints into
      // 4xx/5xx on purpose (invalid credentials, expired session, mocked 500s),
      // and the SPA probes `/refresh` speculatively, so a 401 here is routine
      // rather than a finding.
      matches: (p) =>
        p.endsWith("/login") ||
        p.endsWith("/auto_login") ||
        p.endsWith("/refresh") ||
        p.endsWith("/logout"),
      reason: "auth endpoint — answers 4xx by design and is driven there deliberately",
    },
    {
      // The Langflow Store is an EXTERNAL service. A container without outbound
      // DNS answers `500 … [Errno -2] Name or service not known`, which is what
      // exposed this whole gap: in the #1052 review every test in a 20-test
      // slice logged three of these, and a log like that trains readers to skip
      // it. Environmental, not a Langflow defect (#1084 → "Not in scope").
      matches: (p) => p.startsWith("/api/v1/store/"),
      reason: "Langflow Store is external — unreachable in CI, environmental not a product defect",
    },
  ];

/**
 * Classifies one response.
 *
 * `status >= 400` rather than a code list: this is the "4xx/5xx" the docs always
 * claimed. Widening it cost **zero** extra noise when measured over 48 `@stable`
 * tests in `ui-ux` + `project-management` (the only two errors in that run were
 * `DELETE /api/v1/flows/` → 500, already matched by the old list).
 *
 * A URL this cannot parse is treated as unmonitored rather than throwing — the
 * caller runs inside a `page.on("response")` handler, where a throw would break
 * the test it is supposed to be observing.
 *
 * `declaredDefects` are the running test's `page.expectKnownHttpError()`
 * declarations (empty for the overwhelming majority of tests). They are consulted
 * **last**, after the `/api/` test and after `IGNORED`, so a declaration can only
 * ever quieten a response this policy would otherwise have reported — it can
 * never be used to widen monitoring onto a static asset or to un-ignore an
 * endpoint the suite exempts globally.
 */
export function classifyHttpError(
  { url, status }: HttpResponseFacts,
  declaredDefects: readonly KnownHttpDefect[] = [],
): HttpErrorVerdict {
  if (status < 400) {
    return { monitored: false, ignoreReason: "not an error status" };
  }

  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return { monitored: false, ignoreReason: `unparseable URL: ${url}` };
  }

  if (!pathname.includes("/api/")) {
    return {
      monitored: false,
      ignoreReason: "not a backend API call (static asset, page navigation, third party)",
    };
  }

  for (const { matches, reason } of IGNORED) {
    if (matches(pathname)) return { monitored: false, ignoreReason: reason };
  }

  const declared = declaredDefects.find(
    (defect) => defect.status === status && defect.pathname === pathname,
  );
  if (declared) {
    return {
      monitored: false,
      knownDefect: declared,
      ignoreReason: `declared by this test: ${declared.reason}`,
    };
  }

  return { monitored: true };
}
