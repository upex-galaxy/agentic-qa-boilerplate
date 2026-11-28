import { posix } from 'node:path';

import { globMatch } from './depth.ts';
import { git, showFile } from './git.ts';

const TOOL_CONFIGS = ['**/tsconfig*.json', '**/.oxlintrc*.json', '**/eslint.config*'];
const MAX_REACHED = 500;
const JSON_EXTENDS = /"extends"\s*:\s*("(?:[^"\\]|\\.)*"|\[[^\]]*\])/g;
const JSON_STRING = /"((?:[^"\\]|\\.)*)"/g;
const JS_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"`])(\.{1,2}\/[^'"`]+)\1/g;
const JSON_SUFFIXES = ['', '.json', '/tsconfig.json'];
const JS_SUFFIXES = ['', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json', '/index.js', '/index.mjs', '/index.ts'];

function inModules(path: string): boolean {
  return path.split('/').includes('node_modules');
}

function resolveIn(tree: Set<string>, from: string, spec: string, suffixes: string[]): string | null {
  const joined = posix.normalize(posix.join(posix.dirname(from), spec));
  if (joined.startsWith('../') || joined === '..' || inModules(joined)) { return null; }
  return suffixes.map(s => `${joined}${s}`).find(p => tree.has(p)) ?? null;
}

function references(path: string, text: string, tree: Set<string>): string[] {
  if (path.endsWith('.json')) {
    const specs = [...text.matchAll(JSON_EXTENDS)].flatMap(m => [...m[1].matchAll(JSON_STRING)].map(s => s[1]));
    return specs.filter(s => s.startsWith('.')).map(s => resolveIn(tree, path, s, JSON_SUFFIXES)).filter((p): p is string => p !== null);
  }
  return [...text.matchAll(JS_IMPORT)].map(m => resolveIn(tree, path, m[2], JS_SUFFIXES)).filter((p): p is string => p !== null);
}

export function reachedConfigs(cwd: string, ref: string): Map<string, string> {
  const tree = new Set(git(cwd, ['ls-tree', '-r', '--name-only', '-z', ref]).out.split('\0').filter(Boolean));
  const reached = new Map<string, string>();
  for (const root of [...tree].filter(f => !inModules(f) && TOOL_CONFIGS.some(g => globMatch(g, f)))) {
    const seen = new Set([root]);
    const queue = [root];
    while (queue.length > 0 && reached.size < MAX_REACHED) {
      const path = queue.shift()!;
      const text = showFile(cwd, ref, path);
      if (text === null) { continue; }
      for (const next of references(path, text, tree)) {
        if (seen.has(next)) { continue; }
        seen.add(next);
        queue.push(next);
        if (next !== root && !reached.has(next)) { reached.set(next, root); }
      }
    }
  }
  return reached;
}

export function withReachedConfigs(cwd: string, base: string, head: string, files: string[]): { files: string[], reasons: string[] } {
  const maps = [reachedConfigs(cwd, base), reachedConfigs(cwd, head)];
  const out = [...files];
  const reasons: string[] = [];
  for (const file of files) {
    const root = maps.map(m => m.get(file)).find((r): r is string => r !== undefined);
    if (root === undefined) { continue; }
    reasons.push(`${file} is reached from the tool config ${root} through extends or an import, so it takes the depth and checks of ${root}`);
    if (!out.includes(root)) { out.push(root); }
  }
  return { files: out, reasons };
}
