/**
 * @fileoverview Turns what k6 left behind (its exit code and `--summary-export`
 * file) into the C0 run record and JUnit. Runs in Bun.
 *
 * The adapter writes the JUnit itself because the jslib helper is a remote import
 * at run time and does not separate a crossed threshold from a broken tool.
 *
 * | k6 exit code | outcome                                      |
 * | 0            | `passed` (one case per threshold)            |
 * | 99           | `violation` (the thresholds that crossed)    |
 * | no summary   | `incomplete`                                 |
 * | any other    | `tool-error` (script error, bad config, ...) |
 *
 * In k6's summary export a threshold value of `true` means it FAILED.
 */

import type { CaseResult } from '../../_contract/index.ts';
import type { Thresholds } from './profiles.ts';
import { MANDATORY_THRESHOLDS, missingMandatory } from './profiles.ts';

export const EXIT_THRESHOLDS_CROSSED = 99;

export interface SummaryMetric { thresholds?: Record<string, boolean> }
export interface K6Summary { metrics?: Record<string, SummaryMetric> }

/** `metric|expression` to the case id it reports under. Mandatory signals get `PERF-MANDATORY-<metric>`. */
export type ThresholdIndex = Record<string, string>;

export function thresholdKey(metric: string, expression: string): string {
  return `${metric}|${expression}`;
}

export function expressionOf(entry: string | { threshold: string }): string {
  return typeof entry === 'string' ? entry : entry.threshold;
}

/** The case id of every threshold of a run: the objective's id, or the mandatory one. */
export function indexThresholds(objectives: ReadonlyArray<{ id: string, metric: string, threshold: string }>): ThresholdIndex {
  const index: ThresholdIndex = {};
  for (const [metric, list] of Object.entries(MANDATORY_THRESHOLDS)) {
    for (const entry of list) { index[thresholdKey(metric, expressionOf(entry))] = `PERF-MANDATORY-${metric}`; }
  }
  for (const objective of objectives) { index[thresholdKey(objective.metric, objective.threshold)] = objective.id; }
  return index;
}

export interface AdaptInput {
  exitCode: number
  /** `null` when k6 wrote no summary file. */
  summary: K6Summary | null
  index: ThresholdIndex
  thresholds: Thresholds
  /** Ids of objectives whose numbers are placeholders; reported as assumed. */
  assumed: ReadonlySet<string>
  durationMs: number
}

function run(outcome: CaseResult['outcome'], message: string, reason?: CaseResult['reason'], durationMs?: number): CaseResult {
  return { id: 'PERF-RUN', outcome, message, ...(reason === undefined ? {} : { reason }), ...(durationMs === undefined ? {} : { durationMs }) };
}

/** The cases of a run. A run is never green without at least one evaluated threshold. */
export function adaptResults(input: AdaptInput): CaseResult[] {
  const { exitCode, summary, index, assumed } = input;
  if (exitCode !== 0 && exitCode !== EXIT_THRESHOLDS_CROSSED) {
    return [run('tool-error', `k6 exited with code ${exitCode}: a script, config or tool problem, not a measured result`, 'tool', input.durationMs)];
  }
  if (summary === null || summary.metrics === undefined) {
    return [run('incomplete', 'k6 wrote no summary, so no threshold can be judged', 'missing-data', input.durationMs)];
  }
  const cases: CaseResult[] = [];
  const seen = new Set<string>();
  for (const [metric, data] of Object.entries(summary.metrics)) {
    for (const [expression, failed] of Object.entries(data.thresholds ?? {})) {
      const id = index[thresholdKey(metric, expression)] ?? `PERF-${metric}-${expression}`.replace(/\s+/g, '');
      const suffix = assumed.has(id) ? ' (objective is assumed, not sourced)' : '';
      const base = `${metric} ${expression}`;
      if (seen.has(id)) { continue; }
      seen.add(id);
      cases.push(failed
        ? { id, outcome: 'violation', reason: 'other', message: `${base} crossed${suffix}` }
        : { id, outcome: 'passed', message: `${base} held${suffix}` });
    }
  }
  const absent = missingMandatory(input.thresholds);
  if (cases.length === 0) {
    cases.push(run('incomplete', 'the summary holds no thresholds, so nothing was judged', 'missing-data', input.durationMs));
  }
  else if (absent.length > 0) {
    cases.push(run('incomplete', `mandatory failure signals not declared: ${absent.join(', ')}`, 'missing-data'));
  }
  const crossed = cases.some(c => c.outcome === 'violation');
  if (exitCode === EXIT_THRESHOLDS_CROSSED && !crossed && !cases.some(c => c.outcome === 'incomplete')) {
    cases.push(run('violation', 'k6 reported crossed thresholds that the summary does not list', 'other'));
  }
  if (exitCode === 0 && crossed) {
    cases.push(run('tool-error', 'k6 exited 0 although a threshold crossed: the exit code and the summary disagree', 'tool'));
  }
  return cases;
}

/** `v2.4.0` from the first line of `k6 version`. */
export function parseK6Version(output: string): string {
  const match = /k6\s+v?(\d+\.\d+\.\d+)/.exec(output);
  return match?.[1] ?? 'unknown';
}
