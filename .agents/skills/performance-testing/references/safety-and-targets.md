# Safety and targets

Load against a host nobody authorised is the one mistake this capability must make impossible. The guard (`core/guard.ts`) runs in Bun before k6 starts and fails closed.

## What the guard refuses

| Rule | Why |
|---|---|
| A target not listed in `project/targets.yaml` | no URL override exists, so no host is loaded by accident |
| A profile above the target's `max_profile` | every deployed environment starts at `smoke` |
| A profile above `smoke` on a deployed host without `authorised_by` and `authorised_on` | a person approved the workload budget |
| Any profile above `smoke` outside CI | no heavy local load, whatever the target |
| `kind: production` unless `allow_production: true` and `authorised_by` | production is listed explicitly or not at all |
| A Vercel host (`*.vercel.app`, `*.vercel.sh`, `*.now.sh`) at every profile until `authorised_by` is set | Vercel needs prior approval for load tests outside Enterprise |
| An `ephemeral` target on a non-loopback host without `authorised_by` | a copy elsewhere still needs an owner |

Vercel does not say where a smoke test ends and a load test begins. Two users for a minute looks reasonable, but Vercel has not confirmed it, which is why a Vercel host stays refused until a person records the approval.

## What a person does

- Adds the target, sets `max_profile`, fills `authorised_by`, `authorised_on` and, ideally, a `reference` (a ticket or an email).
- Approves the workload budget (profile, rate, duration) for a deployed host.

The agent proposes the edit and stops. It never fills `authorised_by` or raises `max_profile` on its own.

## Containers and copies

`ephemeral` at `http://localhost:8080` is the container the `capability-performance` workflow starts. A project points its own copy (a compose file, a preview built for the run) at the same entry and keeps `max_profile` there. `breakpoint` belongs on a dedicated copy only: it ramps until something breaks.

## Data and secrets

- The run record has no field for values, URLs with credentials or tokens, and `targets.yaml` rejects a URL with credentials.
- Tokens come from the environment by name (`PERF_TOKEN`), created once in `setup()`.
- `perf-input.json` holds the base URL, the executor and the thresholds; no secret.
