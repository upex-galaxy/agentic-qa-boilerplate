---
name: performance-testing
description: "Performance and load testing with k6 (TypeScript scripts, thresholds, HTML dashboard) against authorised higher environments. Use when the project declares performance in capabilities and asks for a load, stress, spike or soak run, or a latency objective. Scaffold: the engine arrives in Wave 2B."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
compact_rules: |
  - Opt-in: this skill and `capabilities/performance/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `performance`.
  - Performance is non-functional and runs against higher environments the project authorises for load (a copy built for it, or staging when the host allows it), never production and never as part of a ticket's functional pass. A ticket's sprint-testing session does not run it; regression or release readiness decides when it runs.
  - Check that the host allows load before any run: some hosts forbid load tests without prior approval (Vercel does outside Enterprise). A target not listed in the capability's `targets.yaml` is refused, and a run needs its workload budget approved by a person.
  - A k6 script that throws inside an iteration still exits 0. Every script declares a threshold on a failure signal (checks, a custom `Rate`, or iteration errors), so a broken script is a `violation`, not a green run. Exit code 99 means a threshold was crossed (`violation`); other non-zero codes are `tool-error`.
  - The HTML dashboard is an artifact, not the verdict: k6 skips the HTML export on short runs (a 3 s run produced no file; an 8 s run with `K6_WEB_DASHBOARD_PERIOD=1s` did), so the JSON summary and the C0 JUnit gate, and the HTML is attached when it exists.
  - k6 is not Node: it cannot import Playwright components or `ApiBase`. TypeScript runs natively in k6 2.x (type imports are stripped); endpoints and test data reach it as a prepared JSON file.
  - k6 reports are not mixed with other engines' numbers as if equal: each engine keeps its own metric definitions.
---

# Performance testing (scaffold)

A KATA capability for load, stress, spike, soak and breakpoint runs with explicit objectives. It is opt-in and, in this release, a scaffold: the contract and the rules exist, the engine does not.

## Status

| Piece | State |
|---|---|
| C0 outcomes, JUnit writer, run-record schema | Delivered in `capabilities/_contract/` |
| k6 profiles, guard, result adapter, self-test | Wave 2B |
| Grafana, JMeter | Optional, after a project asks (JMeter waits for a project with JMX plans) |

## Position among the skills

Non-functional, so it sits beside `regression-testing` and release readiness, not inside `sprint-testing`. The sprint skill names it only as something it does not run. `test-automation` does not hold k6 code either: k6 is a separate runtime with its own scripts under `capabilities/performance/`.

## Not here

- Functional API checks and status-code matrices: `api-testing`.
- KATA `Api` components: `test-automation`.
