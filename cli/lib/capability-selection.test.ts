import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { CAPABILITIES, declaredCapabilities, explicitCapabilities, unusedCapabilityPaths, withCapabilities } from './capability-selection.ts';

const dirs: string[] = [];

function project(yaml: string | null): string {
  const root = mkdtempSync(join(tmpdir(), 'cap-'));
  dirs.push(root);
  if (yaml !== null) {
    mkdirSync(join(root, '.agents'), { recursive: true });
    writeFileSync(join(root, '.agents', 'project.yaml'), yaml);
  }
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) { rmSync(dir, { recursive: true, force: true }); }
});

describe('declaredCapabilities', () => {
  test('the boilerplate selects every capability whatever its yaml says', () => {
    const chosen = declaredCapabilities(project('capabilities: []\n'), { schemaOwner: true });
    expect(chosen.capabilities).toEqual([...CAPABILITIES]);
    expect(chosen.source).toBe('boilerplate');
    expect(unusedCapabilityPaths('x', chosen)).toEqual([]);
  });

  test('absent file, absent key, null and an empty list all mean none', () => {
    for (const yaml of [null, 'harnesses: [claude]\n', 'capabilities: null\n', 'capabilities: []\n']) {
      const chosen = declaredCapabilities(project(yaml), { schemaOwner: false });
      expect(chosen.capabilities).toEqual([]);
      expect(chosen.source).toBe('off');
      expect(chosen.warnings).toEqual([]);
    }
  });

  test('a stray capability folder never switches one on', () => {
    const root = project('capabilities: []\n');
    mkdirSync(join(root, 'capabilities', 'mobile'), { recursive: true });
    expect(declaredCapabilities(root, { schemaOwner: false }).capabilities).toEqual([]);
  });

  test('an explicit list wins, keeps its order, drops duplicates and warns on unknown names', () => {
    const chosen = declaredCapabilities(project('capabilities: [performance, bogus, performance, mobile]\n'), { schemaOwner: false });
    expect(chosen.capabilities).toEqual(['performance', 'mobile']);
    expect(chosen.skipped).toEqual(['data-quality', 'security']);
    expect(chosen.source).toBe('declared');
    expect(chosen.warnings[0]).toContain('"bogus"');
  });

  test('a value that is not a list is treated as none, with a warning', () => {
    const chosen = declaredCapabilities(project('capabilities: performance\n'), { schemaOwner: false });
    expect(chosen.capabilities).toEqual([]);
    expect(chosen.warnings[0]).toContain('must be a list');
  });
});

describe('unusedCapabilityPaths', () => {
  test('none declared: every folder, every skill and the shared contract are withheld', () => {
    const paths = unusedCapabilityPaths('x', declaredCapabilities(project('capabilities: []\n'), { schemaOwner: false }));
    expect(paths).toContain('capabilities/mobile');
    expect(paths).toContain('.agents/skills/data-quality-testing');
    expect(paths).toContain('capabilities/_contract');
    expect(paths).toContain('capabilities/README.md');
    expect(paths).toContain('capabilities/security');
    expect(paths).toContain('.agents/skills/security-testing');
  });

  test('one declared: its files and the contract are delivered, the others withheld', () => {
    const paths = unusedCapabilityPaths('x', declaredCapabilities(project('capabilities: [performance]\n'), { schemaOwner: false }));
    expect(paths).not.toContain('capabilities/performance');
    expect(paths).not.toContain('.agents/skills/performance-testing');
    expect(paths).not.toContain('capabilities/_contract');
    expect(paths).toContain('capabilities/mobile');
  });
});

describe('withCapabilities', () => {
  test('sets the value on the key line and keeps the comment', () => {
    const out = withCapabilities('name: x\ncapabilities: [] # opt in\nother: 1\n', ['mobile']);
    expect(out).toContain('capabilities: [mobile] # opt in');
    expect(out).toContain('other: 1');
  });

  test('appends the key when it is absent and reads back through explicitCapabilities', () => {
    const root = project('name: x\n');
    const next = withCapabilities('name: x\n', ['data-quality', 'performance']);
    writeFileSync(join(root, '.agents', 'project.yaml'), next);
    expect(explicitCapabilities(root)).toEqual(['data-quality', 'performance']);
  });
});
