import { describe, expect, test } from 'bun:test';
import { durationSeconds, MANDATORY_THRESHOLDS, mergeThresholds, missingMandatory, PROFILE_ORDER, PROFILES, profileScenario, profileWithin, withAbortOnFail } from './profiles.ts';

describe('profiles', () => {
  test('the six profiles are ordered from the least to the most intrusive', () => {
    expect([...PROFILES].sort()).toEqual([...PROFILE_ORDER].sort());
    expect(PROFILE_ORDER[0]).toBe('smoke');
    expect(PROFILE_ORDER.at(-1)).toBe('breakpoint');
    expect(profileWithin('smoke', 'load')).toBe(true);
    expect(profileWithin('stress', 'load')).toBe(false);
  });

  test('smoke is two users for a minute whatever the rate', () => {
    expect(profileScenario('smoke', { rate: 500 })).toMatchObject({ executor: 'constant-vus', vus: 2, duration: '60s' });
  });

  test('load, stress, spike and breakpoint ramp arrival rate, soak holds it', () => {
    for (const name of ['load', 'stress', 'spike', 'breakpoint'] as const) {
      expect(profileScenario(name, { rate: 10 }).executor).toBe('ramping-arrival-rate');
    }
    expect(profileScenario('soak', { rate: 10 })).toMatchObject({ executor: 'constant-arrival-rate', rate: 10, duration: '3600s' });
  });

  test('stress peaks above the expected rate and spike jumps five times over it', () => {
    const peak = (name: 'stress' | 'spike') => Math.max(...(profileScenario(name, { rate: 10 }).stages ?? []).map(s => s.target));
    expect(peak('stress')).toBe(30);
    expect(peak('spike')).toBe(50);
  });

  test('timeScale shortens every stage and rejects nonsense', () => {
    const stages = profileScenario('load', { rate: 10, timeScale: 0.1 }).stages ?? [];
    expect(stages.map(s => s.duration)).toEqual(['12s', '60s', '6s']);
    expect(() => profileScenario('load', { rate: 0 })).toThrow('rate');
    expect(() => profileScenario('load', { rate: 5, timeScale: -1 })).toThrow('timeScale');
  });

  test('durations parse and malformed ones throw', () => {
    expect(durationSeconds('1m30s')).toBe(90);
    expect(durationSeconds('2h')).toBe(7200);
    expect(() => durationSeconds('soon')).toThrow('invalid duration');
  });
});

describe('thresholds', () => {
  test('a failure-rate threshold is always present, so a thrown iteration cannot exit 0', () => {
    expect(MANDATORY_THRESHOLDS.iteration_errors).toEqual(['rate==0']);
    expect(MANDATORY_THRESHOLDS.http_req_failed).toBeDefined();
    expect(MANDATORY_THRESHOLDS.checks).toBeDefined();
    expect(missingMandatory(mergeThresholds({}))).toEqual([]);
  });

  test('an objective adds to a mandatory metric and never replaces it', () => {
    const merged = mergeThresholds({ http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<800'] });
    expect(merged.http_req_failed).toEqual(['rate<0.05', 'rate<0.01']);
    expect(merged.http_req_duration).toEqual(['p(95)<800']);
  });

  test('missingMandatory names a signal that was removed', () => {
    const merged = mergeThresholds({});
    delete merged.iteration_errors;
    expect(missingMandatory(merged)).toEqual(['iteration_errors']);
  });

  test('a breakpoint ramp aborts as soon as the target breaks', () => {
    const aborting = withAbortOnFail(mergeThresholds({ http_req_duration: ['p(95)<800'] }), ['http_req_failed', 'http_req_duration']);
    expect(aborting.http_req_failed[0]).toMatchObject({ abortOnFail: true });
    expect(aborting.checks[0]).toBe('rate>0.99');
  });
});
