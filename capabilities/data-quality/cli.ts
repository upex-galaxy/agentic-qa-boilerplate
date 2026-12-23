/**
 * @fileoverview `bun capabilities/data-quality/cli.ts <command>`: the one door to the
 * data-quality capability. It runs the Python engine through `uv` and, after a `run`
 * or `selftest`, turns the `capability-run.json` the engine wrote into the C0
 * `junit.xml` with the shared writer, so the JUnit rules live in one place only.
 *
 * The virtualenv and the default output live under `node_modules/.cache/data-quality/`,
 * so lint and format never walk them. Paths given on the command line are made absolute here, because the engine runs
 * from the capability folder. `--strict` is read here and never reaches Python.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeRunArtifacts } from '../_contract/index.ts';

export const CAPABILITY_DIR = dirname(fileURLToPath(import.meta.url));
export const CACHE_DIR = join(CAPABILITY_DIR, '..', '..', 'node_modules', '.cache', 'data-quality');
const PATH_FLAGS = new Set(['--out', '--run-dir', '--state-dir', '--baseline', '--base', '--config']);
const ARTIFACT_COMMANDS = new Set(['run', 'selftest']);
const GLOBAL_FLAGS = new Set(['--config']);

export interface Plan {
  command: string
  args: string[]
  strict: boolean
  out: string | undefined
}

/** Absolute paths for path flags, `--strict` removed, and the `--out` value if any. */
export function plan(argv: string[], cwd = process.cwd()): Plan {
  const args: string[] = [];
  let strict = false;
  let out: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--strict') { strict = true; continue; }
    const [flag, inline] = token.includes('=') ? [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)] : [token, undefined];
    if (PATH_FLAGS.has(flag)) {
      const raw = inline ?? argv[index + 1];
      if (inline === undefined) { index += 1; }
      if (raw === undefined) { throw new Error(`${flag} needs a value`); }
      const absolute = isAbsolute(raw) ? raw : resolve(cwd, raw);
      if (flag === '--out') { out = absolute; }
      args.push(flag, absolute);
      continue;
    }
    args.push(token);
  }
  const command = args.find((token, position) => !token.startsWith('--') && !(position > 0 && GLOBAL_FLAGS.has(args[position - 1]))) ?? '';
  return { command, args, strict, out };
}

export function uvCommand(args: string[]): string[] {
  return ['uv', 'run', '--project', CAPABILITY_DIR, '--locked', 'python', '-m', 'core.cli', ...args];
}

export function artifactDir(parsed: Plan): string | undefined {
  if (!ARTIFACT_COMMANDS.has(parsed.command)) { return undefined; }
  return parsed.out ?? join(CACHE_DIR, 'out');
}

export function writeJunit(dir: string, strict: boolean): string | undefined {
  const file = join(dir, 'capability-run.json');
  if (!existsSync(file)) { return undefined; }
  const record = JSON.parse(readFileSync(file, 'utf8'));
  return writeRunArtifacts(dir, record, { strict }).junit;
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0) {
    console.error('usage: bun capabilities/data-quality/cli.ts <doctor|selftest|run|diff|summary|alert|freshness|state|ledger|manifest|audit|plan> [options] [--strict]');
    return 2;
  }
  if (!Bun.which('uv')) {
    console.error('uv is not installed. Install it from https://docs.astral.sh/uv/ and run again.');
    return 127;
  }
  const parsed = plan(argv);
  const child = Bun.spawnSync(uvCommand(parsed.args), {
    stdio: ['inherit', 'inherit', 'inherit'],
    env: {
      ...process.env,
      PYTHONPATH: CAPABILITY_DIR,
      PYTHONDONTWRITEBYTECODE: '1',
      UV_PROJECT_ENVIRONMENT: process.env.UV_PROJECT_ENVIRONMENT ?? join(CACHE_DIR, 'venv'),
    },
  });
  const dir = artifactDir(parsed);
  if (dir !== undefined) {
    try {
      const junit = writeJunit(dir, parsed.strict);
      if (junit !== undefined) { console.log(`junit: ${junit}`); }
    }
    catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
  }
  return child.exitCode ?? 2;
}

if (import.meta.main) {
  void main(process.argv.slice(2)).then(code => process.exit(code));
}
