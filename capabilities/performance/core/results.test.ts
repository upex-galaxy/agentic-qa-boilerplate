import { describe, expect, test } from 'bun:test';
import { mergeThresholds } from './profiles.ts';
import { adaptResults, indexThresholds, parseK6Version } from './results.ts';

const objectives = [{ id: 'PERF-HOME-P95', metric: 'http_req_duration', threshold: 'p(95)<1500' }];
const index = indexThresholds(objectives);
const thresholds = mergeThresholds({ http_req_duration: ['p(95)<1500'] });

function summary(failed: { metric: string, expression: string }[], extra: Record<string, Record<string, boolean>> = {}) {
  const metrics: Record<string, { thresholds: Record<string, boolean> }> = {
    checks: { thresholds: { 'rate>0.99': false } },
    http_req_failed: { thresholds: { 'rate<0.05': false } },
    iteration_errors: { thresholds: { 'rate==0': false } },
    iterations: { thresholds: { 'count>0': false } },
    http_req_duration: { thresholds: { 'p(95)<1500': false } },
  };
  for (const [metric, t] of Object.entries(extra)) { metrics[metric] = { thresholds: t }; }
  for (const f of failed) { metrics[f.metric].thresholds[f.expression] = true; }
  return { metrics };
}

const base = { index, thresholds, assumed: new Set<string>(), durationMs: 1000 };

describe('adaptResults', () => {
  test('exit 0 with every threshold held is one passed case per threshold', () => {
    const cases = adaptResults({ ...base, exitCode: 0, summary: summary([]) });
    expect(cases.every(c => c.outcome === 'passed')).toBe(true);
    expect(cases.map(c => c.id)).toContain('PERF-HOME-P95');
    expect(cases.map(c => c.id)).toContain('PERF-MANDATORY-iteration_errors');
  });

  test('exit 99 is a violation on the threshold that crossed, with the objective id', () => {
    const cases = adaptResults({ ...base, exitCode: 99, summary: summary([{ metric: 'http_req_duration', expression: 'p(95)<1500' }]) });
    expect(cases.find(c => c.id === 'PERF-HOME-P95')).toMatchObject({ outcome: 'violation', reason: 'other' });
    expect(cases.filter(c => c.outcome === 'violation')).toHaveLength(1);
  });

  test('a thrown iteration is a violation of iteration_errors, not a green run', () => {
    const cases = adaptResults({ ...base, exitCode: 99, summary: summary([{ metric: 'iteration_errors', expression: 'rate==0' }]) });
    expect(cases.find(c => c.id === 'PERF-MANDATORY-iteration_errors')?.outcome).toBe('violation');
  });

  test('any other exit code is a tool-error, whatever the summary says', () => {
    for (const code of [1, 104, 107]) {
      const cases = adaptResults({ ...base, exitCode: code, summary: summary([]) });
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({ outcome: 'tool-error', reason: 'tool' });
    }
  });

  test('no summary is incomplete, never passed', () => {
    expect(adaptResults({ ...base, exitCode: 0, summary: null })[0]).toMatchObject({ outcome: 'incomplete', reason: 'missing-data' });
    expect(adaptResults({ ...base, exitCode: 0, summary: { metrics: {} } })[0].outcome).toBe('incomplete');
  });

  test('a summary missing a mandatory signal cannot be green', () => {
    const partial = summary([]);
    const stripped = mergeThresholds({});
    delete stripped.iteration_errors;
    const cases = adaptResults({ ...base, thresholds: stripped, exitCode: 0, summary: partial });
    expect(cases.some(c => c.outcome === 'incomplete')).toBe(true);
  });

  test('exit 99 with nothing listed still reports a violation', () => {
    const cases = adaptResults({ ...base, exitCode: 99, summary: summary([]) });
    expect(cases.some(c => c.outcome === 'violation')).toBe(true);
  });

  test('exit 0 while a threshold crossed is flagged as a tool problem', () => {
    const cases = adaptResults({ ...base, exitCode: 0, summary: summary([{ metric: 'http_req_duration', expression: 'p(95)<1500' }]) });
    expect(cases.some(c => c.outcome === 'tool-error')).toBe(true);
  });

  test('an assumed objective says so in its message', () => {
    const cases = adaptResults({ ...base, assumed: new Set(['PERF-HOME-P95']), exitCode: 0, summary: summary([]) });
    expect(cases.find(c => c.id === 'PERF-HOME-P95')?.message).toContain('assumed');
  });
});

describe('parseK6Version', () => {
  test('reads the version from the first line', () => {
    expect(parseK6Version('k6 v2.4.0 (commit/dd9395906d, go1.26.11, darwin/arm64)')).toBe('2.4.0');
    expect(parseK6Version('garbage')).toBe('unknown');
  });
});
