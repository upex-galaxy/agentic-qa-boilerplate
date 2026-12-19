# Question ledger: research, verify, record and gate a Story's PO/Dev questions

> Cited by: `../SKILL.md` Phase 2 and Phase 3, `./handoff-protocol.md` Step 1b and Step 5.
> Companions: `../../agentic-qa-core/references/decision-protocol.md` §1.1 (admission, graph, per-level
> order) and §6 (where a decision is written), `../../agentic-qa-core/references/question-research.md` (the
> researcher), `../../agentic-qa-core/references/adversarial-verification.md` §6 (the verifier).

A Story's refinement raises questions for the PO and the Dev. This file says how a batch of them is
researched before anyone is asked, how a decided answer is checked before it is applied, where each question
lives with its state, and how open blocking questions keep a Story out of Ready For Dev.

## 1. The flow per Story (Phase 2)

After the Refinement subagent returns the Story's questions:

1. **Admit and order.** Apply `decision-protocol.md` §1.1: drop what changes nothing, follow what the
   record already answers, merge duplicates, split mixed questions, and give each survivor its
   `dependsOn`. A module rule already in the Epic's `module-context.md` is followed and cited, never asked
   (`./refinement-questions.md` rule 5).
2. **Research.** Dispatch one Question Research subagent (`question-research.md`, delegated, 7-component
   briefing) with the admitted batch. Validate its `open-questions.json` as that file's §4 says; a file that
   fails goes back to it.
3. **Verify.** Every `decide` answer that would change an AC, a business rule, the scope or a contract goes
   to one verifier subagent (`adversarial-verification.md` §6). `holds` is applied; `refutes` or `doubt`
   becomes an escalation with the verifier's evidence attached.
4. **Apply and cascade, one graph level at a time** (`decision-protocol.md` §1.1). A `follow` answer and a
   `decide` answer that held are folded into `shift-left-refinement.md` and recorded as resolved (§3). Then
   re-evaluate every question that depends on them: it may now be followed, decided or moot (`settle`).
5. **Escalate what is left, in rounds by graph level.** With a person at the keyboard, the remaining
   questions go to the interview of `../SKILL.md` ("The summary, the interview and the OK"), roots first,
   each with the researcher's proposal as the recommended answer. With nobody at the keyboard they stay
   open in the ledger.

The stop rules of `decision-protocol.md` §4 hold at every step: a basis that needs "probably" or "we
assume" escalates; a person's answer that departs from the proposal on their own inference is escalated
with both readings; anything the proposal did not bring is a separate question.

Who decides is unchanged. The agent resolves what the record settles (`follow`) and technical calls or
low-risk defaults that survive the verifier (`decide`). A product question nobody answered is the PO's: QA
authors no product ruling (`decision-protocol.md` §3.1). The tiers of `question-research.md` already send
those to `escalate`.

## 2. Where the questions live: one living comment per Story

Each Story carries at most one comment headed `## Open Questions`. It is written and rewritten only by
`bun run jira:questions` (read `package.json` for the script); nobody edits it by hand. Every verb but
`list` checks that the comment's visible text still matches what its data block renders: an edit to either
(a PO typing an answer into the comment, a changed value in the data) makes it refuse with exit 4 and
write nothing, and `list` shows the data with a warning. Restore the comment from its history, then record
the change with the script (a PO's answer goes through `answer` or `approve`). The comment shows each question with its stable
ID (`PO-NN` for the PO, `DEV-NN` for the Dev, never reused), its state, its proposal or answer, the basis,
what it depends on and what it applies to, and ends with a machine-readable data block.

A re-refinement updates the same comment: new questions are added with new IDs, answered ones keep their
answer, and nothing is appended as a second dated section.

| Verb | Use |
|---|---|
| `list <KEY> [--json]` | read the ledger; `--json` also prints the comment's `updated` stamp |
| `add <KEY> --for po\|dev --question ... [--proposal] [--basis] [--blocking] [--depends-on] [--applies-to]` | record an escalated question |
| `approve <KEY> <ID> --by <person> [--source <link>]` | the person accepted the proposal as the answer |
| `answer <KEY> <ID> --text ... --by <person> [--source <link>]` | the person gave a different answer |
| `resolve <KEY> <ID> --as followed\|decided --basis ... [--rejected ...] [--answer ...]` | the agent resolved it from the record or a verified technical call; written as resolved by the agent, never as a person's sign-off |
| `settle <KEY> <ID> --from <ID>` | another answer in the batch decided this one |
| `revise <KEY> <ID> ...` | change an open question (wording, proposal, blocking, dependencies) |
| `reopen <KEY> <ID> --reason ...` | send a closed question back to open, its answer kept as the proposal |
| `gate <KEY>` | exit 1 while a blocking question is open |

Rules for the agent:

- Record every admitted question: `add` then `resolve` for what it resolved (`resolve` takes the answer
  from the question's proposal, or from `--answer`), `add` alone for what it escalates. The ledger is the audit trail of what the agent decided and on what basis.
- A question is `--blocking` when an AC cannot be written or tested without its answer.
- `--by` names the person who gave the answer and `--source` links where they gave it (a comment, a
  meeting note). The account that ran the script is recorded on its own from the credentials.
- Pass `--expect-updated <stamp>` from a fresh `list --json` on every write. Exit 3 means someone changed
  the comment in between: read it again and redo the change; never force it.
- Exit codes: 0 done, 1 refused (a rule of the verb, or `gate` with a blocking question open), 2 usage,
  3 changed since your read, 4 the comment was edited by hand or is unreadable.
- Read the comment back after a write through the sync (`bun run jira:sync-issues get <KEY>
  --include-comments`), as Critical Rule #16 asks. The script also re-reads its own write.

## 3. The gate before Ready For Dev

Before the `refined` transition (`./handoff-protocol.md` Step 5), run `bun run jira:questions gate <KEY>`.
A FAIL (exit 1) leaves the Story in Shift-Left QA, with the open blocking questions listed in the handoff
comment and the batch report. Exit 4 also blocks the transition: the ledger cannot be trusted until it is
restored. A Story with no ledger passes.

## 4. Precedent: a rule decided once is asked once

The business record lives in the issue tracker, not in a committed file. A decided rule has one of two
homes, and the research reads both before asking (`decision-protocol.md` §2 source 4):

| Scope of the rule | Home |
|---|---|
| one Story | the Story itself: its refined ACs, the `Clarified Business Rules` of its description, or its Open Questions comment |
| several Stories of the same module, decided by the PO | the Epic's `## Module Context (QA)` section, under `### Product rules` |

Promote a PO answer to the Epic when it governs more than the Story it was asked on. Append one line to
`### Product rules` (create the sub-heading when absent) with the rule as an instruction, where it applies,
and its source (`<STORY-KEY> <ID>`, who answered, the date). The write follows
`../../sprint-testing/references/session-entry-points.md` Step 4: read the section first and add to it,
never overwrite the PO's or anyone's text, then re-sync so `module-context.md` carries it. When the PO later
changes the rule, they edit it in Jira and the next sync brings it down; a session that finds a rule it
believes wrong treats it as a supersession (`decision-protocol.md` §3), not a fresh question.

List every promotion in the batch report.
