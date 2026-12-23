/**
 * @fileoverview Contract C0, part 1: the six outcomes a capability can report.
 *
 * They keep a product problem (`violation`) apart from a tool problem
 * (`tool-error`, `incomplete`) and from a check that never ran (`unsupported`).
 * The test status column is the one the TMS reads (ADR-0020).
 */

export const OUTCOMES = ['passed', 'known', 'violation', 'tool-error', 'incomplete', 'unsupported'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type TestStatus = 'PASSED' | 'FAILED' | 'BLOCKED' | 'NOT RUN';

const STATUS: Record<Outcome, TestStatus> = {
  'passed': 'PASSED',
  'known': 'FAILED',
  'violation': 'FAILED',
  'tool-error': 'BLOCKED',
  'incomplete': 'BLOCKED',
  'unsupported': 'NOT RUN',
};

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value);
}

/** The TMS status of an outcome. `known` is FAILED and is listed as a known defect, never hidden. */
export function outcomeToStatus(outcome: Outcome): TestStatus {
  return STATUS[outcome];
}

/**
 * Whether the outcome makes a run red. `known` passes the gate on purpose (an
 * accepted, unexpired defect) but stays in the record and the summary. With
 * `strict`, `unsupported` is red too: a check nobody could run must not read as green.
 */
export function outcomeBreaksRun(outcome: Outcome, strict = false): boolean {
  if (outcome === 'passed' || outcome === 'known') { return false; }
  if (outcome === 'unsupported') { return strict; }
  return true;
}

/** The reasons a case did not pass cleanly, so a missing datum is not mistaken for a timeout or a cancel. */
export const REASONS = ['missing-data', 'timeout', 'cancelled', 'not-applicable', 'connection', 'tool', 'other'] as const;
export type Reason = (typeof REASONS)[number];

export function isReason(value: unknown): value is Reason {
  return typeof value === 'string' && (REASONS as readonly string[]).includes(value);
}
