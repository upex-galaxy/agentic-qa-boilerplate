import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { format, resolveConfig } from 'prettier';
import { CLAUDE_SETTINGS_FILE, mergeHookGroups, mergePermissionLists } from './updater-settings';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

type Indent = 2 | 4 | '\t';

function write(root: string, relativePath: string, contents: string): void {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents);
}

type Via = 'permissions' | 'hooks';

const UPSTREAM_HOOK_GROUP = { matcher: 'Bash(fe+x)', hooks: [{ type: 'command', command: 'echo "one+two" type+script \\e+1 é😀' }] };

function mergeVia(via: Via, data: Record<string, unknown>, indent: Indent): string {
  const root = mkdtempSync(join(tmpdir(), 'updater settings layout '));
  temporaryRoots.push(root);
  const upstream = via === 'permissions' ? { permissions: { allow: ['Read', 'Skill(acli)'] } } : { hooks: { PostToolUse: [UPSTREAM_HOOK_GROUP] } };
  write(join(root, 'upstream'), CLAUDE_SETTINGS_FILE, `${JSON.stringify(upstream, null, 2)}\n`);
  write(join(root, 'project'), CLAUDE_SETTINGS_FILE, `${JSON.stringify(data, null, indent)}\n`);
  const { merged } = via === 'permissions'
    ? mergePermissionLists(join(root, 'project'), join(root, 'upstream'))
    : mergeHookGroups(join(root, 'project'), join(root, 'upstream'));
  if (merged === null) { throw new Error('the merge added nothing'); }
  return merged;
}

const mergeWithSkill = (data: Record<string, unknown>, indent: Indent): string => mergeVia('permissions', data, indent);

function expectedData(via: Via, data: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(data);
  if (via === 'permissions') {
    const permissions = out.permissions as { allow: string[] };
    permissions.allow = [...permissions.allow, 'Skill(acli)'];
  }
  else {
    const hooks = (out.hooks ?? {}) as Record<string, unknown[]>;
    hooks.PostToolUse = [...(hooks.PostToolUse ?? []), UPSTREAM_HOOK_GROUP];
    out.hooks = hooks;
  }
  return out;
}

async function prettierWrites(text: string, indent: Indent): Promise<string> {
  const config = await resolveConfig(resolve(import.meta.dir, '..', '..', '.claude', 'settings.json'));
  return format(text, { ...config, parser: 'json', ...(indent === '\t' ? { useTabs: true } : { useTabs: false, tabWidth: indent }) });
}

function firstDifference(ours: string, theirs: string): string {
  const a = ours.split('\n');
  const b = theirs.split('\n');
  const at = a.findIndex((line, i) => line !== b[i]);
  return `line ${at + 1}\n  merge:    ${JSON.stringify(a[at])}\n  prettier: ${JSON.stringify(b[at])}`;
}

const INDENTS: Indent[] = [2, 4, '\t'];
const indentName = (indent: Indent): string => indent === '\t' ? 'tabs' : `${indent} spaces`;

/** Null when the merge wrote exactly what prettier writes for the data it should hold; else the first differing line. */
async function mismatch(via: Via, data: Record<string, unknown>, indent: Indent): Promise<string | null> {
  const merged = mergeVia(via, data, indent);
  const expected = await prettierWrites(`${JSON.stringify(expectedData(via, data), null, indent)}\n`, indent);
  return merged === expected ? null : firstDifference(merged, expected);
}

describe('a merged settings file keeps every text value byte for byte', () => {
  const REPORTED = {
    permissions: { allow: ['Read', 'Bash(git commit -m "fe+x")'] },
    env: { SOME: 'one+two', LIST: 'type+script' },
    nums: [1e21, 2],
  };

  for (const indent of INDENTS) {
    test(`${indentName(indent)}: the reported file keeps one+two, type+script and fe+x, and spells 1e21 as prettier does`, async () => {
      const merged = mergeWithSkill(REPORTED, indent);
      expect(JSON.parse(merged)).toEqual(expectedData('permissions', REPORTED));
      expect(merged).toContain('"one+two"');
      expect(merged).toContain('"type+script"');
      expect(merged).toContain('"Bash(git commit -m \\"fe+x\\")"');
      expect(merged).toContain('"nums": [1e21, 2]');
      expect(await mismatch('permissions', REPORTED, indent)).toBeNull();
    });

    test(`${indentName(indent)}: the hook merge keeps e+ in the project's commands, matchers and keys and in upstream's command`, async () => {
      const data = {
        'k e+y': 'E+e+',
        'hooks': { PreToolUse: [{ matcher: 'Bash(fe+x)', hooks: [{ type: 'command', command: 'node "a e+b.js" --x=1e+5 \\"q\\"' }] }] },
      };
      const merged = mergeVia('hooks', data, indent);
      expect(JSON.parse(merged)).toEqual(expectedData('hooks', data));
      expect(await mismatch('hooks', data, indent)).toBeNull();
    });

    for (const columns of [99, 100, 101]) {
      test(`${indentName(indent)}: a string list holding e+ whose one row would be ${columns} columns`, async () => {
        const padWidth = indent === 4 ? 4 : 2;
        const keyWidth = '"words": '.length;
        const budget = columns - padWidth - keyWidth - '["", ""]'.length;
        const half = 'ae+'.repeat(40).slice(0, Math.floor(budget / 2));
        const rest = 'E+e+'.repeat(40).slice(0, budget - half.length);
        for (const words of [[half + rest], [half, rest], [half, 'e+', rest.slice(4)]]) {
          const data = { permissions: { allow: ['Read', 'e+'] }, words, mixed: [1e21, half, null, 2.5e-7, rest] };
          expect(await mismatch('permissions', data, indent)).toBeNull();
        }
      });
    }
  }
});

describe('a merged settings file is byte-identical to what prettier writes', () => {
  test('the exact report: eight 9-digit ports and a last 8-digit one whose row is 100 columns stay on one row', async () => {
    const ports = [...Array.from<number>({ length: 8 }).fill(111111111), 22222222];
    const merged = mergeWithSkill({ permissions: { allow: ['Read'] }, ports }, 2);
    expect(merged).toBe(await prettierWrites(merged, 2));
    expect(merged).toContain(`"ports": [\n    ${ports.join(', ')}\n  ]`);
  });

  for (const indent of INDENTS) {
    for (const columns of [99, 100, 101]) {
      test(`${indentName(indent)}: a number list whose last row would be ${columns} columns`, async () => {
        const padWidth = indent === 4 ? 8 : 4;
        const lastDigits = columns - padWidth - 9 * 8 - 2 * 8;
        const ports = [...Array.from<number>({ length: 8 }).fill(111111111), Number('2'.repeat(lastDigits))];
        const merged = mergeWithSkill({ permissions: { allow: ['Read'] }, ports }, indent);
        expect(merged).toBe(await prettierWrites(merged, indent));
        const unit = indent === '\t' ? '\t' : ' '.repeat(indent);
        const rows = columns <= 100 ? [ports.join(', ')] : [`${ports.slice(0, 8).join(', ')},`, String(ports[8])];
        expect(merged).toContain(`"ports": [\n${rows.map(row => `${unit}${unit}${row}`).join('\n')}\n${unit}]`);
      });
    }
  }

  for (const indent of INDENTS) {
    test(`${indentName(indent)}: one, two and many elements, strings, mixed values and nested lists at the width boundary`, async () => {
      const shapes: Record<string, unknown>[] = [];
      for (let size = 60; size <= 104; size++) {
        const text = 'x'.repeat(size);
        shapes.push(
          { permissions: { allow: ['Read'] }, one: [text] },
          { permissions: { allow: ['Read'] }, two: [text.slice(0, size / 2), text.slice(size / 2)], after: 1 },
          { permissions: { allow: ['Read'] }, mixed: [1, text.slice(0, size - 20), null, true, 2.5] },
          { permissions: { allow: ['Read'] }, nested: { deeper: [[text.slice(0, size - 30)], [], {}] }, after: [] },
          { permissions: { allow: ['Read'] }, pairs: [[1, 2], [3, text.length]], wide: [text, text] },
          { permissions: { allow: ['Read'] }, many: Array.from({ length: size }, (_, i) => i * 7) },
          { permissions: { allow: ['Read'] }, deep: [[[1, 2], [3, size]]], exponents: [1e21, -2.5e30, 1.5e-7, size] },
        );
      }
      for (const data of shapes) {
        const merged = mergeWithSkill(data, indent);
        const expected = await prettierWrites(merged, indent);
        if (merged !== expected) { throw new Error(`${JSON.stringify(data)}\n${firstDifference(merged, expected)}`); }
      }
    });
  }
});

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = [...'abcdefghij XYZ-_/()*.:', 'e+', 'E+', '+', 'e', 'E', '"', '\\', '\n', '\x07', 'é', 'ñ', 'ü', '😀', '\u{2028}'];
type Kind = 'ints' | 'floats' | 'numbers' | 'strings' | 'mixed' | 'scalar' | 'nested' | 'object';
const KINDS: Kind[] = ['ints', 'floats', 'numbers', 'strings', 'mixed', 'scalar', 'nested', 'object'];

function randomValue(random: () => number, depth: number): unknown {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const int = (): number => {
    const magnitude = Math.floor(random() * 10 ** (1 + Math.floor(random() * 12)));
    return random() < 0.15 ? -magnitude : magnitude;
  };
  const float = (): number => random() < 0.05 ? pick([1e21, 1.5e-7, -2.5e30, 123e45]) : Number((random() * 10 ** Math.floor(random() * 8) * (random() < 0.2 ? -1 : 1)).toFixed(1 + Math.floor(random() * 5)));
  const string = (): string => Array.from({ length: Math.floor(random() * 30) }, () => pick(ALPHABET)).join('');
  const scalar = (): unknown => {
    const roll = random();
    if (roll < 0.4) { return int(); }
    if (roll < 0.55) { return float(); }
    if (roll < 0.85) { return string(); }
    return pick([true, false, null]);
  };
  const length = Math.floor(random() * (random() < 0.3 ? 40 : 12));
  const kind = pick(depth > 0 ? KINDS : KINDS.slice(0, 6));
  switch (kind) {
    case 'ints': return Array.from({ length }, int);
    case 'floats': return Array.from({ length }, float);
    case 'numbers': return Array.from({ length }, () => random() < 0.5 ? int() : float());
    case 'strings': return Array.from({ length }, string);
    case 'mixed': return Array.from({ length }, scalar);
    case 'scalar': return scalar();
    case 'nested': return Array.from({ length: Math.floor(random() * 4) }, () => randomValue(random, depth - 1));
    case 'object': return Object.fromEntries(Array.from({ length: Math.floor(random() * 4) }, (_, i) => [`k${i}${string().slice(0, 8)}`, randomValue(random, depth - 1)]));
  }
}

const PROPERTY_CASES = 3000;

function randomText(random: () => number): string {
  return Array.from({ length: Math.floor(random() * 30) }, () => ALPHABET[Math.floor(random() * ALPHABET.length)]!).join('');
}

describe('property: random settings files merge to exactly what prettier writes for the data they should hold', () => {
  test(`${PROPERTY_CASES} seeded shapes of integers, floats, strings (with e+, quotes, backslashes, unicode) and mixed lists at depth 0 to 3, through the permission and the hook merge, in tabs, 2 and 4 spaces`, async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= PROPERTY_CASES; seed++) {
      const random = seededRandom(seed);
      const indent = INDENTS[Math.floor(random() * INDENTS.length)]!;
      const via: Via = random() < 0.5 ? 'permissions' : 'hooks';
      const allow = ['Read', ...Array.from({ length: Math.floor(random() * 4) }, () => `Bash(${randomText(random)})`)];
      const data: Record<string, unknown> = { permissions: { allow } };
      const keys = 1 + Math.floor(random() * 4);
      for (let i = 0; i < keys; i++) { data[`key${i}${randomText(random).slice(0, 12)}${'x'.repeat(Math.floor(random() * 20))}`] = randomValue(random, 3); }
      if (via === 'hooks') {
        data.hooks = { PreToolUse: Array.from({ length: Math.floor(random() * 3) }, () => ({ matcher: randomText(random), hooks: [{ type: 'command', command: randomText(random) }] })) };
      }
      const difference = await mismatch(via, data, indent);
      if (difference !== null) { failures.push(`seed ${seed} (${indentName(indent)}, ${via}): ${difference}`); }
    }
    expect(failures.slice(0, 5).join('\n')).toBe('');
    expect(failures.length).toBe(0);
  }, 60_000);
});
