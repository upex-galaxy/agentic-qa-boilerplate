---
name: performance-testing
description: "Performance and load testing with k6 (TypeScript scripts, six profiles, mandatory thresholds, HTML dashboard, optional Grafana) against authorised higher environments. Use when the project declares performance in capabilities and asks for a load, stress, spike, soak or breakpoint run, or a latency objective. Non-functional: never part of a ticket's functional pass."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
compact_rules: |
  - Opt-in: this skill and `capabilities/performance/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `performance`.
  - Performance is non-functional and runs against higher environments the project authorises for load (a copy built for it, or staging when the host allows it), never production and never as part of a ticket's functional pass. A ticket's sprint-testing session does not run it; regression or release readiness decides when it runs.
  - Every run goes through `bun capabilities/performance/core/cli.ts run`, whose guard refuses before k6 starts: a target not listed in `project/targets.yaml`, a profile above the target's `max_profile`, any profile above `smoke` outside CI, production without an explicit opt-in, and a Vercel host until `authorised_by` records the approval (Vercel needs it for load tests outside Enterprise). Never load a host by calling k6 directly, never add a URL override, and never raise `max_profile` or fill `authorised_by` yourself: that is a person's decision.
  - A k6 script that throws inside an iteration still exits 0. Every script wraps its body in `iteration()` and the thresholds `iteration_errors rate==0`, `checks`, `http_req_failed` and `iterations count>0` are mandatory and cannot be removed, so a broken script is a `violation`, not a green run. Exit code 99 means a threshold was crossed (`violation`); a missing summary is `incomplete`; any other non-zero code is `tool-error`.
  - The HTML dashboard is an artifact, not the verdict: the JSON summary and the C0 JUnit gate, and the HTML is attached when it exists (k6 skips it on very short runs).
  - k6 is not Node: it cannot import Playwright components or `ApiBase`. TypeScript runs natively in k6 2.x (type imports are stripped, local imports need the full `.ts` file name); endpoints and test data reach it as a prepared JSON file (`PERF_INPUT`), and tokens are created once in `setup()`.
  - The boilerplate ships no universal latency target. An objective without a source is `source: assumed` and the report says so; the agent never invents an SLO or turns an assumed number into a gate for a deployed environment.
  - k6 reports are not mixed with other engines' numbers as if equal: each engine keeps its own metric definitions.
---

# Performance testing

A KATA capability for load, stress, spike, soak and breakpoint runs with explicit objectives. It is opt-in, **non-functional** and aimed at **higher environments the project authorised for load**, never at a ticket's functional pass and never at production.

## Position among the skills

Non-functional, so it sits beside `regression-testing` and release readiness, not inside `sprint-testing`. The sprint skill names it only as something it does not run. `test-automation` does not hold k6 code either: k6 is a separate runtime with its own scripts under `capabilities/performance/`.

```
regression-testing / release readiness  --decide when-->  performance-testing
        |
        v
core/cli.ts run --> guard (Bun) --> k6 --> summary.json + report.html
                                              |
                                  core/results.ts (Bun)
                                              v
                              capability-run.json + junit.xml  --> EDD judge, reports
```

## Safety first (read before any run)

1. Check the host allows load. Some hosts forbid load tests without prior approval (Vercel does outside Enterprise). The guard refuses those hosts until a person records the approval in `authorised_by`.
2. The target must be listed in `project/targets.yaml`. There is no URL flag by design.
3. Everything above `smoke` runs in CI only, against a copy built for the run (`ephemeral`) or a host with a named `authorised_by` and `authorised_on`.
4. A workload budget (profile, rate, duration) is approved by a person before a deployed host sees it. See `references/safety-and-targets.md`.

## How to run

| Goal | Command |
|---|---|
| Ask the guard, start nothing | `bun capabilities/performance/core/cli.ts check --target ephemeral --profile load` |
| Smoke on a local app | `bun capabilities/performance/core/cli.ts run --target ephemeral --profile smoke` |
| Check the tooling fast | add `--time-scale 0.1` |
| Stream metrics to Grafana | add `--otel` (see `references/grafana-and-otel.md`) |
| Prove the whole chain | `bun test capabilities/performance` (needs k6; skips without it) |

k6 comes from the person's machine (`K6_BIN` or `PATH`) or from the `capability-performance` workflow (`grafana/setup-k6-action`, pinned to 2.4.0). Do not run `load`, `stress`, `spike`, `soak` or `breakpoint` on a laptop: the guard refuses them outside CI.

## What lives where

| Path | Layer | Role |
|---|---|---|
| `core/profiles.ts` | shared | the six shapes and the mandatory thresholds |
| `core/guard.ts` | Bun | refuses a run the target does not allow |
| `core/perf-context.ts`, `core/flow-base.ts` | k6 | prepared input, tagged requests, checks, think time, `iteration()` |
| `core/results.ts`, `core/runner.ts`, `core/cli.ts` | Bun | start k6, turn exit code and summary into C0 outcomes |
| `project/flows/*.flow.ts` | k6 | one class per resource, reusable |
| `project/scenarios/*.perf.ts` | k6 | a flow, a profile and the objectives |
| `project/objectives.yaml`, `project/targets.yaml` | data | what must hold; where load may go |
| `compose.yaml` | optional | local Grafana (otel-lgtm) |

Profiles, objectives and how to add a flow: `references/profiles-and-objectives.md`. Results, outcomes, CI and the PR gate: `references/results-and-ci.md`.

## Not here

- Functional API checks and status-code matrices: `api-testing`.
- KATA `Api` components: `test-automation`.
- Page speed and Core Web Vitals: a different question (Lighthouse CI could be a later extension).
