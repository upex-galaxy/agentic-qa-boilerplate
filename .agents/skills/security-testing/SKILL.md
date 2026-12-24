---
name: security-testing
description: "Security testing of a system the project owns: built-in HTTP and API checks, Semgrep or Opengrep, Gitleaks, OSV-Scanner, ZAP and Nuclei, with SARIF and C0 results. Use when the project declares security in capabilities and asks for a security scan, OWASP checks, leaked credentials, vulnerable dependencies or an access-control sweep. Not for one endpoint's functional 401/403 test (api-testing)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
compact_rules: |
  - Opt-in: this skill and `capabilities/security/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `security`.
  - Only scan what the project owns. Every run goes through `bun capabilities/security/core/cli.ts`, whose guard refuses an unlisted target, a remote host without `authorized: true`, `authorized_by` and `authorized_on`, and any known third-party host. Never call ZAP, Nuclei or curl loops on a host directly, never add a URL override, and never fill `authorized`, `authorized_by`, `allow_active` or `allow_production` yourself: that is a person's decision.
  - Passive is the default: only GET, HEAD, OPTIONS and TRACE. `--active` may change or delete data, needs `allow_active: true` on the target too, and never runs against production. ZAP calls every operation of an OpenAPI document, so that scan is active.
  - A secret never leaves the scanner. Report the rule, the file and line and the fingerprint. Never open the file to quote the value, never paste a scanner's raw report, and treat a real leaked credential as burned: a person rotates it.
  - A scanner result is an alert, not a confirmed defect (`triage.state: alert`). Reproduce or reason it through before filing a bug, and say which alerts were not reviewed.
  - Outcomes follow C0: a finding at or above `fail_on` is `violation`; an accepted, unexpired one is `known`; a crash or an unreachable target is `tool-error`; a wrong path or a 5xx is `incomplete`; a missing tool is `unsupported`, red under `--strict` and in CI. A run where nothing ran is red.
  - Accepting a risk is a person's decision: ticket, count, `agreed_by`, `agreed_on` and an expiry within 90 days, in `project/policy.yaml`. The agent drafts the entry and leaves `agreed_by` empty. Never lower `fail_on` or widen `exclude` to turn a run green.
  - No finding is not proof of security. The report names what ran, what was skipped and the limitations of the record.
---

# Security testing

A KATA capability that looks for security flaws in a system the project owns, in its code and in its dependencies. It is opt-in. The built-in HTTP engine needs only Bun, so the first run works with no scanner and no Docker.

## Pick the engine

| Question | Command | Engines | Reference |
|---|---|---|---|
| Does the running app answer safely? | `http --target <name>` | built-in | `references/api-owasp-kata.md` |
| Is the code written safely? | `code --tools semgrep` | Opengrep or Semgrep | `references/sast-semgrep.md` |
| Did a credential get committed? Is a dependency vulnerable? | `code --tools gitleaks,osv-scanner` | Gitleaks, OSV-Scanner | `references/secrets-sca.md` |
| What does a crawler find on the running app? | `dast --target <name>` | ZAP, Nuclei | `references/dast-zap-nuclei.md` |

Every command is `bun capabilities/security/core/cli.ts <command>`. `code` with no `--tools` runs the engines `project/policy.yaml` enables. CI, SARIF and GitHub code scanning: `references/ci-and-sarif.md`.

## First run

```bash
bun capabilities/security/selftest/serve.ts vulnerable 3000    # a broken server on localhost, in its own terminal
bun capabilities/security/core/cli.ts http --target local      # red: it lists what is wrong
bun capabilities/security/core/cli.ts doctor                   # which scanners this machine has
```

Then point `local` in `project/targets.yaml` at the project's own app and declare its `protected_paths`. Without them the access-control check is `incomplete`, not green.

## Workflow

1. **Scope.** Name the surface and the risk with the person. Read `project/targets.yaml` and run `check --target <name>`. A refusal ends the run: report the reason and propose the entry a person must approve.
2. **Run** the smallest engine that answers the question. Passive first.
3. **Triage** each `violation`: real, false positive or accepted for now. Rank by what an attacker gains here, not only by the tool's severity.
4. **Report** in this order: confirmed flaws, alerts not yet reviewed, what was not covered. File bugs through the composing skill (`sprint-testing` or `exploratory-testing`).
5. **Keep it.** A confirmed flaw gets a check: an ATC in `project/checks/` or a rule in `project/rules/`.

## Safety

| The guard refuses | Until |
|---|---|
| a target missing from `targets.yaml` | someone adds it |
| any host that is not loopback | a person sets `authorized: true`, `authorized_by`, `authorized_on` |
| production | the entry also sets `allow_production: true` (passive only, always) |
| active checks | the target sets `allow_active: true` and the run passes `--active` |
| a known third party (`github.com`, `google.com`, a platform's own domain) | never |

The HTTP engine stays on the target's host: it follows no redirect and rejects a path that leaves the origin. Scanner reports go to a temporary folder that is deleted, and the run aborts before writing when a result still holds a credential shape.

## What lives where

| Path | Role |
|---|---|
| `manifest.json` | engines with their tested versions, and the shipped checks |
| `core/guard.ts`, `core/policy.ts`, `core/redact.ts` | where a run may go, what fails it, what never leaves it |
| `core/http-checks.ts`, `core/http-probe.ts`, `core/atc.ts` | the built-in engine |
| `core/runners.ts`, `core/sarif.ts`, `core/results.ts` | scanners, SARIF 2.1.0 and C0 |
| `project/targets.yaml`, `project/policy.yaml` | the project's targets, thresholds and accepted risks |
| `project/checks/`, `project/rules/`, `project/nuclei/` | the project's own ATCs, Semgrep rules and Nuclei templates |
| `selftest/` | a broken server and a clean one; `bun test capabilities/security` |

## Not here

- One endpoint's status-code matrix or an RLS probe for a ticket: `api-testing` and `db-testing`.
- Authorization between two real users: a KATA test in `test-automation`. This engine only knows "no session" and "a made-up token".
- Load: `performance-testing`.
- Penetration testing. These checks find common flaws; a specialist finds the rest.
