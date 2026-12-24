/**
 * @fileoverview `bun capabilities/security/core/cli.ts <command>`
 *
 *   doctor [--tools a,b|all]                      what is installed, runs nothing
 *   check  --target <name> [--active]             guard only, sends nothing
 *   http   --target <name> [--active]             built-in HTTP and API checks
 *   code   [--path .] [--tools a,b|all]           Semgrep/Opengrep, Gitleaks, OSV-Scanner
 *   dast   --target <name> [--tools a,b|all] [--active]   ZAP, Nuclei
 *
 * Every run takes [--out dir] [--strict]. Exit codes: 0 green, 1 the run is red,
 * 2 refused by the guard, 64 usage.
 */

import type { EngineId } from './finding.ts';
import type { EngineKind } from './manifest.ts';
import type { RunResult } from './run.ts';
import { join } from 'node:path';
import { ready, runDoctor } from './doctor.ts';
import { isEngineId, placeOf } from './finding.ts';
import { evaluateGuard, GuardRefusal, loadTargets } from './guard.ts';
import { engineEntry, ENGINES } from './manifest.ts';
import { loadPolicy } from './policy.ts';
import { redactText } from './redact.ts';
import { severityCounts } from './results.ts';
import { runCode, runDast, runHttp } from './run.ts';
import { PROJECT_ROOT, realExec } from './runners.ts';

class UsageError extends Error {}

const VALUE_FLAGS = new Set(['target', 'tools', 'path', 'out']);
const BOOL_FLAGS = new Set(['active', 'strict']);
const COMMANDS = ['doctor', 'check', 'http', 'code', 'dast'];
const PRINTED_FINDINGS = 40;

export function parseFlags(argv: string[]): { flags: Map<string, string>, bools: Set<string> } {
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].replace(/^--/, '');
    if (argv[i].startsWith('--') && BOOL_FLAGS.has(name)) { bools.add(name); continue; }
    const value = argv[i + 1];
    if (!argv[i].startsWith('--') || !VALUE_FLAGS.has(name)) { throw new UsageError(`unknown argument "${argv[i]}"`); }
    if (value === undefined || value.startsWith('--')) { throw new UsageError(`--${name} needs a value`); }
    flags.set(name, value);
    i += 1;
  }
  return { flags, bools };
}

export function selectEngines(raw: string | undefined, enabled: readonly EngineId[], kinds: readonly EngineKind[]): EngineId[] {
  const allowed = ENGINES.filter(e => kinds.includes(e.kind)).map(e => e.id);
  if (raw === 'all') { return allowed; }
  if (raw === undefined) { return allowed.filter(id => enabled.includes(id)); }
  const names = [...new Set(raw.split(',').map(name => name.trim()))];
  const wrong = names.filter(name => !isEngineId(name) || !allowed.includes(name));
  if (wrong.length > 0) { throw new UsageError(`--tools: ${wrong.join(', ')} not one of ${allowed.join(', ')}`); }
  return names.filter(isEngineId);
}

function print(name: string, result: RunResult): number {
  const lines = result.record.cases.map(c => `  ${c.outcome.padEnd(11)} ${c.id}: ${c.message ?? ''}`);
  console.log(`security ${name}: ${result.breaks ? 'RED' : 'green'} (${severityCounts(result.findings)})\n${lines.join('\n')}`);
  for (const f of result.findings.slice(0, PRINTED_FINDINGS)) { console.log(`  - ${f.severity.padEnd(8)} ${f.engine}/${f.ruleId}  ${placeOf(f)}  ${f.title} [${f.fingerprint}]`); }
  if (result.findings.length > PRINTED_FINDINGS) { console.log(`  ... ${result.findings.length - PRINTED_FINDINGS} more in findings.sarif`); }
  for (const limitation of result.record.limitations ?? []) { console.log(`  note: ${limitation}`); }
  console.log(`artifacts: ${result.outDir}`);
  return result.breaks ? 1 : 0;
}

async function dispatch(argv: string[]): Promise<number> {
  const [command = '', ...rest] = argv;
  if (!COMMANDS.includes(command)) { throw new UsageError(`unknown command "${command}"`); }
  const { flags, bools } = parseFlags(rest);
  const active = bools.has('active');
  const common = { outDir: flags.get('out'), strict: bools.has('strict') ? true : undefined };
  const target = (): string => {
    const name = flags.get('target');
    if (name === undefined) { throw new UsageError('--target is required'); }
    return name;
  };
  const engines = (...kinds: EngineKind[]): EngineId[] => {
    const chosen = selectEngines(flags.get('tools'), loadPolicy(join(PROJECT_ROOT, 'policy.yaml')).engines, kinds);
    if (chosen.length === 0) { throw new UsageError(`policy.yaml enables no ${kinds.join(' or ')} engine: add one to engines, or pass --tools`); }
    return chosen;
  };

  switch (command) {
    case 'doctor': {
      const checks = await runDoctor(engines('http', 'code', 'dast'), { env: process.env, which: b => Bun.which(b), exec: realExec });
      for (const check of checks) { console.log(`${check.status.padEnd(13)} ${engineEntry(check.engine).id}: ${check.detail}`); }
      return ready(checks) ? 0 : 1;
    }
    case 'check': {
      const verdict = evaluateGuard({ targets: loadTargets(join(PROJECT_ROOT, 'targets.yaml')), target: target(), active });
      if (!verdict.allowed) { throw new GuardRefusal(verdict); }
      console.log(`allowed: ${target()} (${active ? 'active' : 'passive'})`);
      return 0;
    }
    case 'http': return print('http', await runHttp({ ...common, target: target(), active }));
    case 'dast': return print('dast', await runDast({ ...common, target: target(), active, engines: engines('dast') }));
    default: return print('code', await runCode({ ...common, root: flags.get('path'), engines: engines('code') }));
  }
}

export async function main(argv: string[]): Promise<number> {
  try { return await dispatch(argv); }
  catch (error) {
    console.error(redactText(error instanceof Error ? error.message : String(error)));
    if (error instanceof GuardRefusal) { return 2; }
    if (error instanceof UsageError) {
      console.error('usage: cli.ts doctor|check|http|code|dast [--target name] [--tools a,b|all] [--path dir] [--active] [--out dir] [--strict]');
      return 64;
    }
    return 1;
  }
}

if (import.meta.main) { process.exit(await main(process.argv.slice(2))); }
