/**
 * @fileoverview L1, runs inside k6: the prepared input of a run.
 *
 * k6 is not Node. It cannot import Playwright components or `ApiBase`, so the
 * CLI (Bun) resolves the target, the profile and the thresholds, writes them to
 * one JSON file and names it in `PERF_INPUT`. Nothing here reads a secret value
 * from a file: a token reaches the script through the environment, by name.
 */

import type { Scenario, Thresholds } from './profiles.ts';

export interface PerfInput {
  runId: string
  /** The scenario name in the script, e.g. `browse`. */
  scenario: string
  profile: string
  baseUrl: string
  /** The profile's executor settings, from `profiles.ts`. */
  executor: Scenario
  /** Mandatory failure signals plus the project's objectives. */
  thresholds: Thresholds
  /** Seconds a user pauses between steps. */
  thinkTime: number
}

declare const __ENV: Record<string, string | undefined>;

export function loadInput(): PerfInput {
  const path = __ENV.PERF_INPUT;
  if (path === undefined || path === '') { throw new Error('PERF_INPUT is not set: start the run through core/cli.ts, which prepares it'); }
  return JSON.parse(open(path)) as PerfInput;
}

/** The k6 `options` of a script: one scenario named after the profile, tags for filtering a dashboard. */
export function buildOptions(input: PerfInput): {
  scenarios: Record<string, Scenario>
  thresholds: Thresholds
  tags: Record<string, string>
  summaryTrendStats: string[]
} {
  return {
    scenarios: { [input.profile]: input.executor },
    thresholds: input.thresholds,
    tags: { capability: 'performance', scenario: input.scenario, profile: input.profile, run_id: input.runId },
    summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  };
}
