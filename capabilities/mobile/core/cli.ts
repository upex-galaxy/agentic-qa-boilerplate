import type { Platform } from './types.ts';
import { spawnSync } from 'node:child_process';
import { explicitCapabilities } from '../../../cli/lib/capability-selection.ts';
import { readiness, runDoctor } from './doctor.ts';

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

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'doctor') {
    console.error('usage: bun capabilities/mobile/core/cli.ts doctor [--platform=android|ios|all]');
    process.exit(2);
  }
  process.exit(doctorMain(rest));
}
