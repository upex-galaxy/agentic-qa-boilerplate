# Profiles and objectives

The profile fixes the **shape** of a run. The **numbers** come from the project: the boilerplate ships no universal latency target (upstream issue 187), so an objective without a source is labelled `assumed`.

## The six profiles

| Profile | Executor | Shape | Runs where |
|---|---|---|---|
| `smoke` | `constant-vus` | 2 users, 1 minute, whatever the rate | anywhere, including a laptop |
| `load` | `ramping-arrival-rate` | ramp to the expected rate, hold 10 minutes, ramp down | CI |
| `stress` | `ramping-arrival-rate` | 1x, 2x, then 3x the expected rate | CI |
| `spike` | `ramping-arrival-rate` | sudden 5x peak held for 2 minutes | CI |
| `soak` | `constant-arrival-rate` | the expected rate for an hour | CI within the job limit, or cloud |
| `breakpoint` | `ramping-arrival-rate` | ramp to 20x with `abortOnFail` on failures and latency | a dedicated copy only |

`max_profile` in `targets.yaml` uses this order, least to most intrusive: `smoke`, `load`, `spike`, `stress`, `soak`, `breakpoint`.

`--time-scale 0.1` shortens every duration to check the tooling. A scaled run says so in the record's `limitations`; it is not evidence about the real profile.

## Objectives

`project/objectives.yaml` holds the expected `rate` and a list of objectives. Each has:

| Field | Meaning |
|---|---|
| `id` | the case id in JUnit and the run record, stable across runs |
| `metric` | a k6 metric, e.g. `http_req_duration`, or a tagged series |
| `threshold` | a k6 threshold expression, e.g. `p(95)<800` |
| `source` | an SLO, a ticket or a baseline; `assumed` when there is none |

The capability adds four **mandatory** thresholds that cannot be removed: `checks rate>0.99`, `http_req_failed rate<0.05`, `iteration_errors rate==0`, `iterations count>0`. An objective may tighten one (it is added next to it), never replace it.

Rules for the agent:

- Measure before encoding: a new objective records where its number came from. Do not turn an observed value into a gate for a deployed environment without a person.
- On a pull request, gate on failed checks and error rate with a loose latency ceiling. On a schedule, compare p95 and p99 with a stored baseline and warn. Shared runners, cold starts and shared staging make small latency changes unreliable.

## Adding a flow

1. Copy `project/flows/home.flow.ts` to `<resource>.flow.ts`, one class per resource, extending `FlowBase`. `get()` and `post()` take extra headers as a last argument: `{ headers: { ... } }`.
2. Name every request (`this.get(path, 'GET /bookings/{id}')`) so a URL with an id does not create one metric series per id.
3. Assert with `this.expect(response, label, { 'status is 200': r => r.status === 200 })`.
4. Add a scenario `project/scenarios/<name>.perf.ts` that calls it inside `iteration()`, then run with `--scenario <name>`.
5. Tokens: create once in `setup()` and pass them down. A login per iteration tests the auth provider's rate limiter, not the app. Read secrets from the environment by name (`__ENV.PERF_TOKEN`), never write a value in a file.

k6 cannot import KATA `Api` or Playwright code. Generated API **types** can be imported (types are stripped); endpoints, users and data factories stay on the Bun side and reach k6 as the prepared JSON file.
