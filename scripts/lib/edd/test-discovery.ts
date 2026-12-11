import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { globMatch } from './depth.ts';
import { git } from './git.ts';

export const bunTestFilePattern = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

export function isTestFile(path: string): boolean {
  return bunTestFilePattern.test(path);
}

export interface ParsedTestCmd {
  runner: 'bun' | 'playwright' | 'unknown'
  cwd: string | null
  filters: string[]
  changed: boolean
}

const BUN_PRE_VALUE_FLAGS = new Set(['--cwd', '-c', '--config', '--env-file', '-r', '--preload', '-F', '--filter']);
const BUN_TEST_VALUE_FLAGS = new Set([
  '--cwd',
  '--reporter',
  '--reporter-outfile',
  '--timeout',
  '-t',
  '--test-name-pattern',
  '--rerun-each',
  '-r',
  '--preload',
  '-c',
  '--config',
  '--env-file',
  '--max-concurrency',
  '--seed',
  '--coverage-dir',
  '--coverage-reporter',
  '--coverage-threshold',
]);
const OTHER_TEST_RUNNERS = new Set(['vitest', 'jest', 'mocha', 'ava', 'pytest', 'tap']);
const SCRIPT_RUNNERS = new Set(['bun', 'npm', 'pnpm', 'yarn']);
const NPM_SHORT = new Set(['test', 'start', 'stop', 'restart']);
const MAX_SCRIPT_DEPTH = 10;

interface BunfigTest { root: string | null, ignore: string[] }

function normalizeDir(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function parseBunfigTest(cwd: string): BunfigTest {
  const path = join(cwd, 'bunfig.toml');
  if (!existsSync(path)) { return { root: null, ignore: [] }; }
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch { return { root: null, ignore: [] }; }
  let inTest = false;
  let root: string | null = null;
  const ignore: string[] = [];
  let collectingIgnore = false;
  let ignoreBuf = '';
  const flushIgnore = (chunk: string): void => {
    for (const m of chunk.matchAll(/"([^"]+)"|'([^']+)'/g)) {
      const v = m[1] ?? m[2];
      if (v) { ignore.push(v); }
    }
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') { continue; }
    if (collectingIgnore) {
      const end = line.indexOf(']');
      if (end >= 0) {
        ignoreBuf += ` ${line.slice(0, end)}`;
        flushIgnore(ignoreBuf);
        collectingIgnore = false;
        ignoreBuf = '';
      }
      else {
        ignoreBuf += ` ${line}`;
      }
      continue;
    }
    if (line.startsWith('[')) {
      inTest = line === '[test]';
      continue;
    }
    if (!inTest) { continue; }
    const rootMatch = /^root\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(line);
    if (rootMatch) { root = normalizeDir(rootMatch[1] ?? rootMatch[2] ?? '') || null; }
    const ignoreStart = /^(?:ignore|pathIgnorePatterns)\s*=\s*\[(.*)$/.exec(line);
    if (ignoreStart) {
      const rest = ignoreStart[1] ?? '';
      const end = rest.indexOf(']');
      if (end >= 0) {
        flushIgnore(rest.slice(0, end));
      }
      else {
        collectingIgnore = true;
        ignoreBuf = rest;
      }
    }
  }
  return { root, ignore };
}

export function testFiles(cwd: string): string[] {
  const r = git(cwd, ['ls-files', '-co', '--exclude-standard']);
  if (r.code !== 0) { return []; }
  const cfg = parseBunfigTest(cwd);
  return r.out
    .split('\n')
    .map(s => s.trim().replace(/\\/g, '/'))
    .filter(f => f !== '' && isTestFile(f))
    .filter((f) => {
      if (cfg.root !== null && f !== cfg.root && !f.startsWith(`${cfg.root}/`)) { return false; }
      if (cfg.ignore.some(pat => globMatch(pat, f) || f.startsWith(`${normalizeDir(pat)}/`))) { return false; }
      return true;
    })
    .sort();
}

export function readPackageScripts(cwd: string): Record<string, string> {
  const path = join(cwd, 'package.json');
  if (!existsSync(path)) { return {}; }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { scripts?: unknown };
    if (!raw?.scripts || typeof raw.scripts !== 'object' || Array.isArray(raw.scripts)) { return {}; }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.scripts as Record<string, unknown>)) {
      if (typeof v === 'string') { out[k] = v; }
    }
    return out;
  }
  catch {
    return {};
  }
}

function splitAndSegments(cmd: string): string[][] | null {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let has = false;
  let quote: string | null = null;
  const endWord = (): void => {
    if (has) { words.push(word); }
    word = '';
    has = false;
  };
  const endSegment = (): void => {
    endWord();
    if (words.length > 0) { segments.push(words); }
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote !== null) {
      if (ch === quote) { quote = null; }
      else if (ch === '\\' && quote === '"' && i + 1 < cmd.length) { word += cmd[++i]; }
      else {
        if (quote === '"' && (ch === '$' || ch === '`')) { return null; }
        word += ch;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') { quote = ch; has = true; }
    else if (ch === '\\' && i + 1 < cmd.length) { word += cmd[++i]; has = true; }
    else if (ch === '&' && cmd[i + 1] === '&') {
      endSegment();
      i++;
    }
    else if ('|;<>()`$&\n'.includes(ch)) { return null; }
    else if (/\s/.test(ch)) { endWord(); }
    else { word += ch; has = true; }
  }
  if (quote !== null) { return null; }
  endSegment();
  return segments.length > 0 ? segments : null;
}

function parseBunTestArgs(words: string[], start: number, initialCwd: string | null): ParsedTestCmd {
  let cwd = initialCwd;
  const filters: string[] = [];
  let changed = false;
  let afterDoubleDash = false;
  for (let i = start; i < words.length; i++) {
    const w = words[i];
    if (!afterDoubleDash && w === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && w.startsWith('-')) {
      if (w.startsWith('--cwd=')) {
        cwd = normalizeDir(w.slice('--cwd='.length)) || null;
        continue;
      }
      if (w === '--cwd' && i + 1 < words.length) {
        cwd = normalizeDir(words[++i]) || null;
        continue;
      }
      if (w === '--bail' && i + 1 < words.length && /^\d+$/.test(words[i + 1])) {
        i++;
        continue;
      }
      if (w.includes('=')) { continue; }
      if (BUN_TEST_VALUE_FLAGS.has(w) && i + 1 < words.length) { i++; }
      continue;
    }
    if (w.includes('{changed}')) { changed = true; }
    else { filters.push(w); }
  }
  return { runner: 'bun', cwd, filters, changed };
}

function parsePlaywrightArgs(words: string[], start: number, initialCwd: string | null): ParsedTestCmd {
  let cwd = initialCwd;
  const filters: string[] = [];
  let changed = false;
  for (let i = start; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('-')) {
      if (w.startsWith('--cwd=')) { cwd = normalizeDir(w.slice('--cwd='.length)) || null; }
      else if (w === '--cwd' && i + 1 < words.length) { cwd = normalizeDir(words[++i]) || null; }
      else if (!w.includes('=') && ['-c', '--config', '--project', '--reporter', '-g', '--grep', '--grep-invert', '-j', '--workers', '--output'].includes(w) && i + 1 < words.length) { i++; }
      continue;
    }
    if (w.includes('{changed}')) { changed = true; }
    else { filters.push(w); }
  }
  return { runner: 'playwright', cwd, filters, changed };
}

function isEscaped(text: string, idx: number): boolean {
  let slashes = 0;
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) { slashes++; }
  return slashes % 2 === 1;
}

function findClosingDelimiter(text: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) { quote = null; }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === openCh) { depth++; }
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) { return i; }
    }
  }
  return -1;
}

function parseStaticStringTail(tail: string): string[] | null {
  const trimmed = tail.trim();
  if (trimmed === '' || trimmed === ',') { return []; }
  if (!/^,\s*(?:'[^'\\]*'|"[^"\\]*")(?:\s*,\s*(?:'[^'\\]*'|"[^"\\]*"))*(?:\s*,)?$/.test(trimmed)) { return null; }
  const out: string[] = [];
  for (const m of trimmed.matchAll(/'([^'\\]*)'|"([^"\\]*)"/g)) {
    const value = m[1] ?? m[2];
    if (value !== undefined) { out.push(value); }
  }
  return out;
}

function findEnclosingContext(text: string, idx: number): { kind: 'object' | 'call', index: number } | null {
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;
  for (let i = idx - 1; i >= 0; i--) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote && !isEscaped(text, i)) { quote = null; }
      continue;
    }
    if ((ch === '\'' || ch === '"' || ch === '`') && !isEscaped(text, i)) { quote = ch; continue; }
    if (ch === '}') { braceDepth++; }
    else if (ch === ')') { parenDepth++; }
    else if (ch === ']') { bracketDepth++; }
    else if (ch === '{') {
      if (braceDepth === 0) { return parenDepth === 0 && bracketDepth === 0 ? { kind: 'object', index: i } : null; }
      braceDepth--;
    }
    else if (ch === '(') {
      if (parenDepth === 0) { return braceDepth === 0 && bracketDepth === 0 ? { kind: 'call', index: i } : null; }
      parenDepth--;
    }
    else if (ch === '[') {
      if (bracketDepth === 0) { return null; }
      bracketDepth--;
    }
    else if (ch === ';' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      return null;
    }
  }
  return null;
}

function parseObjectCwd(body: string): { hasCwd: boolean, expr: string | null, unsafe: boolean } {
  const entries: string[] = [];
  let start = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== null) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) { quote = null; }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') { braceDepth++; }
    else if (ch === '}') { braceDepth--; }
    else if (ch === '(') { parenDepth++; }
    else if (ch === ')') { parenDepth--; }
    else if (ch === '[') { bracketDepth++; }
    else if (ch === ']') { bracketDepth--; }
    else if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      if (ch === ';') { return { hasCwd: false, expr: null, unsafe: true }; }
      if (ch === ',') {
        entries.push(body.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  entries.push(body.slice(start).trim());
  let hasCwd = false;
  let expr: string | null = null;
  for (const entry of entries) {
    if (entry === '') { continue; }
    if (entry.startsWith('...')) { return { hasCwd: false, expr: null, unsafe: true }; }
    if (entry === 'cwd') {
      hasCwd = true;
      expr = 'cwd';
      continue;
    }
    const m = /^(?:cwd|'cwd'|"cwd")\s*:([\s\S]+)$/.exec(entry);
    if (m) {
      hasCwd = true;
      expr = m[1].trim();
    }
  }
  return { hasCwd, expr, unsafe: false };
}

function isRootCwdExpr(expr: string, rootVars: Set<string>, fileDir: string, resolvedRoot: string, processCwdIsRoot: boolean): boolean {
  const trimmed = expr.trim();
  if (rootVars.has(trimmed)) { return true; }
  if (processCwdIsRoot && (trimmed === 'process.cwd()' || trimmed === '\'.\'' || trimmed === '"."' || trimmed === '\'./\'' || trimmed === '"./"')) { return true; }
  if (trimmed === 'import.meta.dir' || trimmed === '__dirname') { return resolve(fileDir) === resolvedRoot; }
  const call = /^(?:path\.)?(?:join|resolve)\(\s*(import\.meta\.dir|__dirname|process\.cwd\(\)|[A-Za-z_$][\w$]*)\s*(,[^)]*)?\)$/.exec(trimmed);
  if (!call) { return false; }
  const parts = parseStaticStringTail(call[2] ?? '');
  if (parts === null) { return false; }
  const baseExpr = call[1];
  let basePath: string | null = null;
  if (baseExpr === 'import.meta.dir' || baseExpr === '__dirname') { basePath = fileDir; }
  else if (baseExpr === 'process.cwd()') { basePath = processCwdIsRoot ? resolvedRoot : null; }
  else if (rootVars.has(baseExpr)) { basePath = resolvedRoot; }
  if (basePath === null) { return false; }
  return resolve(basePath, ...parts) === resolvedRoot;
}

function collectRootVars(text: string, fileDir: string, resolvedRoot: string, processCwdIsRoot: boolean): Set<string> {
  const counts = new Map<string, number>();
  const nonConst = new Set<string>();
  for (const m of text.matchAll(/\b(const|let|var)\s+([A-Za-z_$][\w$]*)\b/g)) {
    const kind = m[1];
    const name = m[2];
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (kind !== 'const') { nonConst.add(name); }
  }
  const paramNames = new Set<string>();
  const paramPattern = /^\s*(?:\.\.\.)?([a-z_$][\w$]*)/i;
  for (const m of text.matchAll(/\bfunction\b[^(]*\(([^()]*)\)/g)) {
    for (const p of m[1].split(',')) {
      const pm = paramPattern.exec(p);
      if (pm) { paramNames.add(pm[1]); }
    }
  }
  for (const m of text.matchAll(/\(([^()]*)\)\s*(?::[^=>{]+)?=>/g)) {
    for (const p of m[1].split(',')) {
      const pm = paramPattern.exec(p);
      if (pm) { paramNames.add(pm[1]); }
    }
  }
  const candidates: { name: string, expr: string }[] = [];
  for (const m of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)(?:\s*:\s*string)?\s*=\s*([^;\n]+)/g)) {
    const name = m[1];
    if (counts.get(name) !== 1 || nonConst.has(name) || paramNames.has(name)) { continue; }
    candidates.push({ name, expr: m[2].trim() });
  }
  const rootVars = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const { name, expr } of candidates) {
      if (rootVars.has(name)) { continue; }
      if (isRootCwdExpr(expr, rootVars, fileDir, resolvedRoot, processCwdIsRoot)) {
        rootVars.add(name);
        grew = true;
      }
    }
  }
  return rootVars;
}

function hasProvableRootCwd(text: string, openIdx: number, closeIdx: number, rootVars: Set<string>, fileDir: string, resolvedRoot: string, processCwdIsRoot: boolean): boolean {
  const ctx = findEnclosingContext(text, openIdx);
  if (ctx === null) { return false; }
  if (ctx.kind === 'object') {
    if (!/:\s*$/.test(text.slice(ctx.index + 1, openIdx))) { return false; }
    const objEnd = findClosingDelimiter(text, ctx.index, '{', '}');
    if (objEnd < closeIdx) { return false; }
    const parsed = parseObjectCwd(text.slice(ctx.index + 1, objEnd));
    if (parsed.unsafe || !parsed.hasCwd || parsed.expr === null) { return false; }
    return isRootCwdExpr(parsed.expr, rootVars, fileDir, resolvedRoot, processCwdIsRoot);
  }
  if (!/(?:^|[^\w$.])Bun\.(?:spawn|spawnSync)$/.test(text.slice(0, ctx.index).trimEnd())) { return false; }
  if (text.slice(ctx.index + 1, openIdx).trim() !== '') { return false; }
  const callEnd = findClosingDelimiter(text, ctx.index, '(', ')');
  if (callEnd < closeIdx) { return false; }
  const rest = text.slice(closeIdx + 1, callEnd).trim();
  if (rest === '' || rest === ',') { return processCwdIsRoot; }
  if (!rest.startsWith(',')) { return false; }
  const opts = rest.slice(1).trim().replace(/,\s*$/, '');
  if (!opts.startsWith('{') || findClosingDelimiter(opts, 0, '{', '}') !== opts.length - 1) { return false; }
  const parsed = parseObjectCwd(opts.slice(1, -1));
  if (parsed.unsafe) { return false; }
  if (!parsed.hasCwd) { return processCwdIsRoot; }
  return parsed.expr !== null && isRootCwdExpr(parsed.expr, rootVars, fileDir, resolvedRoot, processCwdIsRoot);
}

function scriptBunTests(filePath: string, initialCwd: string | null, repoRoot: string | null): ParsedTestCmd[] | null {
  if (!existsSync(filePath)) { return []; }
  let text: string;
  try {
    if (!statSync(filePath).isFile()) { return []; }
    text = readFileSync(filePath, 'utf8');
  }
  catch { return []; }
  const starts = [...text.matchAll(/\[\s*(?:'bun'|"bun")\s*,\s*(?:'test'|"test")(?=\s*[,\]])/g)];
  if (starts.length === 0) { return []; }
  if (repoRoot === null) { return null; }
  const resolvedRoot = resolve(repoRoot);
  const fileDir = dirname(filePath);
  const processCwdIsRoot = resolve(repoRoot, initialCwd ?? '.') === resolvedRoot && !/\bprocess\.chdir\b/.test(text);
  const rootVars = collectRootVars(text, fileDir, resolvedRoot, processCwdIsRoot);
  const out: ParsedTestCmd[] = [];
  for (const match of starts) {
    const openIdx = match.index;
    const closeIdx = findClosingDelimiter(text, openIdx, '[', ']');
    if (closeIdx < 0) { return null; }
    const args = parseStaticStringTail(text.slice(openIdx + match[0].length, closeIdx));
    if (args === null) { return null; }
    if (!hasProvableRootCwd(text, openIdx, closeIdx, rootVars, fileDir, resolvedRoot, processCwdIsRoot)) { return null; }
    out.push(parseBunTestArgs(args, 0, null));
  }
  return out;
}

function resolveSegment(words: string[], scripts: Record<string, string>, seen: Set<string>, depth: number, cwd: string | null): { kind: 'tests', parsed: ParsedTestCmd[] } | { kind: 'non-test' } | { kind: 'opaque' } {
  if (words.length === 0 || depth > MAX_SCRIPT_DEPTH) { return { kind: 'opaque' }; }
  const first = words[0];
  if (first === 'env' || /^\w+=/.test(first) || ['sh', 'bash', 'zsh'].includes(first)) { return { kind: 'opaque' }; }
  const bin = first.split('/').pop() ?? first;
  if (bin === 'bunx' || bin === 'npx') {
    const sub = words[1];
    if (sub === 'playwright' && words[2] === 'test') { return { kind: 'tests', parsed: [parsePlaywrightArgs(words, 3, null)] }; }
    if (sub && OTHER_TEST_RUNNERS.has(sub)) { return { kind: 'tests', parsed: [{ runner: 'unknown', cwd: null, filters: [], changed: words.some(w => w.includes('{changed}')) }] }; }
    return { kind: 'non-test' };
  }
  if (bin === 'playwright' && words[1] === 'test') { return { kind: 'tests', parsed: [parsePlaywrightArgs(words, 2, null)] }; }
  if (OTHER_TEST_RUNNERS.has(bin)) { return { kind: 'tests', parsed: [{ runner: 'unknown', cwd: null, filters: [], changed: words.some(w => w.includes('{changed}')) }] }; }
  if (!SCRIPT_RUNNERS.has(bin)) { return { kind: 'non-test' }; }
  let i = 1;
  const skipPreFlags = (current: string | null): string | null => {
    let next = current;
    while (i < words.length && words[i].startsWith('-')) {
      const w = words[i];
      if (w.startsWith('--cwd=')) { next = normalizeDir(w.slice('--cwd='.length)) || null; i++; continue; }
      if (w === '--cwd' && i + 1 < words.length) { next = normalizeDir(words[i + 1]) || null; i += 2; continue; }
      if (!w.includes('=') && BUN_PRE_VALUE_FLAGS.has(w) && i + 1 < words.length) { i += 2; continue; }
      i++;
    }
    return next;
  };
  let preCwd = skipPreFlags(null);
  if (i >= words.length) { return { kind: 'opaque' }; }
  if (bin === 'bun' && words[i] === 'test') {
    return { kind: 'tests', parsed: [parseBunTestArgs(words, i + 1, preCwd)] };
  }
  if (bin === 'bun' && (words[i] === 'x' || words[i] === 'exec')) {
    const sub = words[i + 1];
    if (sub === 'playwright' && words[i + 2] === 'test') { return { kind: 'tests', parsed: [parsePlaywrightArgs(words, i + 3, preCwd)] }; }
    if (sub && OTHER_TEST_RUNNERS.has(sub)) { return { kind: 'tests', parsed: [{ runner: 'unknown', cwd: preCwd, filters: [], changed: words.some(w => w.includes('{changed}')) }] }; }
    return { kind: 'non-test' };
  }
  const explicitRun = words[i] === 'run' || words[i] === 'run-script';
  if (explicitRun) {
    i++;
    preCwd = skipPreFlags(preCwd);
  }
  const target = words[i];
  if (target === undefined) { return { kind: 'opaque' }; }
  const targetDir = preCwd !== null && cwd !== null ? join(cwd, preCwd) : cwd;
  const targetScripts = preCwd !== null && cwd !== null && targetDir !== null ? readPackageScripts(targetDir) : scripts;
  const isScriptCall = explicitRun || (bin === 'npm' && NPM_SHORT.has(target)) || Object.hasOwn(targetScripts, target);
  if (!isScriptCall) {
    if (bin === 'bun') {
      const scriptPath = targetDir !== null ? join(targetDir, target) : null;
      const spawned = scriptPath !== null ? scriptBunTests(scriptPath, preCwd, cwd) : [];
      if (spawned === null) { return { kind: 'opaque' }; }
      return spawned.length > 0 ? { kind: 'tests', parsed: spawned } : { kind: 'non-test' };
    }
    return { kind: 'opaque' };
  }
  const seenKey = preCwd !== null && cwd !== null ? `${preCwd}:${target}` : target;
  if (!Object.hasOwn(targetScripts, target) || seen.has(seenKey)) { return { kind: 'opaque' }; }
  const nextSeen = new Set(seen);
  nextSeen.add(seenKey);
  const sub = parseTestSegmentsInternal(targetScripts[target], targetScripts, nextSeen, depth + 1, targetDir);
  if (sub === null) { return { kind: 'opaque' }; }
  if (preCwd === null) { return { kind: 'tests', parsed: sub }; }
  const baseCwd = preCwd;
  return {
    kind: 'tests',
    parsed: sub.map(p => ({ ...p, cwd: p.cwd ? normalizeDir(join(baseCwd, p.cwd)) : baseCwd })),
  };
}

function parseTestSegmentsInternal(cmd: string, scripts: Record<string, string>, seen: Set<string>, depth: number, cwd: string | null): ParsedTestCmd[] | null {
  const segs = splitAndSegments(cmd);
  if (segs === null) { return null; }
  const out: ParsedTestCmd[] = [];
  for (const words of segs) {
    const res = resolveSegment(words, scripts, seen, depth, cwd);
    if (res.kind === 'opaque') { return null; }
    if (res.kind === 'tests') { out.push(...res.parsed); }
  }
  return out;
}

export function parseTestSegments(cmd: string, scripts: Record<string, string> = {}, cwd: string | null = null): ParsedTestCmd[] | null {
  return parseTestSegmentsInternal(cmd, scripts, new Set(), 0, cwd);
}

export function parseTestCmd(cmd: string, scripts: Record<string, string> = {}, cwd: string | null = null): ParsedTestCmd | null {
  const segs = parseTestSegments(cmd, scripts, cwd);
  if (segs === null || segs.length === 0) { return null; }
  if (segs.length === 1) { return segs[0]; }
  const first = segs[0];
  if (!segs.every(s => s.runner === first.runner && s.cwd === first.cwd)) { return null; }
  const anyAll = segs.some(s => s.filters.length === 0 && !s.changed);
  return {
    runner: first.runner,
    cwd: first.cwd,
    filters: anyAll ? [] : [...new Set(segs.flatMap(s => s.filters))],
    changed: segs.some(s => s.changed),
  };
}

function hasDotSegment(path: string): boolean {
  return path.split('/').some(seg => seg.startsWith('.') && seg !== '.' && seg !== '..');
}

function matchesFilter(rel: string, rawFilter: string, baseDir: string | null): boolean {
  const normalizedRaw = rawFilter.replace(/\\/g, '/');
  const isPathPrefix = normalizedRaw.startsWith('./') || normalizedRaw.startsWith('/') || normalizedRaw.endsWith('/');
  if (isPathPrefix) {
    let target = normalizedRaw;
    if (isAbsolute(target) && baseDir !== null) {
      target = relative(baseDir, target).replace(/\\/g, '/');
    }
    target = normalizeDir(target);
    if (target === '' || target === '.') { return !hasDotSegment(rel); }
    return rel === target || rel.startsWith(`${target}/`);
  }
  return rel.includes(normalizedRaw);
}

function coveredOne(files: string[], parsed: ParsedTestCmd, cwd: string | null): string[] {
  const scopePrefix = parsed.cwd ? normalizeDir(parsed.cwd) : null;
  const baseDir = cwd !== null ? (scopePrefix ? join(cwd, scopePrefix) : cwd) : null;
  const scoped: { full: string, rel: string }[] = [];
  for (const full of files) {
    if (scopePrefix !== null) {
      if (!full.startsWith(`${scopePrefix}/`)) { continue; }
      scoped.push({ full, rel: full.slice(scopePrefix.length + 1) });
    }
    else {
      scoped.push({ full, rel: full });
    }
  }
  if (parsed.filters.length === 0) {
    return scoped.filter(({ rel }) => !hasDotSegment(rel)).map(({ full }) => full);
  }
  return scoped
    .filter(({ rel }) => parsed.filters.some(f => matchesFilter(rel, f, baseDir)))
    .map(({ full }) => full);
}

export function covered(files: string[], parsed: ParsedTestCmd | ParsedTestCmd[], cwd: string | null = null): string[] {
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const hit = new Set<string>();
  for (const item of list) {
    for (const f of coveredOne(files, item, cwd)) { hit.add(f); }
  }
  return files.filter(f => hit.has(f));
}
