import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { main, sha256Hex, TOOLS, toolsFor, toolsNamed, unpackCommand } from './capability-tools.ts';

describe('toolsFor', () => {
  test('maps capabilities to pinned tools, each once, in stable order', () => {
    expect(toolsFor([]).map(t => t.name)).toEqual([]);
    expect(toolsFor(['mobile']).map(t => t.name)).toEqual([]);
    expect(toolsFor(['performance', 'data-quality', 'performance']).map(t => t.name)).toEqual(['k6', 'uv']);
    expect(toolsFor(['security']).map(t => t.name)).toEqual(['gitleaks', 'opengrep', 'osv-scanner']);
  });

  test('an explicit list installs only known pins', () => {
    expect(toolsNamed(['nuclei', 'gitleaks', 'nuclei']).map(t => t.name)).toEqual(['gitleaks', 'nuclei']);
    expect(() => toolsNamed(['curl'])).toThrow('no pinned tool "curl"');
  });

  test('each release format has its own unpack command', () => {
    expect(unpackCommand(TOOLS.k6, 'a', 'bin')).toContain('*/k6');
    expect(unpackCommand(TOOLS.gitleaks, 'a', 'bin')).toContain('gitleaks');
    expect(unpackCommand(TOOLS.nuclei, 'a', 'bin')[0]).toBe('unzip');
    expect(unpackCommand(TOOLS['osv-scanner'], 'a', 'bin')).toEqual(['cp', 'a', join('bin', 'osv-scanner')]);
  });

  test('every pin is a versioned https release URL with a 64-hex sha256', () => {
    for (const tool of Object.values(TOOLS)) {
      expect(tool.url.startsWith('https://github.com/')).toBe(true);
      expect(tool.url).toContain(tool.version);
      expect(tool.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('sha256Hex', () => {
  test('hashes bytes the way the checksum files do', () => {
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('main', () => {
  test('is a no-op with an empty or absent capabilities list', async () => {
    for (const yaml of ['capabilities: []\n', 'harnesses: [claude]\n']) {
      const root = mkdtempSync(join(tmpdir(), 'captools-'));
      try {
        mkdirSync(join(root, '.agents'), { recursive: true });
        writeFileSync(join(root, '.agents', 'project.yaml'), yaml);
        expect(await main(root)).toBe(0);
      }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
});
