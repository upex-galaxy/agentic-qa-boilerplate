# Code scan (Semgrep or Opengrep)

Both read the same rules and write the same SARIF. The adapter uses `opengrep` when it is on the `PATH`, then `semgrep`; `SEMGREP_BIN` overrides it. CI pins Opengrep because it is one binary. Usage metrics are switched off.

```bash
bun capabilities/security/core/cli.ts code --tools semgrep
```

## Rules

`semgrep.configs` in `project/policy.yaml` lists the rulesets. The default is `project/rules/`: local, offline and small on purpose (dynamic code, shell commands and SQL built from strings, disabled TLS checks, raw HTML).

A registry pack such as `p/owasp-top-ten` also works. It is downloaded on every run and has its own licence, so a person decides to add it.

## Write a rule

- `id` is stable: the ledger and the case ids use it.
- `message` is static text. A metavariable in it (`$X`) copies the matched code into the tool's report. The adapter never reads the interpolated message or the snippet, but a person who runs the tool by hand would see it.
- `severity`: `ERROR` becomes high, `WARNING` medium, `INFO` low. A `security-severity` score wins over both.
- Prove it both ways: one file it catches, one it leaves alone.

## Triage

A match says the pattern is there, not that it can be exploited. Follow the data: does input from outside reach that line? If not, narrow the rule before you accept a risk. A rule that is wrong most of the time gets ignored when it is right.

## Limits

One file at a time: it does not follow data across modules. A file the parser cannot read is counted in the run's limitations.
