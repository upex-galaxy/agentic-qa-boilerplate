/**
 * @fileoverview `bun capabilities/performance/core/cli.ts <command>`
 *
 *   check --target <name> --profile <name>    guard only, starts nothing
 *   run   --target <name> --profile <name> [--scenario browse] [--out dir]
 *         [--time-scale 0.1] [--rate 5] [--otel]
 *
 * Exit codes: 0 green, 1 the run is red (violation, tool error, incomplete),
 * 2 refused by the guard, 64 usage.
 */

import { join } from 'node:path';
import { evaluateGuard, loadTargets } from './guard.ts';
import { isProfile, PROFILES } from './profiles.ts';
import { GuardRefusal, PERFORMANCE_ROOT, runPerformance } from './runner.ts';

export function parseFlags(argv: string[]): { flags: Map<string, string>, bools: Set<string> } {
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { throw new Error(`unexpected argument "${arg}"`); }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { bools.add(arg.slice(2)); }
    else { flags.set(arg.slice(2), next); i += 1; }
  }
  return { flags, bools };
}

function usage(): number {
  console.error('usage: cli.ts check|run --target <name> --profile <smoke|load|stress|spike|soak|breakpoint> [--scenario browse] [--out dir] [--time-scale n] [--rate n] [--otel]');
  return 64;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== 'check' && command !== 'run') { return usage(); }
  const { flags, bools } = parseFlags(rest);
  const target = flags.get('target');
  const profile = flags.get('profile');
  if (target === undefined || profile === undefined || !isProfile(profile)) {
    console.error(`--target and --profile (one of ${PROFILES.join(', ')}) are required`);
    return usage();
  }
  const positive = (name: string): number | undefined => {
    const raw = flags.get(name);
    if (raw === undefined) { return undefined; }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) { throw new Error(`--${name} must be a positive number`); }
    return value;
  };

  if (command === 'check') {
    const verdict = evaluateGuard({ targets: loadTargets(join(PERFORMANCE_ROOT, 'project', 'targets.yaml')), target, profile });
    if (verdict.allowed) { console.log(`allowed: ${target} at ${profile}`); return 0; }
    console.error(`refused:\n${verdict.reasons.map(r => `  - ${r}`).join('\n')}`);
    return 2;
  }

  try {
    const result = await runPerformance({
      target,
      profile,
      scenario: flags.get('scenario'),
      outDir: flags.get('out'),
      timeScale: positive('time-scale'),
      rate: positive('rate'),
      otel: bools.has('otel'),
    });
    const lines = result.record.cases.map(c => `${c.id}: ${c.outcome}`).join('\n  ');
    console.log(`\nperformance ${profile} on ${target}: ${result.breaks ? 'RED' : 'green'}\n  ${lines}\nartifacts: ${result.outDir}`);
    return result.breaks ? 1 : 0;
  }
  catch (error) {
    if (error instanceof GuardRefusal) { console.error(error.message); return 2; }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => process.exit(code), (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
