/**
 * @fileoverview Tool setup for the opt-in testing capabilities, run by the
 * `edd/run` workflow before the planned checks.
 *
 * It reads the explicit `capabilities:` list in `.agents/project.yaml` and
 * installs only what a declared capability needs: k6 for `performance`, uv for
 * `data-quality`. With an empty list it prints one line and exits 0, so a
 * project without capabilities pays nothing. Every download is pinned to a
 * version and verified against a sha256 written here; a mismatch aborts.
 *
 * It installs on Linux x64 (the CI runner) only. On a person's machine the
 * tools are theirs to install, and `bun run cap doctor` will say what is missing.
 */

import type { Capability } from '../cli/lib/capability-selection.ts';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { join } from 'node:path';
import { explicitCapabilities } from '../cli/lib/capability-selection.ts';

export interface PinnedTool {
  name: string
  version: string
  url: string
  sha256: string
  /** Path of the executable inside the archive. */
  binary: string
  /** Archive path components to strip so the binary lands directly in the bin directory. */
  strip: number
}

export const TOOLS: Record<string, PinnedTool> = {
  k6: {
    name: 'k6',
    version: '2.4.0',
    url: 'https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-linux-amd64.tar.gz',
    sha256: '5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87',
    binary: 'k6',
    strip: 1,
  },
  uv: {
    name: 'uv',
    version: '0.14.0',
    url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz',
    sha256: '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9',
    binary: 'uv',
    strip: 1,
  },
};

const NEEDS: Record<Capability, string[]> = {
  'data-quality': ['uv'],
  'performance': ['k6'],
  'mobile': [],
};

/** The tools a declared list needs, each once, in a stable order. */
export function toolsFor(capabilities: readonly Capability[]): PinnedTool[] {
  const names = [...new Set(capabilities.flatMap(capability => NEEDS[capability]))].sort();
  return names.map(name => TOOLS[name]);
}

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function install(tool: PinnedTool, binDir: string, scratch: string): Promise<void> {
  const response = await fetch(tool.url);
  if (!response.ok) { throw new Error(`${tool.name}: download failed (${response.status})`); }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256Hex(bytes);
  if (actual !== tool.sha256) { throw new Error(`${tool.name} ${tool.version}: sha256 mismatch (expected ${tool.sha256}, got ${actual}); nothing was installed`); }
  const archive = join(scratch, `${tool.name}.tar.gz`);
  writeFileSync(archive, bytes);
  const unpack = Bun.spawnSync(['tar', '-xzf', archive, '-C', binDir, `--strip-components=${tool.strip}`, '--wildcards', `*/${tool.binary}`]);
  if (unpack.exitCode !== 0) { throw new Error(`${tool.name}: tar failed: ${unpack.stderr.toString().trim()}`); }
  chmodSync(join(binDir, tool.binary), 0o755);
  console.log(`installed ${tool.name} ${tool.version} (sha256 verified)`);
}

export async function main(root = process.cwd()): Promise<number> {
  const declared = explicitCapabilities(root);
  if (declared.length === 0) {
    console.log('capabilities: none declared, no tools to set up');
    return 0;
  }
  const tools = toolsFor(declared);
  if (tools.length === 0) {
    console.log(`capabilities: [${declared.join(', ')}] need no pinned tool`);
    return 0;
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    console.log(`capabilities: [${declared.join(', ')}] need ${tools.map(t => t.name).join(', ')}; this host is ${process.platform}-${process.arch}, so install them yourself`);
    return 0;
  }
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'capability-tools-'));
  const binDir = join(scratch, 'bin');
  mkdirSync(binDir, { recursive: true });
  for (const tool of tools) { await install(tool, binDir, scratch); }
  if (process.env.GITHUB_PATH) { appendFileSync(process.env.GITHUB_PATH, `${binDir}\n`); }
  return 0;
}

if (import.meta.main) {
  main().then(code => process.exit(code), (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
