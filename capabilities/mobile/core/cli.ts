import type { Devices } from './profile.ts';
import type { SimctlList } from './simulator.ts';
import type { Platform } from './types.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { explicitCapabilities } from '../../../cli/lib/capability-selection.ts';
import { waitForAppium } from './appium-ready.ts';
import { readiness, runDoctor } from './doctor.ts';
import { resolveProfile } from './profile.ts';
import { pickSimulator } from './simulator.ts';
import { APPIUM_READY_TIMEOUT } from './timeouts.ts';

const PLATFORMS: Platform[] = ['android', 'ios'];

export function doctorMain(argv: string[], root = process.cwd()): number {
  if (!explicitCapabilities(root).includes('mobile')) {
    console.log('mobile: not declared in capabilities, nothing to check');
    return 0;
  }
  const only = argv.find(arg => arg.startsWith('--platform='))?.split('=')[1];
  const platforms = PLATFORMS.filter(p => only === undefined || only === 'all' || only === p);
  const checks = runDoctor({
    platform: process.platform,
    env: process.env,
    run: (command, args) => {
      const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20000 });
      return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
    },
  }, platforms);
  for (const check of checks) { console.log(`${check.status.padEnd(11)} ${check.platform.padEnd(7)} ${check.id}: ${check.detail}`); }
  let red = false;
  for (const platform of platforms) {
    const state = readiness(checks, platform);
    console.log(`${platform}: ${state}`);
    if (state === 'not-ready') { red = true; }
  }
  return red ? 1 : 0;
}

function option(argv: string[], name: string, fallback: string): string {
  return argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
}

export async function waitAppiumMain(argv: string[]): Promise<number> {
  const seconds = Number(option(argv, 'timeout', String(APPIUM_READY_TIMEOUT / 1000)));
  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.error('--timeout is a number of seconds above 0');
    return 2;
  }
  try {
    console.log(`Appium is ready after ${await waitForAppium(option(argv, 'url', 'http://127.0.0.1:4723'), { timeoutMs: seconds * 1000 })} ms`);
    return 0;
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Prints only the UDID on stdout, so a workflow step can capture it. */
export function simulatorMain(argv: string[]): number {
  const devices = parse(readFileSync(join(import.meta.dirname, '..', 'project', 'devices.yaml'), 'utf8')) as Devices;
  const listed = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' });
  if (listed.status !== 0) {
    console.error('xcrun simctl did not answer: a simulator needs macOS with Xcode');
    return 1;
  }
  try {
    const profile = resolveProfile(devices, option(argv, 'profile', 'ios-simulator'));
    const { udid, version } = pickSimulator(JSON.parse(listed.stdout) as SimctlList, profile);
    console.error(`simulator: ${profile.deviceName}, iOS ${version}`);
    console.log(udid);
    return 0;
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const COMMANDS: Record<string, (argv: string[]) => number | Promise<number>> = {
  'doctor': argv => doctorMain(argv),
  'simulator': simulatorMain,
  'wait-appium': waitAppiumMain,
};

if (import.meta.main) {
  const [command = '', ...rest] = process.argv.slice(2);
  if (!Object.hasOwn(COMMANDS, command)) {
    console.error('usage: bun capabilities/mobile/core/cli.ts <doctor [--platform=android|ios|all] | wait-appium [--url=<server>] [--timeout=<seconds>] | simulator [--profile=<name>]>');
    process.exit(2);
  }
  void Promise.resolve(COMMANDS[command](rest)).then(code => process.exit(code));
}
