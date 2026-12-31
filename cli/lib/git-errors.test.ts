/**
 * @fileoverview The git failure classes, the Windows `schannel` retry and the
 * certificate diagnosis of both preflights.
 *
 * Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate.
 */

import type { GitRunResult } from './git-errors.ts';
import { tmpdir } from 'node:os';
import { describe, expect, test } from 'bun:test';
import { runSetupPreflight } from '../preflight.ts';
import { classifyGitFailure, enableSchannel, gitFailureMessage, publishBranch, schannelActive } from './git-errors.ts';
import { isCertificateError } from './probes.ts';

const INCIDENT = 'fatal: unable to access \'https://github.com/owner/repo.git/\': SSL certificate problem: unable to get local issuer certificate';
const PUSH_FAILED = 'error: failed to push some refs to \'https://github.com/owner/repo.git\'';

const ok = (stdout = ''): GitRunResult => ({ code: 0, stdout, stderr: '', timedOut: false });
const fail = (stderr: string): GitRunResult => ({ code: 128, stdout: '', stderr, timedOut: false });
const HEADS = 'a'.repeat(40);

describe('classifyGitFailure', () => {
  const cases: [string, ReturnType<typeof classifyGitFailure>][] = [
    [INCIDENT, 'tls'],
    ['fatal: unable to access \'https://x/\': SSL certificate problem: self-signed certificate in certificate chain', 'tls'],
    ['fatal: unable to access \'https://x/\': schannel: SEC_E_UNTRUSTED_ROOT (0x80090325)', 'tls'],
    ['fatal: unable to access \'https://x/\': schannel: next InitializeSecurityContext failed: CRYPT_E_NO_REVOCATION_CHECK', 'tls-revocation'],
    ['! [remote rejected] main -> main (refusing to allow an OAuth App to create or update workflow `.github/workflows/build.yml` without `workflow` scope)', 'workflow-scope'],
    ['remote: Permission to owner/repo.git denied to someone.\nfatal: unable to access \'https://x/\': The requested URL returned error: 403', 'auth'],
    ['fatal: could not read Username for \'https://github.com\': terminal prompts disabled', 'auth'],
    [`! [rejected] main -> main (non-fast-forward)\n${PUSH_FAILED}`, 'rejected'],
    ['fatal: unable to access \'https://x/\': Could not resolve host: github.com', 'network'],
    [`lint: 3 problems, EACCES: permission denied\n${PUSH_FAILED}`, 'hook'],
    [`error: src refspec main does not match any\n${PUSH_FAILED}`, 'no-commits'],
    ['fatal: the remote end hung up unexpectedly', 'unknown'],
  ];
  for (const [stderr, expected] of cases) {
    test(`${expected}: ${stderr.slice(0, 60)}`, () => { expect(classifyGitFailure(stderr, false)).toBe(expected); });
  }

  test('a timeout wins over whatever was printed', () => {
    expect(classifyGitFailure(INCIDENT, true)).toBe('timeout');
  });

  test('only the hook class mentions pre-push', () => {
    for (const lang of ['es', 'en'] as const) {
      for (const kind of ['tls', 'tls-revocation', 'auth', 'workflow-scope', 'rejected', 'network', 'timeout', 'no-commits', 'unknown'] as const) {
        expect(gitFailureMessage(kind, lang)).not.toContain('pre-push');
      }
      expect(gitFailureMessage('hook', lang)).toContain('pre-push');
    }
  });

  test('a hook failure shows what git printed', () => {
    expect(gitFailureMessage('hook', 'en', `lint: 3 problems\n${PUSH_FAILED}`)).toContain('lint: 3 problems');
  });

  test('git\'s own lines are escaped and lose URL credentials', () => {
    const msg = gitFailureMessage('unknown', 'en', 'fatal: <b> https://user:token@github.com/x');
    expect(msg).toContain('&lt;b&gt; https://***@github.com/x');
  });
});

describe('GIT_CONFIG_* propagation', () => {
  test('appends after entries already there, once', () => {
    const env: Record<string, string | undefined> = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'x' };
    enableSchannel(env);
    enableSchannel(env);
    expect(env).toEqual({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'x', GIT_CONFIG_KEY_1: 'http.sslBackend', GIT_CONFIG_VALUE_1: 'schannel' });
    expect(schannelActive(env)).toBe(true);
  });
});

/** A git whose HTTPS only works through `schannel`, recording every call. */
function untrustedGit(env: Record<string, string | undefined>, answers: Partial<Record<'push' | 'ls-remote', GitRunResult>> = {}): { calls: string[], run: (args: string[]) => Promise<GitRunResult> } {
  const calls: string[] = [];
  return {
    calls,
    run: async (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'config') { return ok(); }
      if (!args.includes('http.sslBackend=schannel') && !schannelActive(env)) { return fail(INCIDENT); }
      const verb = args.includes('push') ? 'push' : 'ls-remote';
      return answers[verb] ?? ok(verb === 'ls-remote' ? `${HEADS}\trefs/heads/main` : '');
    },
  };
}

describe('publishBranch', () => {
  test('retries with schannel on Windows, then saves it for the repository and the run', async () => {
    const env: Record<string, string | undefined> = {};
    const git = untrustedGit(env);
    expect(await publishBranch(git.run, 'main', { platform: 'win32', env })).toEqual({ pushed: true, verified: true, schannel: true });
    expect(git.calls).toEqual([
      'push -u origin main',
      '-c http.sslBackend=schannel push -u origin main',
      'ls-remote --heads origin main',
      'config --local http.sslBackend schannel',
    ]);
    expect(schannelActive(env)).toBe(true);
  });

  test('does not retry outside Windows', async () => {
    const env: Record<string, string | undefined> = {};
    const git = untrustedGit(env);
    expect(await publishBranch(git.run, 'main', { platform: 'linux', env })).toMatchObject({ pushed: false, failure: 'tls' });
    expect(git.calls).toHaveLength(1);
  });

  test('a failed retry is diagnosed by what the retry said and changes nothing', async () => {
    const env: Record<string, string | undefined> = {};
    const git = untrustedGit(env, { push: fail(PUSH_FAILED) });
    expect(await publishBranch(git.run, 'main', { platform: 'win32', env })).toMatchObject({ pushed: false, failure: 'hook' });
    expect(git.calls.some(c => c.startsWith('config'))).toBe(false);
    expect(env).toEqual({});
  });

  test('a push that succeeded stays a success when the read-back times out', async () => {
    const run = async (args: string[]): Promise<GitRunResult> => args[0] === 'push' ? ok() : { code: null, stdout: '', stderr: '', timedOut: true };
    expect(await publishBranch(run, 'main', { platform: 'linux', env: {} })).toEqual({ pushed: true, verified: false, schannel: false });
  });

  test('a remote that does not list the branch is not a success', async () => {
    const run = async (): Promise<GitRunResult> => ok();
    expect(await publishBranch(run, 'main', { platform: 'linux', env: {} })).toMatchObject({ pushed: false });
  });
});

describe('certificate diagnosis', () => {
  test('a certificate error is told apart from no answer', () => {
    expect(isCertificateError({ code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })).toBe(true);
    expect(isCertificateError(new Error('self signed certificate in certificate chain'))).toBe(true);
    expect(isCertificateError({ code: 'ECONNREFUSED', message: 'Unable to connect' })).toBe(false);
  });

  test('the setup preflight warns instead of blocking and hands schannel to later git calls', async () => {
    const env: Record<string, string | undefined> = { HOME: '/nowhere', INSTALL_SKIP_PLAYWRIGHT: '1' };
    const r = await runSetupPreflight({
      cwd: tmpdir(),
      lang: 'en',
      platform: 'win32',
      env,
      reach: async () => ({ ok: false, ms: 1, tls: true }),
      run: (cmd, args) => cmd === 'git' && args.includes('ls-remote') && !args.includes('http.sslBackend=schannel')
        ? { ok: false, missing: false, stdout: '', stderr: INCIDENT, timedOut: false }
        : { ok: true, missing: false, stdout: '9.9.9', stderr: '', timedOut: false },
    });
    for (const id of ['net-npm', 'net-github', 'git-tls']) {
      expect(r.checks.find(c => c.id === id)).toMatchObject({ state: 'warn' });
    }
    expect(schannelActive(env)).toBe(true);
  });
});
