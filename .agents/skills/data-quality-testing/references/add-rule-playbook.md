# Adding and triaging rules

## Measure before you write

A rule is a claim about the data. Size it first:

1. Read the schema with `db-testing` (or the DBHub MCP) and write down the population: which rows count.
2. Run an audit (`audit <name>`) that counts the violations of the claim at that moment. Record the number and the date.
3. A rule that fails on arrival is not wrong by itself, but it needs a triage before it enters a suite.
4. The agent never turns its own inference ("this column looks like it should never be null") into a mandatory rule. A source is code, an acceptance criterion or a named person, and it goes in `grounding`.

`Grounding(source="AC PROJ-120", measured=0, on="2026-12-23")` is the record: where the rule came from, how many violations existed that day, and when.

## Steps

1. Component: add a `DataComponent` with `table`, `columns` (named, no personal data) and `population`.
2. Suite: one rule per line with an id (`<SUITE>-R<n>`), `protects` (the purpose, in plain words) and `grounding`.
3. Registry: add the suite to `project/registry.py`, and to a scope in `dq.config.yaml`.
4. Fixtures: add rows to `fixtures/good/` so the rule passes, and `fixtures/bad/<RULE-ID>.sql`, a mutation of the good data that makes this rule fail.
5. Run `selftest`, then regenerate `manifest.json` (`manifest`) and format it.
6. A rule that already fails in the real data goes through `triage`, and only then into the ledger.

## Triage

Before a finding becomes a ticket or a ledger entry, try to prove it wrong:

| Check | Question |
|---|---|
| Population | Does the rule count rows that should be out (cancelled, test, archived)? |
| Dialect and types | Does a text or timezone difference create the violation? |
| Reference date | Is a window measured from a stale or fixed date? |
| Source | Is the defect in the data, or in the rule's reading of it? |
| Scale | Does a smaller copy differ from the environment the team cares about? |

Then label it, with the evidence:

| Label | Means | Next |
|---|---|---|
| `real` | The data violates a rule someone owns | Ticket, then a ledger entry drafted for a person |
| `expected` | The data is right and the rule is wrong | Fix the rule or its population |
| `unknown` | Not enough evidence | Say what is missing, ask the owner, change nothing |

Never put a sampled row, a name or an email in a ticket or a note: counts, dates and shapes.

## Failure-reading method

A red rule is read in this order: which rule id and status (`NEW`, `GROWN`, `EXPIRED`, `RETRIAGED`), the count against the baseline, then the audit that explains it. `ERROR` is a tool problem, not a finding: read the reason (`connection` or `tool`) and fix the access first.
