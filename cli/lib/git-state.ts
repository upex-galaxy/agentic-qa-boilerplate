/**
 * @fileoverview What the installer must know about the local repository before
 * it creates a remote or pushes: commits, branch, identity, `origin`, and what
 * it may commit on the person's behalf. Every git call is injected.
 *
 * Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate.
 */

export interface GitExecResult { ok: boolean, stdout: string, stderr: string }
export type GitExec = (args: string[]) => GitExecResult;

export const INITIAL_COMMIT_MESSAGE = 'chore: initial commit';
export const CONFIG_COMMIT_MESSAGE = 'chore: add installer configuration';

export const IDENTITY_COMMANDS: Record<string, string> = {
  'user.name': 'git config --global user.name "Your Name"',
  'user.email': 'git config --global user.email you@example.com',
};

export const INSTALLER_CONFIG_PATHS: readonly string[] = [
  '.agents',
  '.template',
  '.env.schema',
  '.env.core.schema',
  'CODEOWNERS',
  '.github/CODEOWNERS',
];

export function hasCommits(git: GitExec): boolean {
  return git(['rev-parse', '--verify', '-q', 'HEAD']).ok;
}

export function currentBranch(git: GitExec): string {
  const r = git(['symbolic-ref', '--short', 'HEAD']);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : 'main';
}

export function missingIdentity(git: GitExec): string[] {
  return Object.keys(IDENTITY_COMMANDS).filter((key) => {
    const r = git(['config', key]);
    return !r.ok || !r.stdout.trim();
  });
}

export type InitialCommitResult
  = | { ok: true }
    | { ok: false, reason: 'identity', missing: string[] }
    | { ok: false, reason: 'gitignore' }
    | { ok: false, reason: 'env-tracked' }
    | { ok: false, reason: 'git', detail: string };

export function createInitialCommit(git: GitExec, hasGitignore: () => boolean): InitialCommitResult {
  const missing = missingIdentity(git);
  if (missing.length > 0) { return { ok: false, reason: 'identity', missing }; }
  const failed = (r: GitExecResult): InitialCommitResult => ({ ok: false, reason: 'git', detail: r.stderr.trim() });
  if (!git(['rev-parse', '--is-inside-work-tree']).ok) {
    const init = git(['init']);
    if (!init.ok) { return failed(init); }
  }
  // A global excludes file would hide a missing `.env` rule that teammates do not have.
  if (!hasGitignore() || !git(['-c', 'core.excludesFile=', 'check-ignore', '-q', '--no-index', '.env']).ok) { return { ok: false, reason: 'gitignore' }; }
  if (git(['ls-files', '--error-unmatch', '.env']).ok) { return { ok: false, reason: 'env-tracked' }; }
  for (const args of [['symbolic-ref', 'HEAD', 'refs/heads/main'], ['add', '-A'], ['commit', '--no-verify', '-m', INITIAL_COMMIT_MESSAGE]]) {
    const r = git(args);
    if (!r.ok) { return failed(r); }
  }
  return { ok: true };
}

export function pendingConfigPaths(git: GitExec, scope: readonly string[] = INSTALLER_CONFIG_PATHS): string[] {
  const r = git(['status', '--porcelain', '--no-renames', '--untracked-files=all', '-z', '--', ...scope]);
  if (!r.ok) { return []; }
  return r.stdout.split('\0').filter(e => e.length > 3).map(e => e.slice(3));
}

export function commitPaths(git: GitExec, paths: string[], message: string = CONFIG_COMMIT_MESSAGE): { ok: true } | { ok: false, detail: string } {
  for (const args of [['add', '--', ...paths], ['commit', '-m', message, '--', ...paths]]) {
    const r = git(args);
    if (!r.ok) { return { ok: false, detail: (r.stderr || r.stdout).trim() }; }
  }
  return { ok: true };
}

export type Origin
  = | { kind: 'none' }
    | { kind: 'own', account: string, repo: string, url: string }
    | { kind: 'template', url: string }
    | { kind: 'foreign', url: string };

export function parseGithubUrl(url: string): { account: string, repo: string } | null {
  const match = url.trim().match(/github\.com(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return match ? { account: match[1], repo: match[2] } : null;
}

export function readOrigin(git: GitExec, templateRepo: string): Origin {
  const r = git(['remote', 'get-url', 'origin']);
  if (!r.ok) { return { kind: 'none' }; }
  const url = r.stdout.trim();
  const parsed = parseGithubUrl(url);
  if (!parsed) { return { kind: 'foreign', url: url.replace(/(:\/\/)[^/@\s]+@/g, '$1***@') }; }
  if (`${parsed.account}/${parsed.repo}`.toLowerCase() === templateRepo.toLowerCase()) { return { kind: 'template', url }; }
  return { kind: 'own', ...parsed, url };
}

/** Frees the `origin` name; the template stays reachable as `upstream` when that name is free. */
export function releaseTemplateOrigin(git: GitExec): boolean {
  return git(['remote', 'rename', 'origin', 'upstream']).ok || git(['remote', 'remove', 'origin']).ok;
}

export interface VisibilityOption { value: 'private' | 'public' | 'internal' }

export function visibilitiesFor(account: string, userLogin: string): VisibilityOption['value'][] {
  return account === userLogin ? ['private', 'public'] : ['private', 'public', 'internal'];
}
