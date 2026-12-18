---
name: issue-attention
description: "Issue attention on this repository's GitHub issues: tell the author the issue is being worked, link the PR, close it on merge, keep one status label current. Use when working an open GitHub issue; opening or merging the PR that fixes one; running the weekly unattended issue pass."
license: MIT
compatibility: [claude-code, codex, opencode, pi, antigravity]
complementary_categories: []
metadata:
  kind: workflow
---

# Issue attention

People who open an issue on this repository should never have to wonder whether anyone read it. This skill is the procedure a session follows for each open issue it decides to work: it tells the author on the issue, keeps one `status:*` label current, links the pull request, and closes the loop when the fix merges. Filing an issue against the upstream boilerplate is the other direction and lives in `../agentic-qa-core/references/upstream-feedback.md`.

The repository is the one whose issues you maintain, read from the checkout (`gh repo view --json nameWithOwner -q .nameWithOwner`), never hardcoded. In a consumer project that only files upstream, this skill has nothing to do.

**Standing authorization (owner decision, 2026-12-18).** The session posts the issue comments and sets the status labels on its own, without asking first. That covers comments and labels only. Branches, pushes and merges still follow `git_strategy` in `.agents/project.yaml` through `/git-flow-master` and `edd`.

## Compact Rules

- Comment in English, mention the author as `@<login>`, keep it to one to three lines. The bodies are in `references/comment-templates.md`.
- Redact every comment with `upstream-feedback.md` §3: no Jira keys, no hosts from `.agents/project.yaml`, nothing from `.env` or `.context/PBI/`, no customer data, no internal paths outside the repo, no session labels.
- An issue carries exactly one `status:*` label. Every label change adds the new one and removes the old one in the same `gh issue edit`.
- Post comments and labels without asking (owner decision above). Pushing and merging still follow `git_strategy` and `edd`; this skill never merges.
- The PR body carries `Fixes #<n>`, one line per issue it closes.
- A write is done only when `gh issue view` shows it (Critical Rule #16). The URL a command prints is a receipt, not proof.
- While building or testing this skill, comment on and label no real issue. A dry run prints the commands instead.

## Status labels

| Label | Meaning | Set by step |
|---|---|---|
| `status:triage` | Seen, not yet picked up | the weekly pass, for an issue it will not work this run |
| `status:in-progress` | A session is working on it | Start |
| `status:in-review` | A PR that fixes it is open | PR |
| `status:needs-decision` | Waiting on a decision, not on code | Decision |
| `status:done` | The fix merged | Merge |

Create the family once per repository, before the first label write, with the commands in `references/comment-templates.md` §1. It is idempotent: it creates only the names `gh label list` does not show. Done when `gh label list` shows all five.

## The cycle

Run the steps that apply, in order, for one issue at a time. Read the issue first (`gh issue view <n> --json number,title,author,state,labels,comments`), so you know the author's login, the current label and what was already said.

1. **Start.** Post the start comment: the author's handle, that it is being worked on, the plan in one or two lines. Set `status:in-progress`. Done when the view shows the comment and that label as the only `status:*`.
2. **PR.** Branch, commit and open the PR through `/git-flow-master`, with `Fixes #<n>` in the body. Post the PR comment with the PR link. Set `status:in-review`. Done when the view shows the comment with the link and the label, and `gh pr view <pr> --json closingIssuesReferences` lists the issue.
3. **Decision instead of code.** When the issue needs a product or owner decision before any code, post the decision comment: what is pending, in plain words, with the options when they are known. Set `status:needs-decision`. Escalate the decision itself the way `../agentic-qa-core/references/decision-protocol.md` says; the issue comment informs the author, it does not ask them to decide unless the decision is theirs. Done when the view shows the comment and the label.
4. **Merge.** When the PR merges, post the resolved comment with the merge commit (or the release tag, when one exists). Set `status:done`. `Fixes` closes the issue; when `state` is still `OPEN`, close it with `gh issue close <n> --comment <resolved comment>` instead of posting it twice. Done when the view shows the comment, `status:done` and `state: CLOSED`.

Each step's commands, including the verification read, are in `references/comment-templates.md` §2.

## With nobody at the keyboard (the weekly pass)

A scheduled worker (the Friday routine) runs the whole cycle unattended. Its brief is the approval source for which issues it may fix; the comments and labels need no further approval.

1. List open issues: `gh issue list --state open --json number,title,author,labels,updatedAt`. `bun run issues:weekly-digest` names the ones opened since the last pass.
2. Close the loop first: for every issue in `status:in-review`, check its PR. Merged means step 4. Closed without merge means back to `status:in-progress` with a one-line comment saying so.
3. For each issue with no `status:*` label: work it (steps 1 and 2) when the brief covers that kind of change and the fix fits the run; mark it `status:needs-decision` (step 3) when it needs a decision; otherwise set `status:triage` with the acknowledgement comment from the templates, so the author knows it was read.
4. Skip issues already in `status:needs-decision` unless the decision has since landed on the issue.

The run ends with a report listing, per issue: number, title, the step it ran, the label it set, the comment URL, and the PR URL when there is one. A write that failed verification is listed with the command's output and is not retried in a loop.

## Subagent Dispatch Strategy

This skill dispatches nothing. Every step is a few `gh` calls in the session that owns the issue. The code change behind step 2 belongs to whichever skill owns that change (`/framework-development` for this repo), and that skill dispatches its own work.

## Session close

List the issues touched and their final labels in the session report, per `../agentic-qa-core/references/session-footer-contract.md`. A lesson about this procedure goes to the session's `refinements.md` as a proposal, per `../agentic-qa-core/references/skill-refinement-protocol.md`.

## When it breaks

No `gh` auth, a missing scope or a label write the view does not confirm: stop that issue, report the exact command and its output, and go on with the next one. A wrong step in this skill itself is reported per `../agentic-qa-core/references/upstream-feedback.md`.
