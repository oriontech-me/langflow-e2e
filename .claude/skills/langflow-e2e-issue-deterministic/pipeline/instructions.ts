import type { PipelineState } from './types.ts'

const CLI = 'npx tsx .claude/skills/langflow-e2e-issue-deterministic/pipeline/cli.ts'

export function instructionFor(s: PipelineState): string {
  const n = s.issue
  const done = (step: string, ev = '{}') =>
    `When done: ${CLI} complete ${n} ${step} --evidence-json '${ev}'`

  switch (s.phase) {
    case 'INTAKE':
      return [
        `Issue #${n} loaded: "${s.issueData?.title}" (milestone: ${s.issueData?.milestone ?? 'none'}, body format ${s.issueData?.bodyFormat}).`,
        `Restate to the user in PT-BR what the issue asks. Do not touch code.`,
        done('INTAKE', '{"restated":true}'),
      ].join('\n')

    case 'CLASSIFY':
      return [
        s.type
          ? `Heuristic classification: ${s.type} (${s.classification?.justification}). Confirm it with the user.`
          : `No heuristic matched. Classify the issue yourself using the 6-type table in the langflow-e2e-issues skill and record a justification.`,
        s.type
          ? `If the heuristic is WRONG, do NOT confirm it — complete with {"type":"<correct type>","justification":"<why>"} instead; that overrides it and is recorded as such.`
          : '',
        done('CLASSIFY', s.type ? '{"confirmed":true}' : '{"type":"<type>","justification":"<why>"}'),
      ].filter(Boolean).join('\n')

    case 'SPECIFY': {
      if (s.type === 'file-watcher') {
        return [
          `Read the issue's listed upstream commits. Enumerate the affected spec files from its --grep table — no new spec doc needed for this type.`,
          done('SPECIFY', '{"affectedSpecs":["tests/..."],"userConfirmed":true}'),
        ].join('\n')
      }
      const common = [
        `Invoke the langflow-e2e skill (Skill tool) — it owns the SDD workflow and authoring conventions.`,
        `Grep its references/authoring-conventions.md for any mechanism before hand-rolling it.`,
      ]
      if (s.type === 'validate-promote') {
        return [
          `Locate the EXISTING spec/test this issue promotes. Audit force-failability BEFORE trusting any green baseline (dead assertions, if-visible guards, silent early returns — hardening is in scope).`,
          `Author a spec doc only if missing.`,
          ...common,
          done('SPECIFY', '{"specDoc":"docs/<path>.md","userConfirmed":true,"existingSpec":"tests/<path>.spec.ts"}'),
        ].join('\n')
      }
      return [
        `Author the spec doc under docs/ mirroring the test path. Body format ${s.issueData?.bodyFormat}: map its fields per the langflow-e2e-issues field tables.`,
        `Format-A issues are thin: derive a CONCRETE Validation criterion (a distinctive observable) yourself and confirm it with the user — never ship the issue's vagueness.`,
        ...common,
        `Do NOT create or edit any .spec.ts yet — the pipeline blocks IMPLEMENT until this step completes.`,
        done('SPECIFY', '{"specDoc":"docs/<path>.md","userConfirmed":true}'),
      ].join('\n')
    }

    case 'PLAN':
      return [
        `Plan the test design: POM/helper reuse, tags (≥1 cross-cutting + ≥1 functional), fixtures import from tests/fixtures/fixtures.ts, live-testid scouting via playwright-cli (never invent selectors).`,
        `Agent/provider specs: run collect-models first, set model strategy in .env, plan --workers=1 runs; read the area-local CLAUDE.md.`,
        done('PLAN', '{"design":"<one-paragraph summary>"}'),
      ].join('\n')

    case 'DEBUG':
      return [
        `Root-cause before fixing. Invoke superpowers:systematic-debugging.`,
        `Read the failing run's own artifact FIRST — it names the killer: ${CLI} artifacts ${n} --run <workflow-run-id> [--filter "<test title>"] (per-attempt status/duration/error).`,
        `Flake issue? Measure the PRE-fix rate before changing anything: ${CLI} repro-run ${n} --spec <path> [--grep "<title>"] --runs 10. VALIDATE's clean burst is NOT evidence on its own — at an 8%/run flake, 3 green runs is the expected outcome of doing nothing.`,
        `Decide the verdict with evidence per the langflow-e2e-issues taxonomy: test-defect | langflow-regression | product-changed | transient-saturation | cross-worker-wiper | stale-confirmed-bug.`,
        `ONE VERDICT PER SYMPTOM ROW: an issue's table can list failures with different causes (#1060's second row was another issue's auto_login timeout). Give each row its own entry; a row that belongs elsewhere carries ownedBy:"#NNNN" and must be referenced in the PR body.`,
        `Any verdict other than test-defect: STOP and present evidence to the user; their decision goes in evidence.decision.`,
        `A langflow-regression verdict OWES REGRESSIONS.md an entry — mandatory, not a follow-up. Ticket filed ⇒ a "## Ledger" row whose Upstream cell names it; not filed yet ⇒ a "## Candidates" entry naming #${n}. Record the ticket in evidence.upstreamTicket ("LE-####" or "langflow#NNNNN") as soon as it exists; the PR gate verifies the entry against it.`,
        `A langflow-regression issue CLOSES ON THE HAND-OFF (#2619): once the defect is on Jira and a follow-up issue (labels follow-up + area, naming each test as backticked spec:line) owns restoring the test, record evidence.handoff {"jiraKey":"LE-####","followUpIssue":"#NNNN"} — here or in the PR step, whichever comes first. The key only: no card title or contents (public repo). The fix PR then swaps test.fixme for test.fail() citing the follow-up, and may say "Closes #${n}".`,
        done('DEBUG', '{"verdict":"<verdict>","summary":"<root cause>","symptoms":[{"row":"<spec.ts:line>","verdict":"<verdict>","ownedBy":"#NNNN (only if another issue owns it)"}],"decision":"<required unless test-defect>","mechanismProof":"<only if the baseline never reproduced>","upstreamTicket":"<LE-#### | langflow#NNNNN — only under a langflow-regression verdict, once filed>","handoff":{"jiraKey":"<LE-####>","followUpIssue":"<#NNNN — only once the follow-up exists>"}}'),
      ].join('\n')

    case 'IMPLEMENT':
      return [
        `Implement per the confirmed spec doc. New helper/POM as real code → invoke superpowers:test-driven-development.`,
        `Known limitations (e.g. local --trace=on hangs on template-family specs): see the langflow-e2e-issues skill — don't rediscover them.`,
        done('IMPLEMENT', '{"files":["tests/<path>.spec.ts"]}'),
      ].join('\n')

    case 'VALIDATE':
      return [
        `Mechanical validation ran (see status above): nightly check, --retries=0 burst parsed from JSON stats, typecheck, lint, backend-error scan, QA-CHECKLIST diff rules, quarantine-lift check.`,
        `Runs whose every failure carries an environment signature (auto_login timeout, socket hang up, connection refused) are recorded as VOID and re-run — they are not spec verdicts. Repeated voids stop the phase naming the instance, not the spec: restart it and run next again.`,
        `If this issue quarantined a test, the gate requires the lift: no test.fixme left in the touched specs, and @stable back on the quarantined titles when the issue asks for it.`,
        `Fix whatever is red and re-run ${CLI} next ${n}. Update the QA-CHECKLIST bullet (bullets only — generated blocks are enforced).`,
        `Extra targets beyond the git diff: ${CLI} next ${n} --spec <path> or --grep <pattern>.`,
        done('VALIDATE'),
      ].join('\n')

    case 'FORCE_FAIL':
      return [
        `Force-fail every test() in the touched spec files (list in status). For each: add a mutation WITH the marker comment "// FF-MUTATION", then run:`,
        `${CLI} ff-run ${n} --file <spec> --test "<exact title>" --mutation "<what you changed>"`,
        `The title is the RUNTIME one Playwright reports — escapes resolved, so a source \\\\n is passed as \\n — exactly as the FF coverage note lists it. A title built with \${} cannot be force-failed at all: give that test a literal title. The command runs playwright --grep on that title and only records the entry if it FAILS. Serial files: mutate one test at a time. Then revert all mutations; the gate verifies no FF-MUTATION marker remains and requires a final green run PER FILE (next runs them).`,
        `MULTI-INSTANCE issues: when the touched files need DIFFERENT Langflow configurations (a lane variant, an enterprise/governance matrix, a fail-closed row), do NOT run them all against one instance. Point PLAYWRIGHT_BASE_URL at the container one file needs and run "${CLI} next ${n} --spec <that file>"; the green run is banked per file and the phase closes when every touched spec has its own. A run that executes ZERO tests is refused, not counted — set the lane flag (PW_SERVING_IDENTITY / PW_ENTERPRISE / PW_DESTRUCTIVE) rather than dropping it to make the run green.`,
        done('FORCE_FAIL'),
      ].join('\n')

    case 'REPORT': {
      const verdict = (s.steps.DEBUG?.evidence as { verdict?: string } | undefined)?.verdict
      const lines = [
        `Write the PT-BR report: (1) what the issue is about; (2) what was done, with real output and resolved nightly; (3) the REQUIRED per-test table (skeleton in status — fill "O que faz" / "O que valida" with concrete observables) + one FF: line per mutation; (4) end with the manual --debug run command.`,
      ]
      if (verdict === 'langflow-regression') {
        lines.push(`langflow-regression: REGRESSIONS.md names THIS phase as an owner of the mandatory row — write it now, not after the PR. Ticket filed ⇒ a "## Ledger" row (newest first, exactly 9 columns, no "|" inside any cell, "Area / Test" as "area · spec-file", Status Open|Fixed), then "npm run regressions:summary" and commit the table WITH the generated block. Not filed yet ⇒ a "## Candidates" entry naming #${n} (not counted in the indicator, promoted the moment a ticket exists). The PR gate refuses to close without one.`)
      }
      if (s.type === 'file-watcher') {
        lines.push(`File-watcher: no drift ⇒ close the issue with an evidence comment (the pipeline fast-exits to DONE, no PR); drift fixed ⇒ continue to PR authorization as usual.`)
      }
      lines.push(done('REPORT', '{"reported":true}'))
      return lines.join('\n')
    }

    case 'AWAIT_PR_AUTH':
      return [
        `Report is delivered. WAIT. Do NOT run gh pr create, commit, or push.`,
        `Only when the user explicitly authorizes ("abre o PR" or similar), run:`,
        `${CLI} authorize-pr ${n} --quote "<their exact words>"`,
      ].join('\n')

    case 'PR':
      return [
        `Authorized. Follow langflow-e2e/references/pr-guide.md: branch type/issue-NNN-desc, Conventional-Commit title with (#${n}), body with "Closes #${n}" + the correct template + the REAL Validation block.`,
        `The complete gate fetches the REAL PR body via "gh pr view" and verifies branch name, Closes line, and roadmap label mechanically against it.`,
        `It also checks BRANCH PURITY (git diff origin/main..HEAD must carry only the files this pipeline touched — rebasing onto a local main that another session committed to absorbs their work) and the CI verdict.`,
        `Under a langflow-regression verdict it additionally requires the REGRESSIONS.md entry: a Ledger row whose Upstream cell names the ticket, or a Candidates entry naming #${n} when none is filed. The ticket is read from evidence.upstreamTicket here, falling back to what DEBUG recorded — pass it here if it was filed after that phase closed.`,
        `"Closes #${n}" under a langflow-regression verdict needs the hand-off on record (#2619): evidence.handoff {jiraKey, followUpIssue}, here or from DEBUG. Without it, reference the issue without closing it ("Refs #${n}"). The hand-off's key also stands in as the ledger ticket.`,
        `Wait for the checks. All green → ciVerdict "green". Red for a cause outside this PR → comment on the PR naming the cause, the evidence that it is ambient and why merging is still right, then pass ciVerdict "ambient-red" with that comment's URL.`,
        `Post-merge: verify the issue actually closed (edited-Fixes GitHub quirk) and delete the branch.`,
        done('PR', '{"prUrl":"<url>","ciVerdict":"green|ambient-red","justificationCommentUrl":"<required when ambient-red>","upstreamTicket":"<LE-#### | langflow#NNNNN — only if the ticket was filed after DEBUG closed>","handoff":{"jiraKey":"<LE-####>","followUpIssue":"<#NNNN>"}}'),
      ].join('\n')

    case 'DISPATCH':
      return [
        `This is a triage dispatcher, not a fix — CONTRIBUTING § Triage protocol governs and outranks this skill. Shallow & descriptive: open one dedicated issue per problem in order hard-failure → flake → skip, dedup against open issues, and do NOT fix anything on this branch.`,
        `The hard-failure / recurrent-flake / transient / wiper labels here are routing buckets noted DESCRIPTIVELY — never closing verdicts. The verdict + evidence framework runs on the dedicated issues (DEBUG phase), not here. If the mass-failure guard tripped, add one descriptive call — was the day environmental? — and only if NOT, remove @stable manually from the real hard failures.`,
        done('DISPATCH', '{"createdIssues":["#NNN"]}'),
      ].join('\n')

    case 'DONE': return `Pipeline for #${n} is DONE.`
    case 'DISPATCHED': return `Triage #${n} dispatched — work the created issues separately.`
    case 'ABORTED': return `Pipeline for #${n} was aborted: ${s.abortReason}`
    default: return `No instruction for phase ${s.phase}.`
  }
}
