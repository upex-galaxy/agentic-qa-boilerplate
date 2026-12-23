---
name: data-quality-testing
description: "Data-quality rules that watch a database over time with Great Expectations (Python, uv): config-driven suites, a ledger of accepted defects, baselines and C0 outcomes. Use when the project declares data-quality in capabilities and asks to run, add, triage or report data rules. Not for checking one row after an action (db-testing)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
  requires_capabilities: [db]
compact_rules: |
  - Opt-in: this skill and `capabilities/data-quality/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `data-quality`. Without it nothing here is delivered, watched or reported.
  - The one question is "is anything new or growing?". A suite ends in `PASS` (every rule holds), `KNOWN` (fails only on accepted defects, at or under the accepted count, none expired), `FAIL` (a defect is new, grown, expired or its rule changed) or `ERROR` (it did not run). The run exits with the worst: 0, 0, 1, 2.
  - Results never carry data values. Run Great Expectations with `{"result_format": "SUMMARY", "partial_unexpected_count": 0}` (counts and percents only). `BASIC`, plain `SUMMARY` and `COMPLETE` return the offending values (measured on GX Core 1.25.0). The adapter also allowlists numeric result keys, and an exception message is never copied into a file. Queries name their columns: `SELECT *` is refused.
  - Outcomes follow C0 (`capabilities/_contract/`): PASS is `passed`, a failure inside an accepted and unexpired limit is `known`, any other failure is `violation`, and a connection or tool failure is `tool-error`. A rule the dialect cannot run is `unsupported`, never `passed`. A dead connection is an error, never a green suite.
  - A known defect needs a person: ticket, accepted count, `agreed_by`, `agreed_on` and an expiry at most 90 days after it. The accepted count only goes down, growth and expiry fail the suite, and an entry for a rule that now passes is reported `STALE`. The agent drafts an entry and never fills `agreed_by`.
  - Every rule has a stable id (`BOOKINGS-R1`), a purpose (`protects`), a `grounding` (source, measured count, date) and a bad fixture that proves it can fail. A rule is measured before it is written, and the agent never turns its own inference into a mandatory business rule.
  - The connection URL is a variable name (`STAGING_DQ_DATABASE_URL`), never a value, owned by a role with `SELECT` on named tables only. The live DB URL stays out of the EDD staging job: that job runs pull request code and its artifacts are public on a public repository.
  - Silence means "checked, nothing new", never "could not check": a run that errored, a baseline that cannot be read and a run that never arrived are faults, and the first run is a notice.
---

# Data-quality testing

A KATA capability for rules that watch data over time: not-null, ranges, referential checks, freshness and "unexpected rows" queries, with a ledger of defects the team accepted for a while. Real data is never fully clean, so a suite that is red every day gets ignored and one that skips known problems hides their growth. This layer reports what is new or getting worse.

It is opt-in. The engine is Python under `capabilities/data-quality/`; `bun capabilities/data-quality/cli.ts <command>` runs it through `uv` and writes the C0 `junit.xml` next to `capability-run.json`.

## Where it sits

```
workflow skills (sprint-testing, regression-testing)  --compose-->  data-quality-testing
data-quality-testing --writes--> capability-run.json + junit.xml --read by--> EDD judge, reports
capabilities/data-quality/{core (synced), project (yours), fixtures}
```

| KATA | Data quality |
|---|---|
| Component | `DataComponent`: owns the table and the population filter, so a suite never repeats it |
| Action | A rule builder (`has_rows`, `not_null`, `between`, `unique_pair`, `referential_holds`, `fresh_within`, `rows_violating`) |
| Test case | One rule with a stable id. It has the discipline of an ATC, not the `@atc` decorator |
| Fixture | Source, ledger, baseline store, notifier: injected from `dq.config.yaml` |

## Modes

| Mode | Use it to | Steps |
|---|---|---|
| `run` | Run a scope and read the verdict | `doctor`, then `selftest`, then `run --scope <s> --env <e>`, then read the summary and the alert gate |
| `add-rule` | Add a table or a rule | Measure, write the component and rule with grounding, add the bad fixture, `selftest`, regenerate the manifest |
| `triage` | Decide what a red rule means | Try to prove the finding wrong, label it `real`, `expected` or `unknown`, draft a ledger entry for a person |
| `report` | Say what changed | `summary`, `diff` and `alert` read files only, never the database |

Commands (all through `bun capabilities/data-quality/cli.ts`): `doctor`, `selftest`, `run`, `diff`, `summary`, `alert`, `freshness`, `state write|push`, `ledger check`, `manifest [--check]`, `audit <name>`, `plan`. Add `--strict` to `run` or `selftest` to make `unsupported` red.

## Rules of the road

1. Run `selftest` before a real run and after any rule edit: it proves every rule passes on good data and fails on its bad fixture, and that a dead connection is `tool-error`.
2. An unknown suite or scope is an error that lists the real names.
3. One broken suite never stops the next; the run exits with the worst verdict.
4. The agent proposes a rule or a ledger entry; a named person approves it.
5. Domain facts (which tables matter, what a status means) belong in the project's context skill, not here.

## References

| Read | When |
|---|---|
| `references/engine.md` | Layout, config, commands, verdicts, exit codes |
| `references/ledger-and-baselines.md` | Ledger schema, fingerprints, statuses, diff, alert gate, state branch |
| `references/privacy-and-access.md` | Result formats, adapter allowlist, audits, database role and URL |
| `references/add-rule-playbook.md` | Measuring a rule, grounding, bad fixtures, triage labels |
| `references/ci-and-operations.md` | The workflow, secrets, baselines, freshness, opt-in switches |

## Not here

- Checking one row after an API or UI action: `db-testing`.
- Load and latency objectives: `performance-testing`.
- Functional API checks: `api-testing`.
