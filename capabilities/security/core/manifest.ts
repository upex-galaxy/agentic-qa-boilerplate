import type { EngineId } from './finding.ts';
import manifest from '../manifest.json';

export type EngineKind = 'http' | 'code' | 'dast';

export interface EngineEntry {
  id: EngineId
  kind: EngineKind
  tool: string
  testedVersion: string
  binaries: string[]
  binEnv: string | null
  image?: string
  install: string
}

export const ENGINES = manifest.engines as EngineEntry[];
export const CHECKS = manifest.checks;

export function engineEntry(id: EngineId): EngineEntry {
  const entry = ENGINES.find(e => e.id === id);
  if (entry === undefined) { throw new Error(`manifest.json has no engine "${id}"`); }
  return entry;
}
