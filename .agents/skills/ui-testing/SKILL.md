---
name: ui-testing
description: "UI leg of the Triforce: drive and verify the web app with playwright-cli, per role and per ticket, with edge cases, DevTools observation and evidence capture. Use when checking or exploring a UI flow by hand, alone or as the UI leg of sprint-testing or exploratory-testing. Not for KATA test code (test-automation)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-e2e]
metadata:
  kind: core
compact_rules: |
  - UI work runs through `[AUTOMATION_TOOL]`, which is the `playwright-cli` skill and the only browser path. One named in-memory session per ticket (`-s=<KEY>`), one session per role (`-s=<KEY>-admin`). `close` every session before reporting and prove it with `playwright-cli list`. Canon: `agentic-qa-core/references/browser-sessions.md`.
  - The app's login comes from the role's state file (`open`, then `state-load <repo>/.auth/<env>-<role>.json`, then `goto`), never from a login typed inside the exploration session. A missing file, or a login page after `goto`, means producing the file first. Check `testing.browser.pair_mode` in `.agents/project.yaml` before the first session of the project (`null` = ask once).
  - Every role signs in through the app's own login only (UI form to `.auth/<env>-<role>.json`, or `bun run api:login --role <role>`). Never obtain a session through a service-role or admin key, an admin user-management API, a server-generated magic link or reset token, a locally signed JWT or a database session row; seeding test DATA through API or DB stays allowed. A check that seems to need a shortcut is a blocker to report. Canon: `agentic-qa-core/references/browser-sessions.md` §4.
  - Every capture command gets an explicit destination path that resolves to the ticket's `evidence/` folder; screenshots need the full path in `--filename` because `outputDir` does not apply to `.png`. Canon: `agentic-qa-core/references/evidence-conventions.md` §1 Bucket B and §5.
  - A UI check that shows wrong data goes to the DB leg (`db-testing`); a button that fires a non-2xx request goes to the API leg (`api-testing`). Console red entries and network 4xx / 5xx rows are findings even when the page looks fine, because the UI can mask an API failure.
  - A visual or positional finding is annotated (`bug-screenshot-annotation`) before filing; a purely textual finding skips it.
---

# UI testing

The UI leg of the Triforce, as a building block. It owns how a browser session is opened, how a flow is walked, which edge cases to try and how what was seen becomes evidence. It carries no ticket pipeline and no stages, so a workflow skill composes it and it also works when asked for directly ("check the checkout page by hand").

## Who loads it

| Caller | Why |
|---|---|
| `sprint-testing` | Stage 2 UI leg, after the smoke test, when the ticket changes a screen. |
| `exploratory-testing` | The UI surface of a charter, one Recon agent per surface. |
| A person, directly | Poking at a page with no ticket and no charter. |

`test-automation` does not load it: automated UI tests are KATA code (Playwright Test), a different job.

## What it owns

| File | Holds |
|---|---|
| `references/ui-exploration.md` | The capture capabilities, the per-AC scenario loop, the edge-case checklist, the DevTools observation rules and when to hand over to the API or DB leg. Moved verbatim from the Stage 2 playbook of `sprint-testing`. |

Sessions, login state and the pair-testing modes stay in `agentic-qa-core/references/browser-sessions.md`, and capture naming in `agentic-qa-core/references/evidence-conventions.md`. Those are shared canon, cited from here and not copied.

## Triforce order and handover

The order (UI first, API first or DB first) belongs to the caller and depends on the feature type; the table is in `sprint-testing/references/exploration-patterns.md`. This skill only answers how to run the UI leg and where to hand over:

- UI renders but data looks wrong: `db-testing`, to confirm what persisted.
- A request returns non-2xx: `api-testing`, to replay it.
- An authorization suspicion (a user sees rows they should not): both.

## Not here

- Smoke Go/No-Go, finding triage, session notes: `sprint-testing/references/exploration-patterns.md`.
- Writing Page, Steps or fixture code: `test-automation`.
- Bug filing: `sprint-testing/references/reporting-templates.md`.
