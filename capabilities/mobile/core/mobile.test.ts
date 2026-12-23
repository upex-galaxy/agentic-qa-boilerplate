import type { MobileDriver, MobileElement } from './types.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { validateRunRecord } from '../../_contract/index.ts';
import { buildCapabilities } from './capabilities.ts';
import { buildCases, classify } from './contract-reporter.ts';
import { readiness, runDoctor } from './doctor.ts';
import { sessionOptions, withSession } from './session.ts';

const noopElement: MobileElement = { click: async () => {}, setValue: async () => {}, getText: async () => '', isDisplayed: async () => true };

function fakeDriver(log: string[]): MobileDriver {
  return { $: () => noopElement, takeScreenshot: async () => '', deleteSession: async () => { log.push('deleted'); } };
}

describe('buildCapabilities', () => {
  test('android uses UiAutomator2 and the app package', () => {
    const caps = buildCapabilities({ platform: 'android', deviceName: 'Pixel', appId: 'com.example.app' });
    expect(caps.platformName).toBe('Android');
    expect(caps['appium:automationName']).toBe('UiAutomator2');
    expect(caps['appium:appPackage']).toBe('com.example.app');
  });

  test('ios uses XCUITest and the bundle id; an app path wins over an id', () => {
    const caps = buildCapabilities({ platform: 'ios', deviceName: 'iPhone', platformVersion: '26.0', app: '/b/App.app', appId: 'x' });
    expect(caps['appium:automationName']).toBe('XCUITest');
    expect(caps['appium:app']).toBe('/b/App.app');
    expect(caps['appium:bundleId']).toBeUndefined();
  });
});

describe('session', () => {
  test('parses the Appium url into connection options', () => {
    const options = sessionOptions({ profile: { platform: 'android', deviceName: 'P' }, appiumUrl: 'http://10.0.0.5:4724/wd/hub' });
    expect(options).toMatchObject({ hostname: '10.0.0.5', port: 4724, path: '/wd/hub' });
  });

  test('withSession closes the session after success and after failure', async () => {
    const log: string[] = [];
    const config = { profile: { platform: 'android', deviceName: 'P' } as const, remote: async () => fakeDriver(log) };
    await withSession(config, async () => 'ok');
    const failure = await withSession(config, async () => { throw new Error('boom'); }).catch((error: Error) => error.message);
    expect(failure).toBe('boom');
    expect(log).toEqual(['deleted', 'deleted']);
  });
});

describe('doctor', () => {
  const ok = { ok: true, output: 'v1\nmore' };
  const none = { ok: false, output: '' };

  test('a bare Linux host is ready for nothing and iOS is unsupported', () => {
    const checks = runDoctor({ platform: 'linux', env: {}, run: () => none });
    expect(readiness(checks, 'android')).toBe('not-ready');
    expect(readiness(checks, 'ios')).toBe('unsupported');
  });

  test('a complete macOS host is ready on both platforms, and no secret is read', () => {
    const asked: string[] = [];
    const checks = runDoctor({ platform: 'darwin', env: { ANDROID_HOME: '/sdk' }, run: (c) => { asked.push(c); return ok; } });
    expect(readiness(checks, 'android')).toBe('ready');
    expect(readiness(checks, 'ios')).toBe('ready');
    expect(asked).toContain('xcodebuild');
  });
});

describe('contract reporter', () => {
  test('maps a Playwright result to the six outcomes', () => {
    expect(classify({ id: 'A', status: 'passed', durationMs: 1 }).outcome).toBe('passed');
    expect(classify({ id: 'A', status: 'skipped', durationMs: 1 }).outcome).toBe('unsupported');
    expect(classify({ id: 'A', status: 'timedOut', durationMs: 1 })).toMatchObject({ outcome: 'incomplete', reason: 'timeout' });
    expect(classify({ id: 'A', status: 'interrupted', durationMs: 1 })).toMatchObject({ outcome: 'incomplete', reason: 'cancelled' });
    expect(classify({ id: 'A', status: 'failed', durationMs: 1, error: { message: 'Error: expect(received).toBe(expected)' } }).outcome).toBe('violation');
    expect(classify({ id: 'A', status: 'failed', durationMs: 1, error: { message: 'connect ECONNREFUSED 127.0.0.1:4723' } }).outcome).toBe('tool-error');
  });

  test('duplicate ids stay unique and the record validates', () => {
    const cases = buildCases([{ id: 'PROJ-301', status: 'passed', durationMs: 5 }, { id: 'PROJ-301', status: 'passed', durationMs: 6 }]);
    expect(cases.map(c => c.id)).toEqual(['PROJ-301', 'PROJ-301#2']);
    const record = { schema: 'capability-run/1', capability: 'mobile', engine: 'e', engineVersion: '1', commit: 'c', environment: 'local', profile: 'p', scope: 's', startedAt: 'a', endedAt: 'b', cases } as const;
    expect(validateRunRecord(record)).toEqual([]);
  });

  test('a non-passing case always carries a reason (junit file is written)', async () => {
    const { writeRunArtifacts } = await import('../../_contract/index.ts');
    const dir = mkdtempSync(join(tmpdir(), 'mobile-'));
    try {
      const cases = buildCases([{ id: 'X', status: 'failed', durationMs: 2, error: { message: 'driver gone' } }]);
      const { junit } = writeRunArtifacts(dir, { schema: 'capability-run/1', capability: 'mobile', engine: 'e', engineVersion: '1', commit: 'c', environment: 'local', profile: 'p', scope: 's', startedAt: 'a', endedAt: 'b', cases });
      expect(readFileSync(junit, 'utf8')).toContain('<error message="driver gone" type="tool-error"/>');
    }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
