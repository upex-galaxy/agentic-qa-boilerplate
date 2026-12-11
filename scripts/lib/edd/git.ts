import { dirname } from 'node:path';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export interface GitResult { code: number, out: string, err: string }

const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX'];

export function cleanEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out = { ...env };
  for (const k of GIT_LOCATION_VARS) { delete out[k]; }
  return out;
}

export function git(cwd: string, args: string[], input?: string): GitResult {
  const p = Bun.spawnSync(['git', ...args], { cwd, stdin: input === undefined ? 'ignore' : Buffer.from(input), stdout: 'pipe', stderr: 'pipe', env: cleanEnv() });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

export function gitOk(cwd: string, args: string[], input?: string): string {
  const r = git(cwd, args, input);
  if (r.code !== 0) { throw new Error(`git ${args.join(' ')} failed: ${r.err.trim() || r.out.trim()}`); }
  return r.out.trim();
}

export function isZeroOid(oid: string): boolean {
  return /^0+$/.test(oid);
}

export function isCommit(cwd: string, ref: string): boolean {
  return git(cwd, ['cat-file', '-e', `${ref}^{commit}`]).code === 0;
}

export function resolveCommit(cwd: string, ref: string): string | null {
  const r = git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.code === 0 ? r.out.trim() : null;
}

export function repoRoot(cwd: string): string {
  return gitOk(cwd, ['rev-parse', '--show-toplevel']);
}

export function primaryRoot(cwd: string): string {
  return dirname(gitOk(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
}

export function remoteSlug(cwd: string): string | null {
  const url = git(cwd, ['remote', 'get-url', 'origin']).out.trim();
  const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function showFile(cwd: string, ref: string, path: string): string | null {
  const r = git(cwd, ['show', `${ref}:${path}`]);
  return r.code === 0 ? r.out : null;
}

export function treeOf(cwd: string, sha: string): string {
  return gitOk(cwd, ['rev-parse', `${sha}^{tree}`]);
}

export function parentsOf(cwd: string, sha: string): string[] {
  const line = gitOk(cwd, ['rev-list', '--parents', '-n', '1', sha]);
  return line.split(/\s+/).slice(1).filter(Boolean);
}

export function isCleanMerge(cwd: string, sha: string): boolean {
  const parents = parentsOf(cwd, sha);
  if (parents.length !== 2) { return false; }
  const r = git(cwd, ['merge-tree', '--write-tree', '--no-messages', parents[0], parents[1]]);
  if (r.code !== 0) { return false; }
  return r.out.split('\n')[0].trim() === treeOf(cwd, sha);
}

export function commitMessage(cwd: string, sha: string): string {
  return git(cwd, ['log', '-1', '--format=%B', sha]).out;
}

export function commitTime(cwd: string, sha: string): number {
  return Number(gitOk(cwd, ['log', '-1', '--format=%ct', sha]));
}

export function trailerValues(cwd: string, sha: string, key: string): string[] {
  const out = git(cwd, ['log', '-1', `--format=%(trailers:key=${key},valueonly,separator=%x00)`, sha]).out;
  return out.split('\0').map(s => s.trim()).filter(Boolean);
}

export function mergeBase(cwd: string, a: string, b: string): string | null {
  const r = git(cwd, ['merge-base', a, b]);
  return r.code === 0 ? r.out.trim() : null;
}

export function diffRange(base: string, head: string): string[] {
  return base === EMPTY_TREE ? [EMPTY_TREE, head] : [`${base}...${head}`];
}

export function changedFiles(cwd: string, base: string, head: string): string[] {
  const out = gitOk(cwd, ['diff', '--no-textconv', '--no-ext-diff', '--name-only', '--no-renames', ...diffRange(base, head)]);
  return out.split('\n').map(s => s.trim()).filter(Boolean);
}

export function rangeCount(cwd: string, base: string, head: string): number {
  const range = base === EMPTY_TREE ? [head] : [head, '--not', base];
  return Number(gitOk(cwd, ['rev-list', '--count', ...range]));
}

export interface RangeCommit { sha: string, subject: string, sessions: string[], parents: number }

export function rangeLog(cwd: string, base: string, head: string): RangeCommit[] {
  const range = base === EMPTY_TREE ? [head] : [head, '--not', base];
  const out = gitOk(cwd, ['log', '--format=%H%x00%s%x00%(trailers:key=Session,valueonly,separator=%x01)%x00%P%x1e', ...range]);
  return out.split('\x1E').map(s => s.replace(/^\n+/, '')).filter(Boolean).map((rec) => {
    const [sha, subject = '', sessions = '', parents = ''] = rec.split('\0');
    return { sha: sha.trim(), subject, sessions: sessions.split('\x01').map(v => v.trim()).filter(Boolean), parents: parents.split(' ').filter(v => v.trim()).length };
  });
}

export function rangeCommits(cwd: string, base: string, head: string): string[] {
  const range = base === EMPTY_TREE ? [head] : [head, '--not', base];
  const out = git(cwd, ['rev-list', ...range]).out;
  return out.split('\n').map(s => s.trim()).filter(Boolean);
}
