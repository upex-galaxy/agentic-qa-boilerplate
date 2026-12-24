# Leaked credentials and vulnerable dependencies

```bash
bun capabilities/security/core/cli.ts code --tools gitleaks,osv-scanner
```

## Gitleaks

- In a Git repository it reads the **commit history**, so a credential deleted last year is still found. Uncommitted changes are not scanned. In CI, check out with `fetch-depth: 0`; a shallow clone is named in the limitations.
- Outside a repository it reads the folder.
- Every match is `critical`. It runs with `--redact=100`, and the adapter keeps only the rule, the file and the line.

When a match is real:

1. Do not open the file to show the value, and do not paste it anywhere.
2. Tell the person which file and line. They rotate the credential first: removing the line does not remove it from history or from clones.
3. Then the code reads the value from the environment by name.

When it is a fixture, a person accepts it in the ledger, with a `path`. A project `.gitleaks.toml` also works for a whole class of false positives, and it is reviewed like code.

## OSV-Scanner

- It reads lockfiles (`bun.lock`, `package-lock.json`, `uv.lock` and others) and asks the public OSV database. Package names and versions leave the machine; code does not.
- Severity comes from the CVSS score. An advisory without one is reported as medium and counted in the limitations. A malware report is always critical.
- No lockfile is `unsupported`, not a pass.

Triage by reach: is the package in production or only in the build, and does the project call the vulnerable part? Upgrade first. Accept only when there is no fixed version or the upgrade needs its own ticket.
