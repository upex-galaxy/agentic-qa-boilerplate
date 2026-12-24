/**
 * @fileoverview Tool setup for the opt-in testing capabilities, run by the
 * `edd/run` workflow before the planned checks.
 *
 * It reads the explicit `capabilities:` list in `.agents/project.yaml` and
 * installs only what a declared capability needs: k6 for `performance`, uv for
 * `data-quality`, and Opengrep, Gitleaks and OSV-Scanner for `security`. With an
 * empty list it prints one line and exits 0, so a project without capabilities
 * pays nothing. Every download is pinned to a
 * version and verified against a sha256 written here; a mismatch aborts.
 *
 * `--tools a,b` installs exactly those pins whatever is declared: a capability's
 * own workflow uses it, and it is how an optional engine such as Nuclei gets in.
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
  /** The executable's file name, inside the archive when there is one. */
  binary: string
  /** Defaults to `tar.gz`. `binary` is a release asset that is the executable itself. */
  format?: 'tar.gz' | 'zip' | 'binary'
  /** Tar path components to strip so the binary lands directly in the bin directory. */
  strip: number
}

export const TOOLS: Record<string, PinnedTool> = {
  'k6': {
    name: 'k6',
    version: '2.4.0',
    url: 'https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-linux-amd64.tar.gz',
    sha256: '5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87',
    binary: 'k6',
    strip: 1,
  },
  'uv': {
    name: 'uv',
    version: '0.14.0',
    url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz',
    sha256: '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9',
    binary: 'uv',
    strip: 1,
  },
  'opengrep': {
    name: 'opengrep',
    version: '2.2.0',
    url: 'https://github.com/opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_x86',
    sha256: 'c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74',
    binary: 'opengrep',
    format: 'binary',
    strip: 0,
  },
  'gitleaks': {
    name: 'gitleaks',
    version: '8.30.1',
    url: 'https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz',
    sha256: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
    binary: 'gitleaks',
    strip: 0,
  },
  'osv-scanner': {
    name: 'osv-scanner',
    version: '2.8.1',
    url: 'https://github.com/google/osv-scanner/releases/download/v2.8.1/osv-scanner_linux_amd64',
    sha256: '57f5f728d1d2e5fe74c38e9e900d3ce707316b206360cfc3a798eb997d183b1f',
    binary: 'osv-scanner',
    format: 'binary',
    strip: 0,
  },
  'nuclei': {
    name: 'nuclei',
    version: '3.11.1',
    url: 'https://github.com/projectdiscovery/nuclei/releases/download/v3.11.1/nuclei_3.11.1_linux_amd64.zip',
    sha256: 'ea63d4ae232808cd7c6bc00d0142428e231fab59dae01042246097d195835ab6',
    binary: 'nuclei',
    format: 'zip',
    strip: 0,
  },
};

const NEEDS: Record<Capability, string[]> = {
  'data-quality': ['uv'],
  'performance': ['k6'],
  'mobile': [],
  'security': ['opengrep', 'gitleaks', 'osv-scanner'],
};

/** The tools a declared list needs, each once, in a stable order. */
export function toolsFor(capabilities: readonly Capability[]): PinnedTool[] {
  const names = [...new Set(capabilities.flatMap(capability => NEEDS[capability]))].sort();
  return names.map(name => TOOLS[name]);
}

export function toolsNamed(names: readonly string[]): PinnedTool[] {
  return [...new Set(names)].sort().map((name) => {
    if (!Object.hasOwn(TOOLS, name)) { throw new Error(`no pinned tool "${name}" (one of ${Object.keys(TOOLS).join(', ')})`); }
    return TOOLS[name];
  });
}

export function unpackCommand(tool: PinnedTool, archive: string, binDir: string): string[] {
  switch (tool.format) {
    case 'binary': return ['cp', archive, join(binDir, tool.binary)];
    case 'zip': return ['unzip', '-qo', archive, tool.binary, '-d', binDir];
    default: return ['tar', '-xzf', archive, '-C', binDir, `--strip-components=${tool.strip}`, '--wildcards', tool.strip === 0 ? tool.binary : `*/${tool.binary}`];
  }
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
  const archive = join(scratch, `${tool.name}.download`);
  writeFileSync(archive, bytes);
  const unpack = Bun.spawnSync(unpackCommand(tool, archive, binDir));
  if (unpack.exitCode !== 0) { throw new Error(`${tool.name}: unpacking failed: ${unpack.stderr.toString().trim()}`); }
  chmodSync(join(binDir, tool.binary), 0o755);
  console.log(`installed ${tool.name} ${tool.version} (sha256 verified)`);
}

export async function main(root = process.cwd(), names: readonly string[] = []): Promise<number> {
  const declared = explicitCapabilities(root);
  if (declared.length === 0 && names.length === 0) {
    console.log('capabilities: none declared, no tools to set up');
    return 0;
  }
  const tools = names.length > 0 ? toolsNamed(names) : toolsFor(declared);
  if (tools.length === 0) {
    console.log(`capabilities: [${declared.join(', ')}] need no pinned tool`);
    return 0;
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    console.log(`capabilities: ${tools.map(t => t.name).join(', ')} needed; this host is ${process.platform}-${process.arch}, so install them yourself`);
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
  const flag = process.argv.indexOf('--tools');
  main(process.cwd(), flag === -1 ? [] : (process.argv[flag + 1] ?? '').split(',')).then(code => process.exit(code), (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
