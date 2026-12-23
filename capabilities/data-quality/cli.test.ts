import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { validateRunRecord } from '../_contract/index.ts';
import { artifactDir, CACHE_DIR, CAPABILITY_DIR, main, plan, uvCommand, writeJunit } from './cli.ts';

describe('plan', () => {
  test('path flags become absolute and --strict stays out of the engine arguments', () => {
    const parsed = plan(['run', '--env', 'staging', '--out', 'out/dq', '--strict'], '/work');
    expect(parsed.args).toEqual(['run', '--env', 'staging', '--out', '/work/out/dq']);
    expect(parsed.strict).toBe(true);
    expect(parsed.command).toBe('run');
    expect(parsed.out).toBe('/work/out/dq');
  });

  test('--flag=value is understood and an absolute path is kept', () => {
    expect(plan(['alert', '--run-dir=/tmp/r', '--state-dir=state'], '/w').args).toEqual(['alert', '--run-dir', '/tmp/r', '--state-dir', '/w/state']);
  });

  test('a global --config before the command does not hide the command', () => {
    expect(plan(['--config', 'c.yaml', 'selftest'], '/w').command).toBe('selftest');
  });

  test('a path flag without a value is refused', () => {
    expect(() => plan(['run', '--out'])).toThrow('--out needs a value');
  });
});

describe('uv command', () => {
  test('runs the locked project and the engine module', () => {
    expect(uvCommand(['doctor'])).toEqual(['uv', 'run', '--project', CAPABILITY_DIR, '--locked', 'python', '-m', 'core.cli', 'doctor']);
  });

  test('only run and selftest write C0 artifacts, by default under the cache folder', () => {
    expect(artifactDir(plan(['alert']))).toBeUndefined();
    expect(artifactDir(plan(['run']))).toBe(join(CACHE_DIR, 'out'));
    expect(artifactDir(plan(['selftest', '--out', '/tmp/x']))).toBe('/tmp/x');
  });
});

describe('junit from a record written by the engine', () => {
  test('a known defect stays green and violations and tool errors become failures and errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dq-junit-'));
    try {
      const record = {
        schema: 'capability-run/1',
        capability: 'data-quality',
        engine: 'great-expectations',
        engineVersion: '1.25.0',
        commit: 'abc',
        environment: 'selftest',
        profile: 'full',
        scope: 'x',
        startedAt: '2026-12-23T03:00:00Z',
        endedAt: '2026-12-23T03:00:01Z',
        cases: [
          { id: 'A-R1', outcome: 'passed' },
          { id: 'A-R2', outcome: 'known', known: { ticket: 'SAPPHIRE-1', accepted: 3, expires: '2027-01-30' } },
          { id: 'A-R3', outcome: 'violation', reason: 'other', message: 'A-R3: NEW 2 row(s)' },
          { id: 'A-R4', outcome: 'tool-error', reason: 'connection', message: 'A-R4: could not run (connection)' },
        ],
      };
      writeFileSync(join(dir, 'capability-run.json'), JSON.stringify(record));
      const junit = writeJunit(dir, false);
      const xml = readFileSync(junit ?? '', 'utf8');
      expect(xml).toContain('failures="1" errors="1"');
      expect(xml).toContain('<property name="known" value="SAPPHIRE-1"/>');
    }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe.skipIf(!Bun.which('uv'))('engine self-test through uv', () => {
  test('writes a record that the C0 validator accepts and a junit file with no failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dq-selftest-'));
    try {
      const code = await main(['selftest', '--out', dir]);
      expect(code).toBe(0);
      const record = JSON.parse(readFileSync(join(dir, 'capability-run.json'), 'utf8'));
      expect(validateRunRecord(record)).toEqual([]);
      expect(readFileSync(join(dir, 'junit.xml'), 'utf8')).toContain('failures="0" errors="0"');
    }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
});
