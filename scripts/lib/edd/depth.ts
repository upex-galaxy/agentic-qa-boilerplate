import type { AgenticCheck, Contract, Depth } from './contract.ts';

import { DEPTHS, inStage } from './contract.ts';
import { isTestFile } from './test-discovery.ts';

export function depthRank(d: Depth): number {
  return DEPTHS.indexOf(d);
}

export function maxDepth(a: Depth, b: Depth): Depth {
  return depthRank(a) >= depthRank(b) ? a : b;
}

export function globMatch(pattern: string, file: string): boolean {
  return new Bun.Glob(pattern).match(file);
}

export function fileDepth(file: string, depth: Contract['depth']): { depth: Depth, rule: number | null } {
  const i = depth.rules.findIndex(r => r.paths.some(p => globMatch(p, file)));
  return i < 0 ? { depth: depth.default, rule: null } : { depth: depth.rules[i].depth, rule: i + 1 };
}

const MAX_REASONS = 20;

export function changeDepth(files: string[], depth: Contract['depth'], raise: Depth | null = null): { depth: Depth, reasons: string[] } {
  const each = files.map(f => ({ file: f, ...fileDepth(f, depth) }));
  let d: Depth = 'none';
  for (const e of each) { d = maxDepth(d, e.depth); }
  const top = each.filter(e => e.depth === d);
  const reasons = top.slice(0, MAX_REASONS).map(e => `${e.file} -> ${e.rule === null ? 'default' : `rule ${e.rule}`} (${e.depth})`);
  if (top.length > MAX_REASONS) { reasons.push(`... and ${top.length - MAX_REASONS} more at ${d}`); }
  if (raise !== null && depthRank(raise) > depthRank(d)) {
    reasons.push(`raised to ${raise} by --depth`);
    d = raise;
  }
  return { depth: d, reasons };
}

export function raiseForGateKeys(d: { depth: Depth, reasons: string[] }, keys: string[]): { depth: Depth, reasons: string[] } {
  if (keys.length === 0 || depthRank(d.depth) >= depthRank('standard')) { return d; }
  return { depth: 'standard', reasons: [...d.reasons, `gate keys changed (${keys.join(', ')}) -> standard`] };
}

function matches(c: AgenticCheck, file: string): boolean {
  return !c.paths || c.paths.some(p => globMatch(p, file));
}

function touches(c: AgenticCheck, files: string[] | null): boolean {
  return !c.paths || files === null || files.some(f => matches(c, f));
}

export function routedTestFiles(files: string[], testRuns: AgenticCheck[]): string[] {
  return files.filter(f => isTestFile(f) && testRuns.some(r => r.kind === 'test-run' && matches(r, f)));
}

export function requiredAgentic(agentic: AgenticCheck[], depth: Depth, files: string[] | null = null, stages: readonly string[] = ['change']): AgenticCheck[] {
  if (depth === 'none') { return []; }
  const staged = agentic.filter(c => inStage(c, stages));
  const testRuns = staged.filter(c => c.kind === 'test-run');
  const routed = files === null ? [] : routedTestFiles(files, testRuns);
  const rest = files === null ? null : files.filter(f => !routed.includes(f));
  const required = new Set<AgenticCheck>();
  const swapped = new Set<string>();
  for (const c of staged) {
    if (depthRank(c.min_depth) > depthRank(depth)) { continue; }
    if (c.kind === 'test-run' || routed.length === 0) {
      if (touches(c, files)) { required.add(c); }
      continue;
    }
    if (rest !== null && rest.length > 0 && touches(c, rest)) { required.add(c); }
    for (const f of routed.filter(t => matches(c, t))) { swapped.add(f); }
  }
  for (const r of testRuns) {
    if ([...swapped].some(f => matches(r, f))) { required.add(r); }
  }
  return staged.filter(c => required.has(c));
}

export function gatePathsTouched(files: string[], paths: string[]): string[] {
  return files.filter(f => paths.some(p => globMatch(p, f)));
}
