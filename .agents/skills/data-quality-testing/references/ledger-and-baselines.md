# Ledger, baselines and alerts

## The ledger of accepted defects

`project/ledger/known-defects.yaml` replaces `skip`. A skipped rule hides the count, and the count is the most useful thing known about a defect. The rule always runs.

```yaml
- rule: BOOKINGS-R3
  fingerprint: sha256:<copied from manifest.json>
  accepted: 12
  ticket: PROJ-245
  agreed_by: <a person, not a team>
  agreed_on: 2026-12-23
  expires: 2027-03-23
  note: Legacy imports, fix planned
```

| Rule | Why |
|---|---|
| Every key is required and unknown keys are refused | An entry without a ticket is a mute |
| `agreed_by` names a person (`team`, `qa`, `tbd`, `pending` fail) | "Who said this was fine" needs an answer |
| `expires` is after `agreed_on` and at most 90 days later | A renewal is a fresh agreement on a fresh date |
| The accepted count only goes down | `ledger check --base <old file>` fails when it grows without a newer `agreed_on` |
| An entry for a rule that no longer exists is a problem | Remove it |
| An entry whose rule changed (fingerprint differs) is `RETRIAGED` | A real change invalidates the acceptance |
| A passing rule that still has an entry is `STALE` | Someone removes the entry |

The fingerprint covers the rule kind, its parameters, the table and the population, with whitespace, comments and letter case normalised outside string literals. A cosmetic edit changes nothing; a real edit does. The note is published with the summary: counts, dates and shapes only, never a sampled row.

An agent may draft an entry. It never fills `agreed_by`, and it takes the accepted count from a run on the environment the team decided on, not a smaller copy.

## Baselines

After a run on the default branch, `state push` commits `state/<env>-<scope>.json` to the orphan branch `dq-state`. The job that reads the database cannot write the repository, and the job that writes it has no database credential. A suite that errored keeps its previous state, marked `carriedFrom`. A run with a fixed reference date records nothing. A public repository makes `dq-state` public: it holds rule ids and counts only, so a project whose counts are sensitive keeps its repository private.

## The diff

It compares a run with the baseline of the same env and scope and reads files only.

| Kind | Alerts | Meaning |
|---|---|---|
| `NEW` | Yes, unless the defect is accepted | Failing now, not failing in the baseline |
| `GROWN` | Yes | More rows than in the baseline |
| `EXPIRED` | Yes | Acceptance lapsed, count still shown |
| `RETRIAGED` | Yes | The rule changed since it was accepted |
| `SHRUNK`, `RESOLVED`, `STALE` | No | Better, or an entry to remove |
| `SUITE_ADDED`, `SUITE_REMOVED` | No | The set of suites changed |

## Silence means "checked, nothing new"

| Situation | Level |
|---|---|
| Ran, baseline compared, nothing new | `quiet` |
| New, grown or expired defect | `alert` |
| First run, no baseline | `notice` |
| Baseline unreadable, or a suite errored | `fault` |
| No run arrived when one was due | `fault`, raised by `freshness`, a reader outside the run |

`alert` always writes `alert.json` with `"checked": true`, so a missing file means "not checked". `alert.md` exists only when the level is not `quiet`.
