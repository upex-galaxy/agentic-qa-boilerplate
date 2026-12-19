import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import {
  canonicalMcpHarness,
  declaredHarnesses,
  detectHarnesses,
  HARNESS_FILES,
  HARNESSES,
  harnessOfPath,
  skippedHarnessNotes,
  withHarnesses,
} from './harness-selection.ts';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) { rmSync(roots.pop()!, { recursive: true, force: true }); }
});

function fixture(files: readonly string[], yaml?: string, packageName = 'my-qa-project'): string {
  const root = mkdtempSync(join(tmpdir(), 'harness selection '));
  roots.push(root);
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  write('package.json', JSON.stringify({ name: packageName }));
  for (const file of files) { write(file, '{}\n'); }
  if (yaml !== undefined) { write('.agents/project.yaml', yaml); }
  return root;
}

const ALL_FILES = HARNESSES.flatMap(h => [...HARNESS_FILES[h]]);

describe('declaredHarnesses', () => {
  test('the boilerplate checks every harness, whatever its yaml and its files say', () => {
    const root = fixture(HARNESS_FILES.claude, 'harnesses: [claude]\n', 'agentic-qa-boilerplate');
    expect(declaredHarnesses(root)).toMatchObject({ harnesses: [...HARNESSES], skipped: [], source: 'boilerplate' });
  });

  test('an explicit list wins over the files present, in its own order', () => {
    const root = fixture(ALL_FILES, 'harnesses: [codex, opencode]\n');
    expect(declaredHarnesses(root)).toMatchObject({ harnesses: ['codex', 'opencode'], skipped: ['claude', 'pi', 'antigravity', 'copilot'], source: 'declared', warnings: [] });
  });

  test('absent or null detects: a harness is in use while ANY of its files exists', () => {
    const claudeOnly = fixture([...HARNESS_FILES.claude, '.codex/hooks.json']);
    expect(declaredHarnesses(claudeOnly)).toMatchObject({ harnesses: ['claude', 'codex'], skipped: ['opencode', 'pi', 'antigravity', 'copilot'], source: 'detected' });
    const nullKey = fixture(HARNESS_FILES.opencode, 'project:\n  project_name: X\nharnesses: null\n');
    expect(declaredHarnesses(nullKey)).toMatchObject({ harnesses: ['opencode'], source: 'detected' });
  });

  test('Pi runtime state and its settings never put Pi in use; its own files do', () => {
    const runtime = fixture([...HARNESS_FILES.claude, '.pi/loops/loops-1.json', '.pi/tasks/t.json', '.pi/settings.json', '.pi/extensions/mine.js']);
    expect(declaredHarnesses(runtime)).toMatchObject({ harnesses: ['claude'], source: 'detected' });
    expect(declaredHarnesses(fixture(['.pi/mcp.json']))).toMatchObject({ harnesses: ['pi'], source: 'detected' });
    expect(declaredHarnesses(fixture(['.pi/extensions/agentic-qa.js']))).toMatchObject({ harnesses: ['pi'], source: 'detected' });
  });

  test('the shared .agents/ folder never puts Antigravity in use; its two files do', () => {
    const shared = fixture([...HARNESS_FILES.claude, '.agents/skills/x/SKILL.md', '.agents/hooks/personality-reinject.mjs', '.agents/project.yaml']);
    expect(declaredHarnesses(shared)).toMatchObject({ harnesses: ['claude'], skipped: expect.arrayContaining(['antigravity']), source: 'detected' });
    expect(declaredHarnesses(fixture(['.agents/mcp_config.json']))).toMatchObject({ harnesses: ['antigravity'], source: 'detected' });
    expect(declaredHarnesses(fixture(['.agents/hooks.json']))).toMatchObject({ harnesses: ['antigravity'], source: 'detected' });
    expect(harnessOfPath('.agents/hooks.json')).toBe('antigravity');
    expect(harnessOfPath('.agents/hooks/personality-reinject.mjs')).toBeNull();
  });

  test('only the two Copilot files put Copilot in use, never the rest of .github/', () => {
    const workflows = fixture([...HARNESS_FILES.claude, '.github/workflows/build.yml', '.github/ISSUE_TEMPLATE/bug.yml', '.github/copilot-instructions.md', '.github/copilot/settings.local.json', '.github/hooks/mine.json']);
    expect(declaredHarnesses(workflows)).toMatchObject({ harnesses: ['claude'], source: 'detected' });
    expect(declaredHarnesses(fixture(['.github/mcp.json']))).toMatchObject({ harnesses: ['copilot'], source: 'detected' });
    expect(declaredHarnesses(fixture(['.github/hooks/agentic-qa.json']))).toMatchObject({ harnesses: ['copilot'], source: 'detected' });
  });

  test('a fixture project that keeps no Copilot files skips it with one note', () => {
    const root = fixture([...HARNESS_FILES.claude, ...HARNESS_FILES.codex, '.github/workflows/build.yml']);
    const selected = declaredHarnesses(root);
    expect(selected.harnesses).toEqual(['claude', 'codex']);
    expect(selected.skipped).toContain('copilot');
    expect(skippedHarnessNotes(selected)).toContain('copilot: none of its files present, skipped');
  });

  test('nothing found checks every harness', () => {
    expect(declaredHarnesses(fixture([]))).toMatchObject({ harnesses: [...HARNESSES], source: 'fallback' });
  });

  test('unknown names are ignored with a warning; a list of nothing usable detects', () => {
    const typo = fixture(ALL_FILES, 'harnesses: [claude, cursor, claude]\n');
    const selected = declaredHarnesses(typo);
    expect(selected.harnesses).toEqual(['claude']);
    expect(selected.warnings).toEqual(['harnesses: ignored "cursor" (one of claude, opencode, codex, pi, antigravity, copilot)']);

    const scalar = declaredHarnesses(fixture(HARNESS_FILES.codex, 'harnesses: codex\n'));
    expect(scalar).toMatchObject({ harnesses: ['codex'], source: 'detected' });
    expect(scalar.warnings[0]).toContain('must be a list');
  });
});

describe('helpers', () => {
  test('detection reads the versioned files only', () => {
    expect(detectHarnesses(fixture(['.opencode/plugins/personality-reinject.js']))).toEqual(['opencode']);
  });

  test('Claude stays the canonical MCP host while in use; otherwise the first declared harness', () => {
    expect(canonicalMcpHarness(['codex', 'claude'])).toBe('claude');
    expect(canonicalMcpHarness(['codex', 'opencode'])).toBe('codex');
  });

  test('every harness file maps back to its harness', () => {
    for (const harness of HARNESSES) {
      for (const file of HARNESS_FILES[harness]) { expect(harnessOfPath(file)).toBe(harness); }
    }
    expect(harnessOfPath('.opencode/commands/x.md')).toBe('opencode');
    expect(harnessOfPath('.github/hooks/other.json')).toBe('copilot');
    expect(harnessOfPath('.github/workflows/build.yml')).toBeNull();
    expect(harnessOfPath('AGENTS.md')).toBeNull();
  });

  test('one note per skipped harness, worded by where the answer came from', () => {
    const declared = declaredHarnesses(fixture(ALL_FILES, 'harnesses: [claude]\n'));
    expect(skippedHarnessNotes(declared)).toEqual([
      'opencode: not declared in .agents/project.yaml harnesses, skipped',
      'codex: not declared in .agents/project.yaml harnesses, skipped',
      'pi: not declared in .agents/project.yaml harnesses, skipped',
      'antigravity: not declared in .agents/project.yaml harnesses, skipped',
      'copilot: not declared in .agents/project.yaml harnesses, skipped',
    ]);
  });
});

describe('withHarnesses', () => {
  test('replaces the value on the key\'s own line and keeps its comment and neighbours', () => {
    const yaml = 'project:\n  project_name: X # name\n# which harnesses\nharnesses: null # e.g. [claude]\nqa:\n  formal_blocked_gate: true\n';
    expect(withHarnesses(yaml, ['claude', 'codex'])).toBe('project:\n  project_name: X # name\n# which harnesses\nharnesses: [claude, codex] # e.g. [claude]\nqa:\n  formal_blocked_gate: true\n');
  });

  test('folds a block list back onto one line', () => {
    expect(withHarnesses('harnesses:\n  - claude\nqa: 1\n', ['opencode'])).toBe('harnesses: [opencode]\nqa: 1\n');
  });

  test('appends the key as one value line, no comment, when it is absent', () => {
    const out = withHarnesses('project:\n  project_name: X\n', ['claude']);
    expect(out).toBe('project:\n  project_name: X\n\nharnesses: [claude]\n');
  });
});
