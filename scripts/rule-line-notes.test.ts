import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { CRITICAL_RULES_FILE, DOCTRINE_FILE, ruleLinesFinding } from '../cli/lib/updater-doctrine.ts';
import { lintInstructions } from './lint-instructions.ts';

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'rule line notes '));
  temporaryRoots.push(root);
  return root;
}

function write(root: string, relativePath: string, contents: string): void {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents);
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

describe('the notes rebuild upstream\'s rule lines when applied in the order printed', () => {
  const REPO = join(import.meta.dir, '..');
  const UP = readFileSync(join(REPO, DOCTRINE_FILE), 'utf-8');
  const RULES_TEXT = readFileSync(join(REPO, CRITICAL_RULES_FILE), 'utf-8');
  const UP_LINES = UP.split('\n');
  const ruleLine = (n: number): number => UP_LINES.findIndex(l => l.startsWith(`${n}. **`));
  const RULE_NS = Array.from({ length: 18 }, (_, i) => i + 1).filter(n => ruleLine(n) !== -1);
  const lintRules = (text: string, _rules: string): string[] => {
    const root = temporaryRoot();
    cpSync(join(REPO, '.agents', 'instructions'), join(root, '.agents', 'instructions'), { recursive: true });
    cpSync(join(REPO, '.agents', 'project.yaml'), join(root, '.agents', 'project.yaml'));
    cpSync(join(REPO, 'package.json'), join(root, 'package.json'));
    write(root, DOCTRINE_FILE, text);
    return lintInstructions(root).findings.filter(f => f.kind === 'rule').map(f => `${f.line}: ${f.detail}`);
  };
  const rulesOf = (text: string): string[] => text.split('\n').filter(l => /^\d+\. \*\*/.test(l));

  function project(drop: number[], reword: number[] = []): string {
    const lines = UP_LINES.map((l, i) => {
      const n = RULE_NS.find(r => ruleLine(r) === i);
      if (n === undefined) { return l; }
      if (drop.includes(n)) { return null; }
      return reword.includes(n) ? l.replace(/\*\*: .*Full:/, '**: Reworded by the project. Full:') : l;
    });
    return lines.filter((l): l is string => l !== null).join('\n');
  }

  function applyNote(text: string, note: string): string {
    const lines = text.split('\n');
    for (const block of note.split('\n\n')) {
      const [head, ...body] = block.split('\n');
      const m = /^(Replace|Insert after|Insert before) line (\d+) of AGENTS\.md(?: with)?:$/.exec(head);
      if (m === null) {
        if (/^AGENTS\.md has no /.test(head)) { lines.push('', ...body); }
        continue;
      }
      const at = Number(m[2]);
      if (m[1] === 'Replace') { lines.splice(at - 1, 1, ...body); }
      else { lines.splice(m[1] === 'Insert after' ? at : at - 1, 0, ...body); }
    }
    return lines.join('\n');
  }

  function noteFor(text: string): string {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    write(root, DOCTRINE_FILE, text);
    write(root, CRITICAL_RULES_FILE, RULES_TEXT);
    write(upstream, DOCTRINE_FILE, UP);
    return ruleLinesFinding(root, upstream)!.note;
  }

  function noteFindingEvidence(text: string): string {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    write(root, DOCTRINE_FILE, text);
    write(root, CRITICAL_RULES_FILE, RULES_TEXT);
    write(upstream, DOCTRINE_FILE, UP);
    return ruleLinesFinding(root, upstream)!.evidence;
  }

  const cases: [string, number[], number[]][] = [
    ...RULE_NS.map((n): [string, number[], number[]] => [`rule ${n} missing`, [n], []]),
    ...RULE_NS.slice(1).map((n): [string, number[], number[]] => [`rules ${n - 1} and ${n} missing`, [n - 1, n], []]),
    ['rules 1, 5, 6 and 18 missing', [1, 5, 6, 18], []],
    ['rule 1 missing and rule 2 reworded', [1], [2]],
    ['rule 18 missing and rule 17 reworded', [18], [17]],
    ['the first and the last rule missing', [1, 18], []],
  ];

  test.each(cases)('%s: the result is byte-identical to upstream and passes the rule lint', (_name, drop, reword) => {
    const text = project(drop, reword);
    expect(lintRules(text, RULES_TEXT)).not.toEqual([]);
    const fixed = applyNote(text, noteFor(text));
    expect(fixed).toBe(UP);
    expect(lintRules(fixed, RULES_TEXT)).toEqual([]);
  });

  test('every rule line missing under the heading: insert them all after the heading, in rule order', () => {
    const text = project(RULE_NS);
    expect(rulesOf(text)).toEqual([]);
    const note = noteFor(text);
    const heading = text.split('\n').findIndex(l => /^## 1\. /.test(l)) + 1;
    expect(note.split('\n')[0]).toBe(`Insert after line ${heading} of AGENTS.md:`);
    const fixed = applyNote(text, note);
    expect(rulesOf(fixed)).toEqual(rulesOf(UP));
    expect(lintRules(fixed, RULES_TEXT)).toEqual([]);
  });

  test('the heading itself missing: the note says so and carries the heading and every line', () => {
    const text = project(RULE_NS).split('\n').filter(l => !/^## 1\. /.test(l)).join('\n');
    const note = noteFor(text);
    const headingLine = UP_LINES.find(l => /^## 1\. /.test(l))!;
    expect(note).toContain('AGENTS.md has no');
    expect(noteFindingEvidence(text)).not.toMatch(/rules 0/);
    expect(note).toContain(headingLine);
    const fixed = applyNote(text, note);
    expect(rulesOf(fixed)).toEqual(rulesOf(UP));
    expect(lintRules(fixed, RULES_TEXT)).toEqual([]);
  });

  test('a note with more than one place says to apply it in the order listed; a single place needs no header', () => {
    expect(noteFor(project([1, 18])).split('\n')[0]).toMatch(/in the order listed/);
    expect(noteFor(project([18])).split('\n')[0]).toMatch(/^Insert after line \d+ of AGENTS\.md:$/);
  });

  test('nothing missing: no note', () => {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    write(root, DOCTRINE_FILE, UP);
    write(root, CRITICAL_RULES_FILE, RULES_TEXT);
    write(upstream, DOCTRINE_FILE, UP);
    expect(ruleLinesFinding(root, upstream)).toBeNull();
  });
});
