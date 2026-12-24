# Capabilities

Testing engines beyond web, API and DB. Each is off until `capabilities:` in `.agents/project.yaml` lists it; `bun sync` then delivers its folder, its skill and `_contract/`.

| Folder | What it tests | Skill |
|---|---|---|
| `data-quality/` | rules that watch a database over time (Great Expectations) | `data-quality-testing` |
| `performance/` | load and latency objectives (k6) | `performance-testing` |
| `mobile/` | native screens (Appium and WebdriverIO) | `mobile-testing` |
| `security/` | HTTP and API flaws, code, leaked credentials, vulnerable dependencies | `security-testing` |

## Shared shape

- `core/` is the engine. `bun sync` updates it; a project does not edit it.
- `project/` is yours: targets, limits and your own checks.
- `_contract/` is contract C0. Every run writes `junit.xml` and `capability-run.json` with the same six outcomes, so CI and the evidence gate read any capability the same way.
- A guard decides where a run may go before it starts, and a check that could not run is never reported as passed.

Start with the capability's skill: `.agents/skills/<skill>/SKILL.md`.
