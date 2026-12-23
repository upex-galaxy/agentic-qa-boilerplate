import type { RunRecord } from './index.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { countOutcomes, outcomeBreaksRun, OUTCOMES, outcomeToStatus, runBreaks, toJUnit, validateRunRecord, writeRunArtifacts } from './index.ts';

function record(cases: RunRecord['cases']): RunRecord {
  return {
    schema: 'capability-run/1',
    capability: 'data-quality',
    engine: 'great-expectations',
    engineVersion: '1.25.0',
    commit: 'abc1234',
    environment: 'local',
    profile: 'selftest',
    scope: 'fixture data',
    startedAt: '2026-12-23T10:00:00Z',
    endedAt: '2026-12-23T10:00:05Z',
    cases,
  };
}

describe('outcomes', () => {
  test('six outcomes map to the TMS statuses of ADR-0020', () => {
    expect(OUTCOMES.map(outcomeToStatus)).toEqual(['PASSED', 'FAILED', 'FAILED', 'BLOCKED', 'BLOCKED', 'NOT RUN']);
  });

  test('known passes the gate, unsupported only breaks it under strict', () => {
    expect(outcomeBreaksRun('known')).toBe(false);
    expect(outcomeBreaksRun('unsupported')).toBe(false);
    expect(outcomeBreaksRun('unsupported', true)).toBe(true);
    for (const o of ['violation', 'tool-error', 'incomplete'] as const) { expect(outcomeBreaksRun(o)).toBe(true); }
  });
});

describe('validateRunRecord', () => {
  const good = record([
    { id: 'T-R1', outcome: 'passed' },
    { id: 'T-R2', outcome: 'known', known: { ticket: 'TK-1', accepted: 3, expires: '2027-01-31' } },
    { id: 'T-R3', outcome: 'violation', reason: 'other', message: 'rule broke on 2 rows' },
  ]);

  test('accepts a complete record', () => {
    expect(validateRunRecord(good)).toEqual([]);
  });

  test('has no field for data: an unknown key is rejected at the top and in a case', () => {
    expect(validateRunRecord({ ...good, rows: [{ email: 'a@b.c' }] })).toContain('record: unknown key "rows" (the record has no field for it)');
    const leaky = record([{ id: 'X', outcome: 'violation', reason: 'other', sample: ['a@b.c'] } as never]);
    expect(validateRunRecord(leaky).join('\n')).toContain('unknown key "sample"');
  });

  test('a case that did not pass names a reason, and ids are unique', () => {
    expect(validateRunRecord(record([{ id: 'A', outcome: 'tool-error' }])).join('\n')).toContain('reason: required');
    expect(validateRunRecord(record([{ id: 'A', outcome: 'passed' }, { id: 'A', outcome: 'passed' }])).join('\n')).toContain('duplicate');
  });

  test('known needs its accepted-defect details; coverage cannot exceed its total', () => {
    expect(validateRunRecord(record([{ id: 'A', outcome: 'known' }])).join('\n')).toContain('known: required');
    const bad = { ...good, coverage: { evaluated: 5, total: 2, sampled: false } };
    expect(validateRunRecord(bad).join('\n')).toContain('coverage');
  });

  test('rejects a wrong schema string and a non-object', () => {
    expect(validateRunRecord({ ...good, schema: 'capability-run/2' })).toContain('schema: must be "capability-run/1"');
    expect(validateRunRecord(null)).toEqual(['record: not an object']);
  });
});

describe('toJUnit', () => {
  const cases: RunRecord['cases'] = [
    { id: 'P', outcome: 'passed' },
    { id: 'K', outcome: 'known', known: { ticket: 'TK-9', accepted: 4, expires: '2027-02-01' } },
    { id: 'V', outcome: 'violation', reason: 'other', message: 'a < b & "c"' },
    { id: 'E', outcome: 'tool-error', reason: 'connection' },
    { id: 'I', outcome: 'incomplete', reason: 'timeout' },
    { id: 'U', outcome: 'unsupported', reason: 'not-applicable' },
  ];

  test('maps each outcome to its JUnit element and escapes text', () => {
    const xml = toJUnit(record(cases));
    expect(xml).toContain('tests="6" failures="1" errors="2" skipped="1"');
    expect(xml).toContain('<failure message="a &lt; b &amp; &quot;c&quot;" type="violation"/>');
    expect(xml).toContain('<error message="tool-error" type="tool-error"/>');
    expect(xml).toContain('<error message="incomplete" type="incomplete"/>');
    expect(xml).toContain('<skipped message="unsupported"/>');
    expect(xml).toContain('<property name="known" value="TK-9"/>');
  });

  test('strict turns unsupported into an error so the skip cannot hide', () => {
    const xml = toJUnit(record(cases), { strict: true });
    expect(xml).toContain('errors="3" skipped="0"');
    expect(xml).toContain('type="unsupported"');
    expect(runBreaks(record([{ id: 'U', outcome: 'unsupported', reason: 'other' }]), { strict: true })).toBe(true);
    expect(runBreaks(record([{ id: 'U', outcome: 'unsupported', reason: 'other' }]))).toBe(false);
  });

  test('a self-test with a bad row and a dead connection is red', () => {
    expect(runBreaks(record(cases))).toBe(true);
    expect(countOutcomes(record(cases)).violation).toBe(1);
  });
});

describe('writeRunArtifacts', () => {
  test('writes both files and refuses an invalid record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0-'));
    try {
      const out = writeRunArtifacts(dir, record([{ id: 'P', outcome: 'passed' }]));
      expect(JSON.parse(readFileSync(out.json, 'utf8')).schema).toBe('capability-run/1');
      expect(readFileSync(out.junit, 'utf8')).toContain('<testcase name="P"');
      expect(() => writeRunArtifacts(dir, { ...record([]), commit: '' })).toThrow('invalid capability-run record');
    }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
