import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import {
  DOCTRINE_FILE,
  DOCTRINE_LEDGER_FILE,
  doctrineDebtEvidence,
  readDoctrineLedger,
  reconcileDoctrineLedger,
  ruleLineFixes,
  ruleLinesFinding,
  runDoctrineLedger,
  writeDoctrineLedger,
} from './updater-doctrine';

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'updater doctrine '));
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

describe('the unresolved-doctrine ledger tracks content, not the sha marker', () => {
  test('a section upstream has and the project lacks opens an entry and keeps ageing', () => {
    const project = '# Memory\n\n## 1. RULES\n\nstuff\n';
    const upstream = '# Memory\n\n## 1. RULES\n\nstuff\n\n## 9. DOCTRINE\n\nnew rule\n';

    const first = reconcileDoctrineLedger(project, upstream, {}, '2026-01-01');
    expect(first.outstanding).toEqual(['9. DOCTRINE']);
    expect(first.ledger['9. DOCTRINE']).toEqual({ runs: 1, since: '2026-01-01' });

    // A later run with the section STILL absent ages the debt rather than
    // retiring it: this is the whole point, the sha marker would have stamped.
    const second = reconcileDoctrineLedger(project, upstream, first.ledger, '2026-02-02');
    expect(second.ledger['9. DOCTRINE']).toEqual({ runs: 2, since: '2026-01-01' });
    expect(doctrineDebtEvidence(second)).toContain('unresolved for 2 run(s), since 2026-01-01');
  });

  test('writing the section clears the entry, with no ceremony', () => {
    const upstream = '# Memory\n\n## 9. DOCTRINE\n\nnew rule\n';
    const before = reconcileDoctrineLedger('# Memory\n', upstream, {}, '2026-01-01');
    expect(before.outstanding).toEqual(['9. DOCTRINE']);

    // The project writes its own wording under the same heading. Present is
    // present: the ledger is about the rule existing, not about matching prose.
    const after = reconcileDoctrineLedger(
      '# Memory\n\n## 9. DOCTRINE\n\nour own wording for this rule\n',
      upstream,
      before.ledger,
      '2026-02-02',
    );
    expect(after.outstanding).toEqual([]);
    expect(after.resolved).toEqual(['9. DOCTRINE']);
    expect(doctrineDebtEvidence(after)).toBeNull();
  });

  test('a section the project already has never enters the ledger', () => {
    const debt = reconcileDoctrineLedger(
      '## 1. RULES\n\nmine\n',
      '## 1. RULES\n\ntheirs, worded differently\n',
      {},
      '2026-01-01',
    );
    // A body that differs is the project's own prose on a rule it DOES have.
    // The ordinary drift row covers that, once; the ledger stays out of it.
    expect(debt.outstanding).toEqual([]);
  });

  test('the row is one aggregated line: oldest first, capped list, and how to clear it', () => {
    const headings = Array.from({ length: 11 }, (_, i) => `## S${i}\n\nx\n`).join('\n');
    const debt = reconcileDoctrineLedger('# Memory\n', `# Memory\n\n${headings}`, { S0: { runs: 40, since: '2025-01-01' } }, '2026-01-01');
    const evidence = doctrineDebtEvidence(debt)!;
    expect(debt.outstanding[0]).toBe('S0'); // the oldest debt leads
    expect(evidence).toContain('11 doctrine section(s)');
    expect(evidence).toContain('unresolved for 41 run(s), since 2025-01-01');
    expect(evidence).toContain('+3 more'); // 8 listed, the rest counted
    expect(evidence).toContain('clears itself on the run that finds the section present');
    expect(evidence).toContain('"keep project" does not retire it');
  });

  test('the ledger round-trips on disk, and deletes itself once the debt is gone', () => {
    const root = temporaryRoot();
    writeDoctrineLedger(root, { A: { runs: 2, since: '2026-01-01' } });
    expect(readDoctrineLedger(root)).toEqual({ A: { runs: 2, since: '2026-01-01' } });
    writeDoctrineLedger(root, {});
    expect(existsSync(join(root, DOCTRINE_LEDGER_FILE))).toBe(false);
    // Corrupt or absent reads as no debt yet; the content rebuilds it.
    write(root, DOCTRINE_LEDGER_FILE, '{ not json');
    expect(readDoctrineLedger(root)).toEqual({});
  });

  test('runDoctrineLedger persists across runs and a dry run neither writes nor ages', () => {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    write(root, DOCTRINE_FILE, '# Memory\n\n## 1. RULES\n\nmine\n');
    write(upstream, DOCTRINE_FILE, '# Memory\n\n## 1. RULES\n\nmine\n\n## 9. DOCTRINE\n\nnew\n');

    expect(runDoctrineLedger(root, upstream, { today: '2026-01-01' })).toContain('unresolved for 1 run(s)');
    expect(runDoctrineLedger(root, upstream, { today: '2026-01-02' })).toContain('unresolved for 2 run(s)');
    // A preview must not age the debt it is only previewing, and must not write.
    expect(runDoctrineLedger(root, upstream, { today: '2026-01-03', dryRun: true })).toContain('unresolved for 2 run(s)');
    expect(readDoctrineLedger(root)['9. DOCTRINE'].runs).toBe(2);

    // Adopt the rule: the next run clears the row and removes the ledger file.
    write(root, DOCTRINE_FILE, '# Memory\n\n## 1. RULES\n\nmine\n\n## 9. DOCTRINE\n\nadopted\n');
    expect(runDoctrineLedger(root, upstream, { today: '2026-01-04' })).toBeNull();
    expect(existsSync(join(root, DOCTRINE_LEDGER_FILE))).toBe(false);
  });

  test('a missing copy on either side is silence, never a row', () => {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    expect(runDoctrineLedger(root, upstream)).toBeNull();
    write(upstream, DOCTRINE_FILE, '# Memory\n\n## 9. DOCTRINE\n\nnew\n');
    expect(runDoctrineLedger(root, upstream)).toBeNull();
  });

  test('against the split L0, only L0 headings are debt; old sections that moved into a synced section resolve', () => {
    const monolith = '# AGENTS.md\n\n## 1. CRITICAL RULES\n\nr\n\n## 9. LOCAL CONTEXT (PBI)\n\np\n\n## 12. MEMORY\n\nm\n';
    const l0 = '# AGENTS.md\n\n## LOAD PROTOCOL\n\nl\n\n## 1. CRITICAL RULES\n\nr\n\n## ROUTER\n\nt\n\n## 12. MEMORY\n\nm\n';
    const previous = { '4.5. HOST HARNESSES': { runs: 3, since: '2026-01-01' } };
    const debt = reconcileDoctrineLedger(monolith, l0, previous, '2026-02-01');
    expect(debt.outstanding.sort()).toEqual(['LOAD PROTOCOL', 'ROUTER']);
    expect(debt.resolved).toEqual(['4.5. HOST HARNESSES']);
  });
});

describe('critical rule lines a kept AGENTS.md must take from upstream', () => {
  const RULES = '# Critical rules\n\n## 1. Alpha\n\nKeep alpha always.\n\n## 2. Beta\n\nThe new beta text. More detail.\n\n## 3. Gamma\n\nGamma holds.\n';
  const UPSTREAM = [
    '# AGENTS.md',
    '',
    '## 1. CRITICAL RULES: ALWAYS APPLY',
    '',
    '1. **Alpha**: Keep alpha always. Full: agent-critical-rules.md#1',
    '2. **Beta**: The new beta text. Full: agent-critical-rules.md#2',
    '3. **Gamma**: Gamma holds. Full: agent-critical-rules.md#3',
    '',
    '## 2. NEXT',
    '',
  ].join('\n');
  const PROJECT = [
    '# AGENTS.md',
    '',
    'Project intro.',
    '',
    '## 1. CRITICAL RULES: ALWAYS APPLY',
    '',
    '1. **Alpha**: Keep alpha always. Full: agent-critical-rules.md#1',
    '2. **Beta**: The old beta text. Full: agent-critical-rules.md#2',
    '',
    '## 2. NEXT',
    '',
  ].join('\n');

  test('a stale line is replaced and a missing one inserted, each with upstream\'s line verbatim and its place', () => {
    expect(ruleLineFixes(PROJECT, UPSTREAM, RULES)).toEqual([
      { n: 2, action: 'replace', line: 8, text: '2. **Beta**: The new beta text. Full: agent-critical-rules.md#2' },
      { n: 3, action: 'insert', line: 8, text: '3. **Gamma**: Gamma holds. Full: agent-critical-rules.md#3' },
    ]);
  });

  test('a project line that still matches the rules file is left alone, even when worded unlike upstream\'s', () => {
    const own = PROJECT.replace('The old beta text.', 'More detail.').replace('## 2. NEXT', '3. **Gamma**: Gamma holds. Full: agent-critical-rules.md#3\n\n## 2. NEXT');
    expect(ruleLineFixes(own, UPSTREAM, RULES)).toEqual([]);
    expect(ruleLineFixes(PROJECT, UPSTREAM, null)).toEqual([]);
  });

  describe('a missing rule goes right after the closest earlier rule the project has, or before its first rule', () => {
    const RULES4 = `${RULES}\n## 4. Delta\n\nDelta holds.\n`;
    const LINE = ['', '1. **Alpha**: Keep alpha always. Full: agent-critical-rules.md#1', '2. **Beta**: The new beta text. Full: agent-critical-rules.md#2', '3. **Gamma**: Gamma holds. Full: agent-critical-rules.md#3', '4. **Delta**: Delta holds. Full: agent-critical-rules.md#4'];
    const doc = (ns: number[]): string => ['# AGENTS.md', '', '## 1. CRITICAL RULES: ALWAYS APPLY', '', ...ns.map(n => LINE[n]), '', '## 2. NEXT', ''].join('\n');
    const UP4 = doc([1, 2, 3, 4]);
    const noteOf = (ns: number[]): string => {
      const root = temporaryRoot();
      const upstream = temporaryRoot();
      write(root, DOCTRINE_FILE, doc(ns));
      write(root, '.agents/instructions/agent-critical-rules.md', RULES4);
      write(upstream, DOCTRINE_FILE, UP4);
      return ruleLinesFinding(root, upstream)!.note;
    };

    test('the first rule missing: insert before the first rule line the project has', () => {
      expect(ruleLineFixes(doc([2, 3, 4]), UP4, RULES4)).toEqual([{ n: 1, action: 'insert-before', line: 5, text: LINE[1] }]);
      expect(noteOf([2, 3, 4])).toBe(`Insert before line 5 of AGENTS.md:\n${LINE[1]}`);
    });

    test('a middle rule missing: insert after the rule before it', () => {
      expect(ruleLineFixes(doc([1, 2, 4]), UP4, RULES4)).toEqual([{ n: 3, action: 'insert', line: 6, text: LINE[3] }]);
      expect(noteOf([1, 2, 4])).toBe(`Insert after line 6 of AGENTS.md:\n${LINE[3]}`);
    });

    test('the last rule missing: insert after the project\'s last rule', () => {
      expect(ruleLineFixes(doc([1, 2, 3]), UP4, RULES4)).toEqual([{ n: 4, action: 'insert', line: 7, text: LINE[4] }]);
      expect(noteOf([1, 2, 3])).toBe(`Insert after line 7 of AGENTS.md:\n${LINE[4]}`);
    });

    test('two adjacent rules missing: one block, in rule order, at the same place', () => {
      expect(noteOf([1, 4])).toBe(`Insert after line 5 of AGENTS.md:\n${LINE[2]}\n${LINE[3]}`);
      expect(noteOf([3, 4])).toBe(`Insert before line 5 of AGENTS.md:\n${LINE[1]}\n${LINE[2]}`);
    });
  });

  test('the finding names instructions:check and carries the exact lines and where they go', () => {
    const root = temporaryRoot();
    const upstream = temporaryRoot();
    write(root, DOCTRINE_FILE, PROJECT);
    write(root, '.agents/instructions/agent-critical-rules.md', RULES);
    write(upstream, DOCTRINE_FILE, UPSTREAM);
    const found = ruleLinesFinding(root, upstream);
    expect(found!.evidence).toContain('bun run instructions:check');
    expect(found!.evidence).toContain('rules 2, 3');
    expect(found!.note).toContain('Replace line 8 of AGENTS.md with:\n2. **Beta**: The new beta text. Full: agent-critical-rules.md#2');
    expect(found!.note).toContain('Insert after line 8 of AGENTS.md:\n3. **Gamma**: Gamma holds. Full: agent-critical-rules.md#3');
    write(root, DOCTRINE_FILE, UPSTREAM);
    expect(ruleLinesFinding(root, upstream)).toBeNull();
  });

  test('this repo\'s own AGENTS.md holds against its own rules file, the way instructions:check reads it', () => {
    const repo = join(import.meta.dir, '..', '..');
    expect(ruleLinesFinding(repo, repo)).toBeNull();
    const agents = readFileSync(join(repo, DOCTRINE_FILE), 'utf8');
    const stale = agents.replace(/^(2\. \*\*[^*]+\*\*: )/m, '$1Something no rule says. ');
    expect(ruleLineFixes(stale, agents, readFileSync(join(repo, '.agents/instructions/agent-critical-rules.md'), 'utf8')).map(f => [f.n, f.action])).toEqual([[2, 'replace']]);
  });
});
