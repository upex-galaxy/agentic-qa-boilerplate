import type { Platform } from './types.ts';
import { join } from 'node:path';

export interface ProbeResult { ok: boolean, output: string }

export interface DoctorHost {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  run: (command: string, args: string[]) => ProbeResult
}

export type CheckStatus = 'ok' | 'missing' | 'unsupported';

export interface Check {
  id: string
  platform: Platform | 'both'
  status: CheckStatus
  detail: string
}

function probe(host: DoctorHost, id: string, platform: Check['platform'], command: string, args: string[], hint: string): Check {
  const result = host.run(command, args);
  return result.ok
    ? { id, platform, status: 'ok', detail: result.output.split('\n')[0].trim().slice(0, 120) }
    : { id, platform, status: 'missing', detail: hint };
}

function envCheck(host: DoctorHost, id: string, names: string[], hint: string): Check {
  const found = names.find(name => (host.env[name] ?? '') !== '');
  return found
    ? { id, platform: 'android', status: 'ok', detail: `${found} is set` }
    : { id, platform: 'android', status: 'missing', detail: hint };
}

export const NESTED_APPIUM = join(import.meta.dirname, '..', 'node_modules', '.bin', 'appium');

function appiumCheck(host: DoctorHost): Check {
  const nested = probe(host, 'appium', 'both', NESTED_APPIUM, ['--version'], '');
  return nested.status === 'ok'
    ? nested
    : probe(host, 'appium', 'both', 'appium', ['--version'], 'install Appium 4: bun install --cwd capabilities/mobile, then bunx --cwd capabilities/mobile appium driver install uiautomator2 / xcuitest');
}

/** Never reads a secret value: it checks names and tool answers only. */
export function runDoctor(host: DoctorHost, platforms: Platform[] = ['android', 'ios']): Check[] {
  const checks: Check[] = [appiumCheck(host)];
  if (platforms.includes('android')) {
    checks.push(
      probe(host, 'java', 'android', 'java', ['-version'], 'install a JDK 17 or newer'),
      envCheck(host, 'android-sdk', ['ANDROID_HOME', 'ANDROID_SDK_ROOT'], 'set ANDROID_HOME to the Android SDK folder'),
      probe(host, 'adb', 'android', 'adb', ['version'], 'put platform-tools of the Android SDK on PATH'),
      probe(host, 'emulator', 'android', 'emulator', ['-list-avds'], 'install the Android emulator and create one AVD (arm64-v8a image on Apple silicon)'),
    );
  }
  if (platforms.includes('ios')) {
    if (host.platform !== 'darwin') {
      checks.push({ id: 'xcode', platform: 'ios', status: 'unsupported', detail: 'iOS needs macOS; use the macOS runner of capability-mobile.yml' });
    }
    else {
      checks.push(
        probe(host, 'xcode', 'ios', 'xcodebuild', ['-version'], 'install Xcode and run xcode-select --install'),
        probe(host, 'simulator', 'ios', 'xcrun', ['simctl', 'list', 'devices', 'available'], 'install one simulator runtime in Xcode settings'),
      );
    }
  }
  return checks;
}

/** A platform is ready when none of its checks, nor a shared one, is missing. */
export function readiness(checks: Check[], platform: Platform): 'ready' | 'not-ready' | 'unsupported' {
  const mine = checks.filter(check => check.platform === platform || check.platform === 'both');
  if (mine.some(check => check.status === 'unsupported')) { return 'unsupported'; }
  return mine.some(check => check.status === 'missing') ? 'not-ready' : 'ready';
}
