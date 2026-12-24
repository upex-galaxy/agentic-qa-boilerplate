import type { MobileDriver, MobileElement } from './types.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { validateRunRecord } from '../../_contract/index.ts';
import { waitForAppium } from './appium-ready.ts';
import { buildCapabilities } from './capabilities.ts';
import { appiumVersion, buildCases, classify } from './contract-reporter.ts';
import { NESTED_APPIUM, readiness, runDoctor } from './doctor.ts';
import { resolveProfile } from './profile.ts';
import { ScreenBase } from './screen-base.ts';
import { sessionOptions, withSession } from './session.ts';
import { pickSimulator } from './simulator.ts';
import { MOBILE_FIXTURE_TIMEOUT, SESSION_REQUEST_TIMEOUT, SIMULATOR_STARTUP_TIMEOUT, WDA_LAUNCH_TIMEOUT } from './timeouts.ts';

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

describe('appium probe', () => {
  const answering = (...ready: string[]) => (command: string) => ({ ok: ready.includes(command), output: command });

  test('the nested install is probed first and is enough', () => {
    const asked: string[] = [];
    const [appium] = runDoctor({ platform: 'linux', env: {}, run: (command) => { asked.push(command); return answering(NESTED_APPIUM)(command); } });
    expect(NESTED_APPIUM.replaceAll('\\', '/')).toEndWith('capabilities/mobile/node_modules/.bin/appium');
    expect(appium).toMatchObject({ id: 'appium', status: 'ok' });
    expect(asked).not.toContain('appium');
  });

  test('a global appium still counts, and neither is missing', () => {
    expect(runDoctor({ platform: 'linux', env: {}, run: answering('appium') })[0].status).toBe('ok');
    expect(runDoctor({ platform: 'linux', env: {}, run: answering() })[0].status).toBe('missing');
  });
});

describe('locators', () => {
  const asked: string[] = [];
  const driver: MobileDriver = { ...fakeDriver([]), $: (selector) => { asked.push(selector); return noopElement; } };
  const lookup = async (platform: 'android' | 'ios', find: (screen: ScreenBase) => Promise<void>) => {
    asked.length = 0;
    await find(new ScreenBase({ driver, platform }));
    return [...new Set(asked)];
  };

  test('an id is the resource-id on Android and the accessibility id on iOS', async () => {
    expect(await lookup('android', async s => s.tap('server-url-input'))).toEqual(['android=new UiSelector().resourceId("server-url-input")']);
    expect(await lookup('ios', async s => s.tap('server-url-input'))).toEqual(['~server-url-input']);
  });

  test('byAccessibilityId reaches a view that only has a contentDescription', async () => {
    expect(await lookup('android', async s => s.tap(s.byAccessibilityId('Server URL')))).toEqual(['~Server URL']);
    expect(await lookup('ios', async s => s.tap(s.byAccessibilityId('Server URL')))).toEqual(['~Server URL']);
  });

  test('a quote in an id cannot break out of the UiSelector', async () => {
    expect(await lookup('android', async s => s.tap('a"b'))).toEqual(['android=new UiSelector().resourceId("a\\"b")']);
  });
});

describe('device profile', () => {
  const devices = { ios: { platform: 'ios', deviceName: 'iPhone 17' } } as const;

  test('the environment overrides the version, the udid and the app', () => {
    expect(resolveProfile(devices, 'ios', {})).toEqual({ platform: 'ios', deviceName: 'iPhone 17' });
    expect(resolveProfile(devices, 'ios', { MOBILE_UDID: '', MOBILE_PLATFORM_VERSION: '', MOBILE_APP: '' })).toEqual({ platform: 'ios', deviceName: 'iPhone 17' });
    const caps = buildCapabilities(resolveProfile(devices, 'ios', { MOBILE_UDID: 'U-1', MOBILE_PLATFORM_VERSION: '26.5', MOBILE_APP: '/b/x.app' }));
    expect(caps).toMatchObject({ 'appium:udid': 'U-1', 'appium:platformVersion': '26.5', 'appium:app': '/b/x.app' });
  });

  test('no version in the profile sends none, and an unknown profile is named', () => {
    expect(buildCapabilities(resolveProfile(devices, 'ios', {}))['appium:platformVersion']).toBeUndefined();
    expect(() => resolveProfile(devices, 'tablet', {})).toThrow('tablet');
  });
});

describe('simulator', () => {
  const phone = (name: string, udid: string, isAvailable = true) => ({ name, udid, isAvailable });
  const list = {
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [phone('iPhone 17 Pro', 'PRO-265'), phone('iPhone 17', 'BASE-265')],
      'com.apple.CoreSimulator.SimRuntime.iOS-26-10': [phone('iPhone 17', 'OFF-2610', false)],
      'com.apple.CoreSimulator.SimRuntime.iOS-26-4-1': [phone('iPhone 17', 'BASE-2641')],
      'com.apple.CoreSimulator.SimRuntime.tvOS-26-9': [phone('iPhone 17', 'TV')],
    },
  };

  test('takes the exact device name on the newest available runtime', () => {
    expect(pickSimulator(list, { platform: 'ios', deviceName: 'iPhone 17' })).toEqual({ udid: 'BASE-265', version: '26.5' });
  });

  test('a pinned version or udid is honoured', () => {
    expect(pickSimulator(list, { platform: 'ios', deviceName: 'iPhone 17', platformVersion: '26.4.1' }).udid).toBe('BASE-2641');
    expect(pickSimulator(list, { platform: 'ios', deviceName: 'iPhone 17', udid: 'PRO-265' }).udid).toBe('PRO-265');
  });

  test('no match fails and lists what the runner has', () => {
    expect(() => pickSimulator(list, { platform: 'ios', deviceName: 'iPhone 17', platformVersion: '26.0' })).toThrow('iPhone 17 (iOS 26.5)');
  });
});

describe('cold start', () => {
  test('iOS gives the simulator and WebDriverAgent time, and Android sends neither capability', () => {
    expect(buildCapabilities({ platform: 'ios', deviceName: 'P' })).toMatchObject({
      'appium:wdaLaunchTimeout': WDA_LAUNCH_TIMEOUT,
      'appium:simulatorStartupTimeout': SIMULATOR_STARTUP_TIMEOUT,
    });
    expect(Object.keys(buildCapabilities({ platform: 'android', deviceName: 'P' })).join()).not.toContain('wda');
  });

  test('each layer waits longer than the one it contains', () => {
    const request = sessionOptions({ profile: { platform: 'ios', deviceName: 'P' } }).connectionRetryTimeout;
    expect(request).toBe(SESSION_REQUEST_TIMEOUT.ios);
    expect(request).toBeGreaterThanOrEqual(SIMULATOR_STARTUP_TIMEOUT + WDA_LAUNCH_TIMEOUT);
    expect(MOBILE_FIXTURE_TIMEOUT).toBeGreaterThan(request);
  });
});

describe('Appium readiness', () => {
  test('waits until /status says ready', async () => {
    let calls = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => {
        calls += 1;
        expect(new URL(request.url).pathname).toBe('/status');
        return calls < 3 ? new Response('starting', { status: 503 }) : Response.json({ value: { ready: true } });
      },
    });
    try {
      await waitForAppium(`http://127.0.0.1:${server.port}/`, { timeoutMs: 5000, intervalMs: 5 });
      expect(calls).toBe(3);
    }
    finally { await server.stop(true); }
  });

  test('a server that never answers is an error that names the address', async () => {
    const failure = await waitForAppium('http://127.0.0.1:1', { timeoutMs: 30, intervalMs: 5 }).catch((error: Error) => error.message);
    expect(failure).toContain('http://127.0.0.1:1/status');
  });
});

describe('contract reporter', () => {
  test('the engine version comes from the nested install when nothing sets it', () => {
    const root = mkdtempSync(join(tmpdir(), 'mobile-version-'));
    try {
      expect(appiumVersion(root, {})).toBe('unknown');
      mkdirSync(join(root, 'node_modules', 'appium'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'appium', 'package.json'), '{"version":"4.1.3"}');
      expect(appiumVersion(root, {})).toBe('4.1.3');
      expect(appiumVersion(root, { APPIUM_VERSION: '4.0.0' })).toBe('4.0.0');
    }
    finally { rmSync(root, { recursive: true, force: true }); }
  });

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
