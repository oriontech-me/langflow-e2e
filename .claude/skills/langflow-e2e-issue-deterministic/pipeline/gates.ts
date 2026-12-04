import type { FFEntry, IssueType, ReproRate, RunRecord, TestEntry } from './types.ts'
import { ISSUE_TYPES, VERDICTS } from './types.ts'
import { countsAsClean } from './runners.ts'

export interface ClassificationDecision {
  /** What to record, or undefined when nothing changes (a plain confirmation). */
  set?: { type: IssueType; justification: string }
  problems: string[]
}

/**
 * Decides what the CLASSIFY gate records, given the heuristic's verdict and the
 * evidence Claude supplied. Pure so the override path is testable — it used to
 * live inside `gateFor` as `if (!s.type && typeof evidence.type === 'string')`,
 * which had two defects: a WRONG heuristic could not be corrected at all (the
 * guard only fired when no type was set), and the supplied string was cast with
 * `as never`, so a typo set an unknown type that `spineFor` then read as BASE.
 */
export function resolveClassification(
  current: IssueType | undefined,
  evidence: { type?: unknown; justification?: unknown },
): ClassificationDecision {
  const problems: string[] = []
  const supplied = evidence.type

  if (supplied === undefined) {
    if (!current) problems.push('no type: heuristic failed and none supplied')
    return { problems }
  }
  if (typeof supplied !== 'string' || !ISSUE_TYPES.includes(supplied as IssueType)) {
    problems.push(`evidence.type ${JSON.stringify(supplied)} is not a known issue type (${ISSUE_TYPES.join(', ')})`)
    return { problems }
  }
  const type = supplied as IssueType
  const justification = typeof evidence.justification === 'string' ? evidence.justification.trim() : ''
  if (!justification) {
    problems.push('claude classification needs justification')
    return { problems }
  }
  // Same type as the heuristic: a confirmation, nothing to rewrite.
  if (current === type) return { problems }
  // An override is auditable in the state file, so it names what it replaced.
  const note = current ? `overrides heuristic "${current}": ${justification}` : justification
  return { set: { type, justification: note }, problems }
}

export const SPEC_DOC_SECTIONS = [
  'What this test validates', 'Tags', 'Validation criterion', 'External dependencies',
]

export function checkSpecDoc(content: string, releaseCycle: string): string[] {
  const problems = SPEC_DOC_SECTIONS
    .filter(s => !content.includes(s))
    .map(s => `spec doc missing mandatory section "${s}"`)
  // Repo convention writes "**Last validated:** Langflow 1.11.x" — allow the
  // product name and a trailing ".x" cycle suffix before the numeric capture.
  const lv = content.match(/Last validated[:*\s]+(?:Langflow\s+)?v?([\d]+(?:\.[\d]+)*)/i)
  if (!lv) problems.push('spec doc missing "Last validated" field')
  else if (!(lv[1] === releaseCycle || lv[1].startsWith(releaseCycle + '.'))) {
    problems.push(`"Last validated" is ${lv[1]}, expected current cycle ${releaseCycle}.x`)
  }
  return problems
}

export function checkQaDiff(diff: string): string[] {
  const problems: string[] = []
  for (const line of diff.split('\n')) {
    if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue
    const content = line.slice(1)
    if (/^\s*\|/.test(content)) {
      problems.push(`generated Coverage Summary table touched: "${line.trim()}"`)
    } else if (/Phase 0 — Validated/.test(content)) {
      problems.push('generated "Phase 0 — Validated" block touched')
    } else if (content.trim() === '' || /^\s*- \[/.test(content) || /^\s{2,}\S/.test(content)) {
      // ok: blank, checklist bullet, or indented continuation of a bullet
    } else if (/^#{2,4} \S/.test(content) || /^> \S/.test(content) || content.trim() === '---') {
      // ok: the structural lines a BRAND-NEW Part II area needs — its `###`
      // section heading, its `#### N.M` subsections, an area-level `>` note, and
      // the `---` separator between areas. The repo's authoritative guard
      // (scripts/check-checklist-guard.mjs) only rejects GENERATED line shapes
      // (table row / count note / Phase bullet) at or after the `## Coverage
      // Summary` anchor, so these were never a violation there; forbidding them
      // here made adding a checklist area impossible, because dropping the
      // heading makes coverage-summary.ts fail with "Section start not found"
      // for the module's `sectionStart` (found while scoping A2A, #1195). The
      // generated blocks stay protected by the two branches above, which run
      // first: a table row and any "Phase 0 — Validated" line are still
      // rejected even when they look like a heading.
    } else {
      problems.push(`non-bullet top-level line changed: "${line.trim()}"`)
    }
  }
  return problems
}

/**
 * `titles` are runtime titles, compared exactly against what `ff-run` recorded
 * (#2067); `unenumerable` are captures whose runtime title the source cannot
 * spell (a `${}` substitution, an expression, or a name not bound to one string
 * literal in the file), refused by name — reporting them as a missing
 * force-fail asked for an entry no `ff-run` could produce.
 */
export function checkForceFailCoverage(
  required: Array<{ file: string; titles: string[]; unenumerable: string[] }>, ff: FFEntry[],
): string[] {
  const problems: string[] = []
  for (const { file, titles, unenumerable } of required) {
    for (const title of titles) {
      const hit = ff.find(e => e.file === file && e.test === title && e.unexpected > 0)
      if (!hit) problems.push(`no verified force-fail for test "${title}" in ${file}`)
    }
    for (const spelling of unenumerable) {
      problems.push(`cannot force-fail test "${spelling}" in ${file}: its title is not a plain string literal — a \`\${}\` substitution, an expression, or a name this file does not bind to one string literal (an import, a \`let\`, a shadowed or computed \`const\`) — so no runtime title can be read from source and no ff-run entry can match it. Give the test a literal title, or a same-file \`const\` holding one.`)
    }
  }
  return problems
}

export function checkNoMutationMarkers(diffs: Array<{ file: string; diff: string }>): string[] {
  return diffs
    .filter(d => d.diff.includes('FF-MUTATION'))
    .map(d => `FF-MUTATION marker still present in working diff of ${d.file} — revert incomplete`)
}

/**
 * Every touched spec has its own post-revert green run, accumulated ACROSS
 * invocations (#1593).
 *
 * The phase used to loop over all touched files against the single instance
 * `PLAYWRIGHT_BASE_URL` names, so an issue whose contract spans configurations
 * could not close: #1583's deliverable is the same `X-End-User-Id` header
 * proven inert on a default instance and decisive on a configured one, which
 * needs at least two instances by definition — collapsing the files changes
 * nothing. This mirrors what VALIDATE's burst already does per target, so
 * `next --spec <file>` can bank one file's green run on the instance that file
 * needs and the phase closes when the union covers every file.
 *
 * A file whose only run is `no-evidence` is NOT covered, which closes the trap
 * the issue names: running the lane-selected specs with the lane flag unset
 * makes every run green and empty.
 */
export function checkFinalGreenCoverage(required: string[], runs: RunRecord[]): string[] {
  return required
    .filter(f => !runs.some(r => r.target === f && countsAsClean(r)))
    .map(f => `no post-revert green run for ${f} — run "next <NNN> --spec ${f}" `
      + `against the instance that file needs (one file per invocation; the phase `
      + `closes when every touched spec has one)`)
}

/**
 * Which files THIS `next` invocation should run a final green run for.
 *
 * The decision the old phase got wrong, extracted so it is provable rather than
 * pinned by the shape of the loop that used to hold it (#1226's lesson): every
 * touched file, unconditionally, against one instance. Two changes — it skips
 * what is already banked, so re-invoking makes progress instead of repeating
 * it, and `--spec` narrows to a single file so it can be measured on the
 * instance that file needs.
 *
 * `--spec` outside the touched set is refused rather than silently ignored: a
 * typo would otherwise leave the phase looking done while covering nothing.
 */
export function finalGreenTargets(
  files: string[], runs: RunRecord[], specFlag?: string,
): { targets: string[]; problem?: string } {
  if (specFlag) {
    if (!files.includes(specFlag)) {
      return {
        targets: [],
        problem: `--spec ${specFlag} is not a touched spec file. `
          + `This phase's targets are: ${files.join(', ')}`,
      }
    }
    return { targets: [specFlag] }
  }
  return {
    targets: files.filter(f => !runs.some(r => r.target === f && countsAsClean(r))),
  }
}

// ---------- quarantine lift (#1060) ----------

const QUARANTINE_RE = /quarantin|test\.fixme/i
const RESTORE_STABLE_RE = /restore\s+`?@stable|@stable\b[^.\n]{0,40}\brestor/i

/**
 * Lifting the quarantine is the DELIVERABLE of a dedicated issue spawned by
 * triage: `test.fixme` comes off and `@stable` goes back. Nothing checked it,
 * so a fix could ship leaving the test muted in every context — daily, PR gate
 * and full suite alike.
 *
 * Only the issue body arms this gate: an issue that never quarantined anything
 * is unaffected, and the `@stable` half only fires when the body asks for the
 * tag back (utility specs legitimately carry no `@stable`).
 *
 * `verdict` is the DEBUG verdict, and `langflow-regression` exempts the `@stable`
 * half — never the `test.fixme` half (#1759). The dedicated-issue template
 * carried two deliverables that contradicted each other under a product verdict:
 * *"remove `test.fixme` and restore `@stable`"* and *"if the root cause is a
 * product (Langflow) regression … `@stable` is restored — not on a test-side
 * mute"*. The second is a condition on the first, and this gate read only the
 * first, so a confirmed product defect could not close VALIDATE without doing
 * precisely what the body forbids: putting a test that fails on a live defect
 * back into the daily. #1759/`LE-2552` was the first issue to reach that state.
 *
 * The scope matters as much as the exemption. `test.fixme` must still come off:
 * a muted test reports in NO context, and while a product defect is live that
 * report is the only thing saying it is still there. Exempting the whole gate
 * would let a product verdict ship a permanently muted test — worse than the
 * hole this gate was added to close.
 *
 * Since #2619 the template states it directly: a regression issue closes on the
 * hand-off, its PR swaps `test.fixme` for `test.fail()` citing the follow-up, and
 * the follow-up restores `@stable` when the fix reaches the release branch. This
 * gate enforces the first half of that unchanged.
 */
export function checkQuarantineLifted(
  issueBody: string,
  files: Array<{ file: string; entries: TestEntry[] }>,
  verdict?: string,
): string[] {
  if (!QUARANTINE_RE.test(issueBody)) return []
  const problems: string[] = []
  // A touched spec can carry a `test.fixme` that belongs to ANOTHER issue, and
  // demanding its lift here is asking one PR to close someone else's
  // investigation. #1422 hit exactly that: its body arms this gate through the
  // template's "Quarantine lifted" deliverable while quarantining nothing
  // itself (the workflow only auto-removed `@stable`), and the surviving
  // `.fixme` in the same file is #1266's — a transport-level flake its body
  // explicitly excludes as a different cause. So the flag is scoped to the
  // tests the issue actually NAMES, the same attribution the `@stable` half
  // below already uses.
  //
  // Fallback, deliberately strict: if the body arms the gate but names none of
  // the touched titles, every `.fixme` is flagged as before — an issue we
  // cannot attribute must not be the one that slips a muted test through.
  const named = (e: TestEntry) => issueBody.includes(e.title)
  const anyNamed = files.some(f => f.entries.some(named))
  for (const { file, entries } of files) {
    for (const e of entries) {
      if (e.modifier !== '.fixme') continue
      if (anyNamed && !named(e)) continue
      problems.push(`quarantine not lifted: test.fixme still on "${e.title}" in ${file}`)
    }
  }
  if (RESTORE_STABLE_RE.test(issueBody) && verdict !== 'langflow-regression') {
    for (const { file, entries } of files) {
      for (const e of entries) {
        if (!issueBody.includes(e.title)) continue
        if (!e.tags.includes('@stable')) {
          problems.push(`@stable not restored on "${e.title}" in ${file} (the issue asks for it)`)
        }
      }
    }
  }
  return problems
}

// ---------- per-symptom verdicts (#1060) ----------

/**
 * The spec rows of a dedicated issue's symptom table. A row is any table cell
 * naming a spec file with a line number — the shape triage writes.
 */
export function extractSymptomRows(body: string): string[] {
  const rows = new Set<string>()
  for (const line of body.split('\n')) {
    if (!line.trim().startsWith('|')) continue
    const cell = line.split('|')[1]?.trim()
    if (!cell) continue
    const m = cell.match(/([\w/.-]+\.spec\.ts:\d+)/)
    if (m) rows.add(m[1])
  }
  return [...rows]
}

/**
 * Every row of the issue must get its own verdict. #1060 listed two failures
 * of the SAME test line; they had different causes and one belonged to another
 * issue entirely — a single `verdict` field cannot say that, and closing on the
 * first cause silently drops the second.
 */
export function checkSymptomCoverage(rows: string[], symptoms: unknown): string[] {
  if (rows.length === 0) return []
  if (!Array.isArray(symptoms) || symptoms.length === 0) {
    return [`issue lists ${rows.length} symptom row(s) — evidence.symptoms must give each one a verdict: ${rows.join(', ')}`]
  }
  const problems: string[] = []
  const list = symptoms as Array<Record<string, unknown>>
  for (const s of list) {
    if (typeof s?.row !== 'string') problems.push('every symptom needs a "row"')
    if (typeof s?.verdict !== 'string' || !VERDICTS.includes(s.verdict as never)) {
      problems.push(`symptom "${String(s?.row)}" has an invalid verdict "${String(s?.verdict)}" (one of: ${VERDICTS.join(' | ')})`)
    }
    if (s?.ownedBy !== undefined && !/^#\d+$/.test(String(s.ownedBy))) {
      problems.push(`symptom "${String(s?.row)}" has ownedBy "${String(s.ownedBy)}" — use "#NNNN"`)
    }
  }
  for (const row of rows) {
    const covered = list.some(s =>
      typeof s?.row === 'string' && (s.row.includes(row) || row.includes(s.row)))
    if (!covered) problems.push(`symptom row not accounted for: ${row}`)
  }
  return problems
}

export function symptomsOwnedElsewhere(symptoms: unknown): string[] {
  if (!Array.isArray(symptoms)) return []
  return (symptoms as Array<Record<string, unknown>>)
    .map(s => (typeof s?.ownedBy === 'string' ? s.ownedBy : null))
    .filter((x): x is string => x !== null)
}

// ---------- DEBUG evidence ----------

const FLAKE_RE = /\bflak(e|y|iness)\b|\brecurrent\b|\bintermittent\b/i
const MIN_REPRO_RUNS = 5

/**
 * A flake needs its PRE-fix rate measured, because VALIDATE's clean burst is
 * not evidence on its own: at #1060's ~8 %-per-run rate, three green runs is
 * the expected outcome of doing NOTHING. Either the baseline reproduced the
 * failure, or the mechanism was proven some other way and that proof is stated.
 */
export function checkDebugEvidence(e: {
  issueBody: string
  labels: string[]
  verdict: unknown
  summary: unknown
  decision: unknown
  symptoms: unknown
  reproRate?: ReproRate
  mechanismProof: unknown
}): string[] {
  const problems: string[] = []
  if (typeof e.verdict !== 'string' || !VERDICTS.includes(e.verdict as never)) {
    problems.push(`evidence.verdict must be one of: ${VERDICTS.join(' | ')}`)
  }
  if (typeof e.summary !== 'string' || e.summary.trim() === '') {
    problems.push('evidence.summary must state the root cause')
  }
  if (e.verdict !== 'test-defect' && (typeof e.decision !== 'string' || e.decision.trim() === '')) {
    problems.push(`verdict "${String(e.verdict)}" requires the user's decision in evidence.decision — present the evidence and wait`)
  }
  problems.push(...checkSymptomCoverage(extractSymptomRows(e.issueBody), e.symptoms))

  const isFlake = FLAKE_RE.test(e.issueBody) || e.labels.some(l => /flak/i.test(l))
  if (isFlake) {
    const r = e.reproRate
    if (!r) {
      problems.push('flake issue: measure the PRE-fix rate first — repro-run <NNN> --spec <path> [--grep "<title>"] --runs 10 (VALIDATE\'s clean burst proves nothing on its own)')
    } else if (r.runs < MIN_REPRO_RUNS) {
      problems.push(`repro-run recorded only ${r.runs} run(s); need at least ${MIN_REPRO_RUNS}`)
    } else if (r.failures === 0 && (typeof e.mechanismProof !== 'string' || e.mechanismProof.trim() === '')) {
      problems.push(`the baseline never reproduced (${r.runs} runs, 0 failures) — state how the mechanism was proven in evidence.mechanismProof, or raise --runs`)
    }
  }
  return problems
}

// ---------- PR ----------

export const BRANCH_RE = /^(test|fix|docs|chore|feat|refactor)\/issue-\d+-[a-z0-9][a-z0-9-]*$/

/**
 * The branch must carry the pipeline's files and nothing else. Rebasing onto a
 * local `main` that a parallel session had already committed to silently
 * absorbs that session's commit into the PR (#1060 — caught by hand).
 * `changed === null` means the base ref could not be resolved: fail closed.
 */
export function checkBranchPurity(
  changed: string[] | null,
  allowed: string[],
  declared?: { extraFiles?: unknown; extraFilesReason?: unknown },
): string[] {
  if (changed === null) {
    return ['could not diff against the base ref (git fetch origin?) — branch purity unverified']
  }
  const ok = new Set(allowed)
  // A PR legitimately grows after IMPLEMENT: VALIDATE and FORCE_FAIL run the
  // whole touched file and surface defects in surfaces the plan had not named
  // (#1422 grew a sidebar-click repair and two pipeline fixes that way, both on
  // the user's explicit decision). The list frozen at IMPLEMENT cannot be
  // re-declared — the step is complete — so the PR step declares the additions
  // WITH a written reason. Unreasoned additions still fail, which is the whole
  // point of #1060's guard: the danger is a file nobody can account for, not a
  // file the author accounts for in writing.
  const extra = Array.isArray(declared?.extraFiles)
    ? declared!.extraFiles.filter((f): f is string => typeof f === 'string')
    : []
  const reason = typeof declared?.extraFilesReason === 'string'
    ? declared.extraFilesReason.trim()
    : ''
  const problems: string[] = []
  if (extra.length > 0 && reason === '') {
    problems.push('evidence.extraFiles needs evidence.extraFilesReason — say why each file belongs to THIS issue')
  }
  const excused = reason === '' ? new Set<string>() : new Set(extra)
  problems.push(...changed
    .filter(f => !ok.has(f) && !excused.has(f))
    .map(f => `branch carries a file the pipeline never touched: ${f} (another session's commit? rebase with --onto — or declare it in evidence.extraFiles with a reason)`))
  // A declaration that names files the branch does not carry is stale, and a
  // stale exemption is the failure mode #1084 was raised about.
  problems.push(...extra
    .filter(f => !changed.includes(f))
    .map(f => `evidence.extraFiles names ${f}, which this branch does not change — drop it`))
  return problems
}

/**
 * A red CI gate must be either fixed or justified in writing on the PR — never
 * merged silently. #1060's E2E job was red for an ambient cause tracked
 * elsewhere; the justification comment is what makes that call reviewable.
 */
export function checkCiVerdict(
  evidence: { ciVerdict?: unknown; justificationCommentUrl?: unknown },
  prCommentUrls: string[],
): string[] {
  const v = evidence.ciVerdict
  if (v !== 'green' && v !== 'ambient-red') {
    return ['evidence.ciVerdict must be "green" (all checks pass) or "ambient-red" (red for a cause outside this PR)']
  }
  if (v === 'green') return []
  const url = evidence.justificationCommentUrl
  if (typeof url !== 'string' || url.trim() === '') {
    return ['ambient-red needs evidence.justificationCommentUrl — comment on the PR naming the cause, the evidence it is ambient, and why merging is still right']
  }
  if (!prCommentUrls.some(c => c === url || c.endsWith(url) || url.endsWith(c))) {
    return [`justificationCommentUrl ${url} is not a comment on this PR`]
  }
  return []
}

/**
 * `verdict` inverts the closing requirement for a `langflow-regression` (#1759).
 *
 * Until #2619 the dedicated-issue deliverable said the issue stayed open until the
 * upstream fix landed in the nightly, was re-validated there, and `@stable` was
 * restored. `Closes #NNN` with nothing else on record closes it at merge and drops
 * the tracking of an upstream ticket that is still open — so under that verdict a
 * NON-closing reference is required and `Closes` is itself the defect. Accepting
 * both would let the wrong one through in silence, which is the outcome that
 * matters here. The house already writes it this way by hand: PR #1761,
 * *"Tracked by #1759 — this PR does not fix it, and does not close that issue."*
 *
 * #2619 changed the deliverable: the issue closes once the defect is reported on
 * Jira and a follow-up issue owns restoring the test (see HandoffRecord). The
 * inversion still holds for a PR that records neither the hand-off nor a
 * validated upstream fix, because then nothing tracks the defect once it closes.
 */
export const NON_CLOSING_REF_RE = (issue: number) =>
  new RegExp(`(?:Refs|Tracked by|Part of|Relates to)\\s+#${issue}\\b`, 'i')

/**
 * What a `langflow-regression` issue needs on record before its fix PR may
 * CLOSE it: the upstream fix present in the image the scheduled lanes run, and
 * a note of how that was verified there.
 *
 * Why it is a field and not the author's judgement: the refusal below has
 * always named the condition that would lift it — "must stay open until the
 * upstream fix lands and is re-validated" — and never checked it, so the
 * exemption was permanent. #1807 is the first issue to satisfy it
 * (`langflow#15078` back-merged into the 1.13 line between `1.13.0.dev12` and
 * `1.13.0.dev14`; re-validated on the nightly by re-running the toggle that had
 * broken it and measuring the ordering invert). An exemption whose
 * justification expires silently is the failure #1084 was raised about, and the
 * mirror case — a gate that can never be satisfied — is how a correct PR gets
 * pushed into improvising around the state machine.
 */
export interface UpstreamFixRecord {
  /** The image the fix was verified in, e.g. `1.13.0.dev14` — the tag a scheduled lane pulls. */
  image?: unknown
  /** How it was verified THERE. A green run is not evidence; say what was measured. */
  howVerified?: unknown
}

/** A non-blank string, which is what makes a required field actually required. */
const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''

/**
 * True only when BOTH halves are recorded. Half a record is not a record: the
 * lift has to cost real evidence or it degrades into a flag an author sets to
 * get past the gate.
 */
export function upstreamFixIsValidated(r: UpstreamFixRecord | null | undefined): boolean {
  return r != null && typeof r === 'object' && filled(r.image) && filled(r.howVerified)
}

/**
 * The hand-off that lets a `langflow-regression` issue close before the upstream
 * fix lands (#2619).
 *
 * The rule, agreed with the QA lead: an issue closes when the work that depends
 * on its owner is done. A Langflow regression is fixed by Langflow's engineers,
 * so the owner's part ends when the defect is reported on Jira. What is left --
 * restoring the test once the fix reaches the release branch -- moves to a
 * follow-up issue, which carries neither `daily-failure` nor `bug`, so the time
 * the upstream fix takes is not counted against whoever owns the original.
 *
 * Both halves are required, for the same reason as UpstreamFixRecord: a key with
 * no follow-up drops the restore on the floor, and a follow-up with no key is a
 * hand-off nobody received.
 */
export interface HandoffRecord {
  /** The Jira card the defect was reported on, e.g. `LE-3571`. The key only: this repository is public. */
  jiraKey?: unknown
  /** The follow-up issue that restores the test: `2620`, `#2620` or `Langflow/e2e-qa#41`. */
  followUpIssue?: unknown
}

/**
 * A Langflow Jira key, `LE-` and a number, nothing around it. Only the LE
 * project: it is where Langflow defects are filed, and the only one
 * `normalizeUpstreamTicket` (and so the REGRESSIONS.md gate) recognises, so a key
 * from any other project would pass here and then fail the ledger.
 */
export const JIRA_KEY_RE = /^LE-[1-9]\d*$/

/**
 * The follow-up as `{ number, destination }`, or null when it is not a usable
 * issue reference. A bare number or `#N` is this repository's; `Langflow/e2e-qa#N`
 * is the destination's, where new issues are born from the Etapa 4 cut-over on.
 */
function parseFollowUp(v: unknown): { number: number; destination: boolean } | null {
  if (typeof v === 'number') return Number.isInteger(v) && v > 0 ? { number: v, destination: false } : null
  if (typeof v !== 'string') return null
  const m = /^(Langflow\/e2e-qa)?#?([1-9]\d*)$/.exec(v.trim())
  return m ? { number: Number(m[2]), destination: m[1] !== undefined } : null
}

/**
 * What is wrong with a hand-off record, half by half, or `[]` when it is complete:
 * a well-formed Jira key AND a follow-up issue that is not the issue being closed
 * (closing an issue in favour of itself tracks nothing). `undefined` is "no
 * record" and returns one problem, so callers that only ask "is it recorded?"
 * can use handoffIsRecorded.
 */
export function handoffProblems(r: HandoffRecord | null | undefined, issue: number): string[] {
  if (r == null || typeof r !== 'object') return ['no handoff recorded']
  const problems: string[] = []
  const key = typeof r.jiraKey === 'string' ? r.jiraKey.trim() : ''
  if (!JIRA_KEY_RE.test(key)) {
    problems.push(`handoff.jiraKey ${JSON.stringify(r.jiraKey)} is not a Jira key — write the key alone, e.g. "LE-3571" (no URL, no title)`)
  }
  const followUp = parseFollowUp(r.followUpIssue)
  if (followUp === null) {
    problems.push(`handoff.followUpIssue ${JSON.stringify(r.followUpIssue)} is not an issue reference — write 2620, "#2620" or "Langflow/e2e-qa#41"`)
  } else if (!followUp.destination && followUp.number === issue) {
    problems.push(`handoff.followUpIssue names #${issue} itself — the follow-up is a new issue`)
  }
  return problems
}

/** True only when the hand-off is on record in full (see handoffProblems). */
export function handoffIsRecorded(r: HandoffRecord | null | undefined, issue: number): boolean {
  return handoffProblems(r, issue).length === 0
}

/**
 * The ticket the REGRESSIONS.md gate checks against. A hand-off's Jira key IS
 * the filed ticket, so it stands in when no `upstreamTicket` was declared:
 * otherwise a hand-off that names `LE-3571` could pass the ledger on a
 * `## Candidates` entry ("not filed yet") and the evidence would say both. When
 * both are declared and both are Jira keys, they must be the same card.
 */
export function ledgerTicket(
  upstreamTicket: unknown, handoff: HandoffRecord | null | undefined,
): { ticket?: unknown; problem?: string } {
  const key = handoff != null && typeof handoff === 'object' && typeof handoff.jiraKey === 'string'
    ? handoff.jiraKey.trim() : ''
  const handedOff = JIRA_KEY_RE.test(key)
  if (upstreamTicket === undefined || upstreamTicket === null) {
    return handedOff ? { ticket: key } : {}
  }
  if (handedOff) {
    const { ref } = normalizeUpstreamTicket(upstreamTicket)
    if (ref?.kind === 'jira' && ref.id !== key) {
      return { problem: `evidence.upstreamTicket ${ref.id} and handoff.jiraKey ${key} name different Jira cards — the hand-off is to the card the ledger row cites` }
    }
  }
  return { ticket: upstreamTicket }
}

export function checkPrReadiness(e: {
  branch: string; prBody: string; issue: number; isWave: boolean; labels: string[]
  verdict?: string
  upstreamFixValidated?: UpstreamFixRecord
  handoff?: HandoffRecord
}): string[] {
  const problems: string[] = []
  if (!BRANCH_RE.test(e.branch)) {
    problems.push(`branch "${e.branch}" does not match type/issue-NNN-desc`)
  }
  const closes = new RegExp(`Closes #${e.issue}\\b`).test(e.prBody)
  if (e.verdict === 'langflow-regression') {
    // The verdict inverts the rule, and a validated upstream fix un-inverts it:
    // at that point every clause of the issue's own deliverable is met, so
    // closing is allowed — but never REQUIRED, since waiting for a green
    // scheduled run first is a legitimate call the gate should not overrule.
    // A recorded hand-off lifts it too (#2619): the defect is on Jira and a
    // follow-up owns the restore, so the owner's part is done.
    if (closes && !upstreamFixIsValidated(e.upstreamFixValidated) && !handoffIsRecorded(e.handoff, e.issue)) {
      const halves = e.handoff == null ? [] : handoffProblems(e.handoff, e.issue)
      problems.push(
        `PR body says "Closes #${e.issue}", but a langflow-regression issue closes only `
        + `once the defect is handed off or the upstream fix is validated — record the `
        + `hand-off as handoff: {jiraKey, followUpIssue} (the Jira card key, and the `
        + `follow-up issue that restores the test) in this PR step's evidence or DEBUG's, `
        + `or the validated fix as upstreamFixValidated: {image, howVerified}; otherwise `
        + `reference it without closing it ("Refs #${e.issue}" / "Tracked by #${e.issue}")`
        + (halves.length > 0 ? `. The handoff on record is incomplete: ${halves.join('; ')}` : ''),
      )
    } else if (!closes && !NON_CLOSING_REF_RE(e.issue).test(e.prBody)) {
      problems.push(
        `PR body must reference #${e.issue} without closing it `
        + `("Refs #${e.issue}" / "Tracked by #${e.issue}" / "Part of #${e.issue}")`,
      )
    }
  } else if (!closes) {
    problems.push(`PR body missing "Closes #${e.issue}"`)
  }
  if (e.isWave && !e.labels.includes('roadmap')) {
    problems.push('wave issue without roadmap label')
  }
  return problems
}

// ---------- Regression Ledger ----------

/** Repo-root path of the ledger, so the gate and the CLI never spell it twice. */
export const LEDGER_FILE = 'REGRESSIONS.md'

const LEDGER_HEADING = '## Ledger'
const CANDIDATES_HEADING_RE = /^## Candidates\b/
/**
 * Column index of `Upstream` in the 9-column Ledger schema
 * `[Found, Area/Test, Regression, Severity, Detected by, Upstream, Status, Fixed in, Report]`.
 *
 * Scoping the search to this ONE cell is the load-bearing half, not a tidiness
 * preference: the ledger's `Regression` cells quote neighbouring tickets in
 * prose, and the row added for #1777 says *"`LE-2552`'s sibling symptom"* — so
 * a whole-row substring search would have reported #1759's missing row as
 * present, which is the exact defect this gate exists to catch.
 */
const UPSTREAM_COL = 5

/**
 * A recognised upstream ticket. `kind` decides how a cell is matched: a Jira id
 * is unique on its own, an upstream GitHub number is NOT — this repo writes
 * `#1777` for its own issues and `langflow#14741` for upstream ones, so a bare
 * number must be qualified by the word `langflow` in the same cell.
 */
export interface TicketRef {
  kind: 'jira' | 'langflow'
  id: string
  /** How to write it back to the author. */
  label: string
}

/**
 * Reads the ticket the author declared. A string that carries no recognisable
 * ticket is a PROBLEM, never silently the unticketed path: defaulting a typo to
 * "no ticket yet" would route a filed regression onto the weaker Candidates
 * branch, and #1012's rule says an unreadable input is unknown, not clean.
 */
export function normalizeUpstreamTicket(raw: unknown): { ref?: TicketRef; problem?: string } {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { problem: `evidence.upstreamTicket ${JSON.stringify(raw)} is not a ticket string — omit it entirely when no ticket is filed yet` }
  }
  const s = raw.trim()
  const jira = s.match(/\bLE-(\d+)\b/i)
  if (jira) {
    const id = `LE-${jira[1]}`
    return { ref: { kind: 'jira', id, label: id } }
  }
  const gh = s.match(/langflow-ai\/langflow(?:\/(?:issues|pull)\/|#)(\d+)\b/i)
    ?? s.match(/\blangflow#(\d+)\b/i)
  if (gh) return { ref: { kind: 'langflow', id: gh[1], label: `langflow#${gh[1]}` } }
  return {
    problem: `evidence.upstreamTicket ${JSON.stringify(raw)} is not a recognised upstream ticket — `
      + `write the Jira id ("LE-2552"), the upstream reference ("langflow#14741") or either one's URL. `
      + `A bare "#NNNN" is ambiguous here: this repo writes that for its OWN issues.`,
  }
}

/**
 * Data rows of the markdown table under the first heading `isHeading` accepts,
 * as trimmed cell arrays. `null` means the section is absent — distinct from an
 * empty `[]`, because a missing `## Ledger` must fail closed rather than read as
 * "no rows, nothing to check". Section boundaries and cell splitting mirror
 * `scripts/regressions-summary.ts`, which is the authority on the schema and
 * already forbids a `|` inside any cell.
 */
function tableRows(md: string, isHeading: (line: string) => boolean): string[][] | null {
  const lines = md.split('\n')
  const start = lines.findIndex(l => isHeading(l.trim()))
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) { end = i; break }
  }
  const rows: string[][] = []
  let seenSeparator = false
  for (const line of lines.slice(start + 1, end)) {
    const t = line.trim()
    if (!t.startsWith('|')) continue
    if (/^\|[-\s|]+\|$/.test(t)) { seenSeparator = true; continue }
    if (!seenSeparator) continue
    rows.push(t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim()))
  }
  return rows
}

function cellNamesTicket(cell: string, ref: TicketRef): boolean {
  if (ref.kind === 'jira') return new RegExp(`\\b${ref.id}\\b`, 'i').test(cell)
  return /langflow/i.test(cell) && new RegExp(`\\b${ref.id}\\b`).test(cell)
}

/**
 * Whether a Candidates row is THIS issue's. Matched across the whole row rather
 * than one cell, because the Candidates table has no `Detected by` column and
 * its `Report` cell may legitimately carry only a committed evidence file — the
 * ledger's own header allows either shape. The looser match is the accepted
 * trade on the WEAKER branch (no ticket filed, nothing counted in the
 * indicator); the ticketed branch is cell-scoped.
 */
function rowNamesIssue(cells: string[], issue: number): boolean {
  const row = cells.join(' ')
  return new RegExp(`#${issue}\\b`).test(row) || new RegExp(`/issues/${issue}\\b`).test(row)
}

/**
 * A confirmed `langflow-regression` must not reach a PR without its ledger
 * entry. `REGRESSIONS.md` calls the row *"a mandatory step"* of the resolution
 * and names the pipeline REPORT phase as one of the two places it is owed — but
 * no phase instruction mentioned the file and no gate read the DEBUG verdict for
 * it, and the gap has cost two rows: #1777 (`LE-2598`) went through REPORT,
 * AWAIT_PR_AUTH and PR with no row and was only caught because the user asked,
 * and #1759 (`LE-2552`) has none at all although PR #1768 confirmed the verdict
 * and filed the ticket.
 *
 * Two accepting shapes, which is the ledger's own rule rather than a loosening:
 * a **filed ticket** demands a `## Ledger` row whose `Upstream` cell names it,
 * and a verdict whose ticket is **not filed yet** demands a `## Candidates`
 * entry naming this issue — *"confirmed but not yet ticketed goes under
 * Candidates until a ticket is filed"*. Declaring a ticket and leaving the entry
 * under Candidates is its own problem, reported as a promotion rather than as a
 * missing row, because that is the action owed.
 *
 * Fail-closed on every input it cannot read: an unreadable file, a file with no
 * `## Ledger` section, and a `upstreamTicket` string carrying no recognisable
 * ticket all report rather than pass.
 *
 * Deliberately NOT checked here: the row's severity, status, column count and
 * `area · spec-file` separator. `npm run regressions:check` owns the schema and
 * already fails the PR on all of them — duplicating it would put two sources of
 * truth on the same table, and the one thing that gate cannot see is whether the
 * row exists AT ALL for the verdict this pipeline just confirmed.
 */
export function checkRegressionLedger(e: {
  verdict?: string
  issue: number
  upstreamTicket?: unknown
  ledger: string | null
}): string[] {
  if (e.verdict !== 'langflow-regression') return []
  if (e.ledger === null) {
    return [`could not read ${LEDGER_FILE} — a langflow-regression verdict owes it a row, and this gate must not pass on a file it never read`]
  }
  const { ref, problem } = normalizeUpstreamTicket(e.upstreamTicket)
  if (problem) return [problem]
  const ledgerRows = tableRows(e.ledger, l => l === LEDGER_HEADING)
  if (ledgerRows === null) {
    return [`${LEDGER_FILE} has no "${LEDGER_HEADING}" section — the mandatory row cannot be verified`]
  }
  const candidateEntry = (tableRows(e.ledger, l => CANDIDATES_HEADING_RE.test(l)) ?? [])
    .some(c => rowNamesIssue(c, e.issue))

  if (!ref) {
    if (candidateEntry) return []
    return [
      `verdict is langflow-regression and no upstream ticket is recorded, so ${LEDGER_FILE} needs a `
      + `"## Candidates" entry naming #${e.issue} (promoted to a Ledger row the moment a ticket is filed). `
      + `If the ticket IS filed, declare it instead — --evidence-json '{"upstreamTicket":"LE-####"}' — `
      + `and add the Ledger row.`,
    ]
  }
  if (ledgerRows.some(c => cellNamesTicket(c[UPSTREAM_COL] ?? '', ref))) return []
  return [
    candidateEntry
      ? `${ref.label} is filed, so the ${LEDGER_FILE} "## Candidates" entry for #${e.issue} must be PROMOTED `
        + `to a Ledger row whose Upstream cell names ${ref.label} — a ticketed regression does not stay a `
        + `candidate. Then run "npm run regressions:summary" and commit the table and the generated block together.`
      : `${LEDGER_FILE} has no Ledger row whose Upstream cell names ${ref.label} — adding one is a MANDATORY `
        + `step of a confirmed langflow-regression (#${e.issue}), not a follow-up. Newest row first, exactly 9 `
        + `columns, no "|" inside any cell, "Area / Test" as "area · spec-file", Status Open|Fixed. Then run `
        + `"npm run regressions:summary" and commit the table and the generated block together.`,
  ]
}
