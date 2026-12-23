---
name: data-quality-testing
description: "Data-quality rules run against a database with Great Expectations (Python, uv): suites, a ledger of accepted defects, baselines and C0 outcomes. Use when the project declares data-quality in capabilities and asks to define, run or triage data rules. Scaffold: the engine arrives in Wave 2A."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
  requires_capabilities: [db]
compact_rules: |
  - Opt-in: this skill and `capabilities/data-quality/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `data-quality`. Without it nothing here is delivered, watched or reported.
  - Results never carry data values. Run Great Expectations with `{"result_format": "SUMMARY", "partial_unexpected_count": 0}` (counts and percents only), or `BOOLEAN_ONLY`. `BASIC`, plain `SUMMARY` and `COMPLETE` return the offending values (measured on GX Core 1.25.0); `COMPLETE` is a per-suite opt-in guarded by a test that the rules select only ids, dates and numbers. The adapter also allowlists result keys before writing JUnit or the run record.
  - A DQ run ends in one of the C0 outcomes of `capabilities/_contract/`: PASS is `passed`, a failure within an accepted and unexpired limit is `known`, any other failure is `violation`, and a connection or tool failure is `tool-error` or `incomplete`. An unsupported rule is `unsupported` and never counts as passed.
  - A known defect needs a person: ticket, accepted count, `agreed_by`, `agreed_on` and an expiry of at most 90 days. Growth breaks the build and so does expiry; an entry that now passes is reported stale. The agent never writes `agreed_by`.
  - The connection URL is a variable name (`process.env` or the shell), never a value, and the live DB URL stays out of the EDD staging job: that job runs pull request code and its artifacts are public on a public repository.
  - Rules are measured before they are encoded: a new rule records the population size and the measured violation count at authoring time, and the agent never turns its own inference into a mandatory business rule.
---

# Data-quality testing (scaffold)

A KATA capability for rules that watch data over time: not-null, ranges, referential checks and "unexpected rows" queries, with a ledger of defects the team accepted for a while. It is opt-in and, in this release, a scaffold: the contract exists, the engine does not.

## Status

| Piece | State |
|---|---|
| C0 outcomes, JUnit writer, run-record schema | Delivered in `capabilities/_contract/` |
| GX engine, runner, ledger, self-test | Wave 2A, built from the port map of a working layer |
| `cap` commands and `doctor` rows | Later wave |

Until the engine lands, this skill only fixes the rules above, so nothing built later has to undo a privacy or ledger decision.

## Where it sits

```
workflow skills (sprint-testing, exploratory-testing, regression-testing)
        |  compose
        v
data-quality-testing  --writes-->  capability-run.json + junit.xml  --read by-->  EDD judge, reports
        |
        v
capabilities/data-quality/{core (synced), project (yours)}
```

It is a different job from `db-testing`: that skill checks the effect of one action on one row, this one checks a population on a schedule. Workflow skills mention it only when the project declares it.

## Not here

- Checking a single row after an API or UI action: `db-testing`.
- Load and latency objectives: `performance-testing`.
