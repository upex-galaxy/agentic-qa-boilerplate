import type { EngineId } from './finding.ts';
import type { Exec, Which } from './runners.ts';
import { engineEntry } from './manifest.ts';
import { findBinary, versionOf } from './runners.ts';

export type CheckStatus = 'ok' | 'other-version' | 'missing';

export interface Check {
  engine: EngineId
  status: CheckStatus
  detail: string
}

export interface DoctorHost {
  env: Record<string, string | undefined>
  which: Which
  exec: Exec
}

/** Never reads a secret value: it asks each tool for its version and nothing else. */
export async function runDoctor(engines: readonly EngineId[], host: DoctorHost): Promise<Check[]> {
  return Promise.all(engines.map(async (engine): Promise<Check> => {
    const entry = engineEntry(engine);
    if (entry.binaries.length === 0) { return { engine, status: 'ok', detail: entry.install }; }
    const binary = findBinary(engine, host.which, host.env);
    if (binary === null) { return { engine, status: 'missing', detail: entry.install }; }
    if (engine === 'zap') {
      const daemon = await host.exec([binary, 'info'], { timeoutMs: 20_000 });
      return daemon.code === 0
        ? { engine, status: 'ok', detail: `Docker answers; image ${entry.image?.split('@')[0]}` }
        : { engine, status: 'missing', detail: 'Docker is installed but its daemon does not answer: start it' };
    }
    const version = await versionOf(engine, binary, host.exec);
    return version === entry.testedVersion
      ? { engine, status: 'ok', detail: `${binary} ${version}` }
      : { engine, status: 'other-version', detail: `${binary} ${version} (tested with ${entry.testedVersion})` };
  }));
}

export function ready(checks: readonly Check[]): boolean {
  return checks.every(check => check.status !== 'missing');
}
