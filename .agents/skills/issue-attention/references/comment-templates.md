# Issue attention: commands and comment bodies

> Cited by: `../SKILL.md`. Every `<...>` is filled per issue. Write the body to a file under the session's scratch directory and pass it with `--body-file`, so quotes and backticks survive the shell.

## 1 · The status label family (once per repository)

```bash
REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
have=$(gh label list --repo "$REPO" --limit 200 --json name -q '.[].name')
create() { grep -qx "$1" <<<"$have" || gh label create "$1" --repo "$REPO" --color "$2" --description "$3"; }
create status:triage          ededed "Seen, not yet picked up"
create status:in-progress     1d76db "A session is working on it"
create status:in-review       5319e7 "A PR that fixes it is open"
create status:needs-decision  fbca04 "Waiting on a decision, not on code"
create status:done            0e8a16 "The fix merged"
gh label list --repo "$REPO" --search status: --json name -q '.[].name'
```

The last line is the verification: all five names print.

## 2 · One step: comment, label, verify

```bash
gh issue comment <n> --repo "$REPO" --body-file <body.md>
gh issue edit <n> --repo "$REPO" --add-label <new> --remove-label <the other four status labels>
gh issue view <n> --repo "$REPO" --json state,labels,comments \
  -q '{state, labels: [.labels[].name], last: .comments[-1].body}'
```

Never list the new label under `--remove-label` as well: a label in both lists can end up removed. The view must show the new label as the only `status:*` and the body you posted as the last comment. A dry run (building or testing this skill) prints these commands and runs none of them.

## 3 · Comment bodies

Each body is English, one to three lines, and mentions the author. Redact per `../../agentic-qa-core/references/upstream-feedback.md` §3 before posting.

**Start (`status:in-progress`)**

```
Hi @<author>, thanks for opening this. I'm working on it now.
Plan: <one or two lines on the fix>.
```

**Acknowledged, not worked this run (`status:triage`)**

```
Hi @<author>, thanks for opening this. It's read and queued; I'll update this issue when work starts.
```

**PR opened (`status:in-review`)**

```
@<author> the fix is up for review in <PR URL>. This issue closes when it merges.
```

**PR closed without merge (back to `status:in-progress`)**

```
@<author> that PR was closed without merging; still working on this, a new PR will follow.
```

**Decision pending (`status:needs-decision`)**

```
@<author> this needs a decision before any code: <what is pending, in plain words>.
Options on the table: <A>, <B>. I'll update here once it's decided.
```

**Resolved (`status:done`)**

```
@<author> this is resolved in <merge commit SHA or release tag> (<PR URL>). Thanks for reporting it.
```
