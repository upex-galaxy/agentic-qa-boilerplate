# CI, results and SARIF

## Files of a run

| File | Reader |
|---|---|
| `junit.xml` | the evidence gate and any CI |
| `capability-run.json` | contract C0: cases, coverage, authorization and limitations |
| `findings.sarif` | SARIF 2.1.0: editors and code scanning |

The default folder is `reports/security/<run>/`; `--out` changes it. All three are redacted, and native scanner reports are not kept.

## Cases

- HTTP: one per ATC, by its test key.
- Scanners: `SEC-<engine>-scan` says the scan ran, and `SEC-<engine>-<rule>` appears for each rule that fails the run or is accepted.

Exit codes: `0` green, `1` red, `2` refused by the guard, `64` wrong usage. In CI the run is strict: a tool that is missing turns it red.

## The workflow

`capability-security.yml` installs the pinned scanners, runs `doctor`, then the self-test with real tools against a broken fixture and a clean one. It runs on a push that touches the capability. A person can dispatch it with `scan_repository` to scan the repository itself.

## Gate a project

Add a `test-run` check to the `evidence:` contract whose command writes `{out}/junit.xml`:

```yaml
- id: security-code
  kind: test-run
  tool: bun
  envs: [local]
  min_depth: standard
  cmd: bun capabilities/security/core/cli.ts code --out {out}
  paths: ['src/**', 'bun.lock']
```

Start with a scan nobody gates on, triage it, then turn the gate on. A gate that is red on its first day gets switched off.

## GitHub code scanning

A project that wants findings in the Security tab uploads the SARIF in its own workflow, with `permissions: security-events: write`:

```yaml
- uses: github/codeql-action/upload-sarif@<pinned sha>
  if: always()
  with:
    sarif_file: reports/security/code/findings.sarif
```

Code scanning needs a file for every result, so an HTTP finding points at `project/targets.yaml` and names the URL in its text. An accepted risk is written as suppressed. The shipped workflow does not upload: its findings come from fixtures.

On a public repository artifacts are public. They hold no secret, but they do list open flaws: use a private repository or do not upload them.
