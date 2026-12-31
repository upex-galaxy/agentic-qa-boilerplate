/**
 * Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate.
 */

import type { GitExec, GitExecResult } from './git-state.ts';
import { describe, expect, test } from 'bun:test';
import { commitPaths, createInitialCommit, currentBranch, hasCommits, missingIdentity, parseGithubUrl, pendingConfigPaths, readOrigin, releaseTemplateOrigin, visibilitiesFor } from './git-state.ts';

const ok = (stdout = ''): GitExecResult => ({ ok: true, stdout, stderr: '' });
const no = (stderr = ''): GitExecResult => ({ ok: false, stdout: '', stderr });

function fake(answers: Record<string, GitExecResult> = {}): { calls: string[], git: GitExec } {
  const calls: string[] = [];
  return {
    calls,
    git: (args) => {
      const line = args.join(' ');
      calls.push(line);
      const key = Object.keys(answers).find(k => line.startsWith(k));
      return key ? answers[key] : ok('x');
    },
  };
}

const UNTRACKED_ENV = { 'ls-files': no() };

describe('commits and branch', () => {
  test('an unborn HEAD has no commits and still names its branch', () => {
    const { git, calls } = fake({ 'rev-parse --verify': no(), 'symbolic-ref --short': ok('master\n') });
    expect(hasCommits(git)).toBe(false);
    expect(currentBranch(git)).toBe('master');
    expect(calls).toEqual(['rev-parse --verify -q HEAD', 'symbolic-ref --short HEAD']);
  });

  test('a detached HEAD falls back to main', () => {
    expect(currentBranch(fake({ 'symbolic-ref': no() }).git)).toBe('main');
  });
});

describe('createInitialCommit', () => {
  test('stops on a missing identity before touching the repository', () => {
    const { git, calls } = fake({ 'config user.email': no() });
    expect(createInitialCommit(git, () => true)).toEqual({ ok: false, reason: 'identity', missing: ['user.email'] });
    expect(calls.some(c => c.startsWith('add') || c.startsWith('commit'))).toBe(false);
    expect(missingIdentity(fake({ config: ok('') }).git)).toEqual(['user.name', 'user.email']);
  });

  test('refuses without a .gitignore that covers .env', () => {
    for (const [answers, gitignore] of [[{}, false], [{ '-c core.excludesFile= check-ignore': no() }, true]] as const) {
      const { git, calls } = fake({ ...UNTRACKED_ENV, ...answers });
      expect(createInitialCommit(git, () => gitignore)).toEqual({ ok: false, reason: 'gitignore' });
      expect(calls).not.toContain('add -A');
    }
  });

  test('refuses when .env is already in the index', () => {
    const { git, calls } = fake();
    expect(createInitialCommit(git, () => true)).toEqual({ ok: false, reason: 'env-tracked' });
    expect(calls).not.toContain('add -A');
  });

  test('points HEAD at main, stages and commits without hooks', () => {
    const { git, calls } = fake(UNTRACKED_ENV);
    expect(createInitialCommit(git, () => true)).toEqual({ ok: true });
    expect(calls.slice(-3)).toEqual(['symbolic-ref HEAD refs/heads/main', 'add -A', 'commit --no-verify -m chore: initial commit']);
    expect(calls).not.toContain('init');
  });

  test('initialises a folder that is not a repository', () => {
    const { git, calls } = fake({ ...UNTRACKED_ENV, 'rev-parse --is-inside-work-tree': no() });
    createInitialCommit(git, () => true);
    expect(calls).toContain('init');
  });

  test('reports what git said when the commit fails', () => {
    const { git } = fake({ ...UNTRACKED_ENV, commit: no('gpg failed to sign the data\n') });
    expect(createInitialCommit(git, () => true)).toEqual({ ok: false, reason: 'git', detail: 'gpg failed to sign the data' });
  });
});

describe('installer config', () => {
  test('lists only what changed inside the installer paths', () => {
    const { git, calls } = fake({ status: ok(' M .agents/project.yaml\0?? .agents/jira-fields.json\0') });
    expect(pendingConfigPaths(git)).toEqual(['.agents/project.yaml', '.agents/jira-fields.json']);
    expect(calls[0]).toContain('-- .agents .template');
  });

  test('commits only the listed paths', () => {
    const { git, calls } = fake();
    expect(commitPaths(git, ['a', 'b'])).toEqual({ ok: true });
    expect(calls).toEqual(['add -- a b', 'commit -m chore: add installer configuration -- a b']);
  });

  test('a failed commit carries the reason', () => {
    expect(commitPaths(fake({ commit: no('hook said no') }).git, ['a'])).toEqual({ ok: false, detail: 'hook said no' });
  });
});

describe('origin', () => {
  const at = (url: string) => readOrigin(fake({ 'remote get-url': ok(`${url}\n`) }).git, 'upex-galaxy/agentic-qa-boilerplate');

  test('keeps dots in a repository name', () => {
    for (const url of ['git@github.com:me/my.app.git', 'https://github.com/me/my.app', 'https://github.com/me/my.app.git/', 'ssh://git@ssh.github.com:443/me/my.app.git']) {
      expect(parseGithubUrl(url)).toEqual({ account: 'me', repo: 'my.app' });
    }
  });

  test('the template is not an own repository', () => {
    expect(at('https://github.com/UPEX-Galaxy/agentic-qa-boilerplate.git').kind).toBe('template');
    expect(at('https://github.com/me/agentic-qa-boilerplate.git').kind).toBe('own');
  });

  test('another host is foreign and loses its credentials', () => {
    expect(at('https://user:token@gitlab.com/me/app.git')).toEqual({ kind: 'foreign', url: 'https://***@gitlab.com/me/app.git' });
  });

  test('no origin', () => {
    expect(readOrigin(fake({ 'remote get-url': no() }).git, 'a/b')).toEqual({ kind: 'none' });
  });

  test('the template origin becomes upstream, or is removed when that name is taken', () => {
    const free = fake();
    expect(releaseTemplateOrigin(free.git)).toBe(true);
    expect(free.calls).toEqual(['remote rename origin upstream']);
    const taken = fake({ 'remote rename': no() });
    expect(releaseTemplateOrigin(taken.git)).toBe(true);
    expect(taken.calls).toEqual(['remote rename origin upstream', 'remote remove origin']);
  });
});

test('internal visibility exists only for organizations', () => {
  expect(visibilitiesFor('me', 'me')).toEqual(['private', 'public']);
  expect(visibilitiesFor('acme', 'me')).toContain('internal');
});
