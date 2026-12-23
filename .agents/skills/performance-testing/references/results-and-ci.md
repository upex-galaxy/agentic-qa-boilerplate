# Results and CI

## Outcomes

| k6 exit code | C0 outcome | Case |
|---|---|---|
| 0 | `passed` | one case per threshold, id from `objectives.yaml` or `PERF-MANDATORY-<metric>` |
| 99 | `violation` | the threshold that crossed, by the same id |
| no summary file | `incomplete` | `PERF-RUN`, reason `missing-data` |
| 107 or any other | `tool-error` | `PERF-RUN`, reason `tool` (script error, bad config) |

A run is never green without at least one evaluated threshold, and exit 0 together with a crossed threshold is reported as a `tool-error` because the two disagree. The adapter writes the JUnit itself: the jslib helper is a remote import at run time and may not separate a crossed threshold from a broken tool.

In k6's `--summary-export`, a threshold value of `true` means it failed.

## Artifacts

| File | What |
|---|---|
| `summary.json` | k6's own summary |
| `report.html` | the dashboard export, present when the run was long enough |
| `junit.xml`, `capability-run.json` | the C0 contract: what EDD and reports read |
| `perf-input.json` | what was asked: target URL, executor, thresholds |

The record carries `authorisation` when the target names a person, and `limitations` for an assumed rate, assumed objectives, a scaled run or a missing HTML report.

## CI

The `capability-performance` workflow installs k6 with `grafana/setup-k6-action` (pinned to 2.4.0), runs `bun test capabilities/performance` (the self-test with real k6), starts an nginx container as the system under test and runs the chosen profile against `ephemeral`. A push that touches the capability runs `smoke` (a pull request from this repository shows that run); a person dispatches any other profile and a `time_scale`. Artifacts are uploaded and a table lands in the job summary.

To gate through EDD, a project adds a `test-run` check to the `evidence:` contract whose command writes `{out}/junit.xml` (`bun capabilities/performance/core/cli.ts run ... --out {out}`), against an environment the project authorised.
