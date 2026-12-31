/**
 * @fileoverview Why a git command failed, and the Windows `schannel` fallback
 * for certificates only the Windows store trusts (corporate proxy, antivirus
 * HTTPS inspection). `schannel` verifies certificates like any backend: nothing
 * here ever turns verification off.
 *
 * Imports nothing, so the preflight can load it on a clone with no `node_modules`.
 *
 * Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate.
 */

export type GitFailure
  = | 'tls' | 'tls-revocation' | 'auth' | 'workflow-scope'
    | 'rejected' | 'network' | 'timeout' | 'no-commits' | 'hook' | 'unknown';

export function classifyGitFailure(stderr: string, timedOut: boolean): GitFailure {
  if (timedOut) { return 'timeout'; }
  if (/CRYPT_E_NO_REVOCATION_CHECK|CRYPT_E_REVOCATION_OFFLINE/i.test(stderr)) { return 'tls-revocation'; }
  if (/SSL certificate problem|unable to get local issuer|self[- ]signed certificate|certificate verif(?:y|ication) failed|SEC_E_UNTRUSTED_ROOT/i.test(stderr)) { return 'tls'; }
  if (/without `?workflow`? scope/i.test(stderr)) { return 'workflow-scope'; }
  if (/Authentication failed|could not read Username|terminal prompts disabled|error: 403|Permission to \S+ denied|Permission denied \(publickey/i.test(stderr)) { return 'auth'; }
  if (/\[(?:remote )?rejected\]|non-fast-forward|GH013/i.test(stderr)) { return 'rejected'; }
  if (/Could not resolve host|Failed to connect|Connection (?:timed out|was reset|reset)/i.test(stderr)) { return 'network'; }
  if (/src refspec \S+ does not match any/i.test(stderr)) { return 'no-commits'; }
  if (/failed to push some refs/i.test(stderr) && !/^fatal:/m.test(stderr)) { return 'hook'; }
  return 'unknown';
}

export const SCHANNEL_RETRY_ARGS: readonly string[] = ['-c', 'http.sslBackend=schannel'];
export const SCHANNEL_GLOBAL_COMMAND = 'git config --global http.sslBackend schannel';

type Env = Record<string, string | undefined>;

function configCount(env: Env): number {
  const n = Number(env.GIT_CONFIG_COUNT ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Whether child processes of `env` already get `http.sslBackend=schannel` (the last entry wins in git). */
export function schannelActive(env: Env): boolean {
  for (let i = configCount(env) - 1; i >= 0; i--) {
    if (env[`GIT_CONFIG_KEY_${i}`]?.toLowerCase() === 'http.sslbackend') { return env[`GIT_CONFIG_VALUE_${i}`] === 'schannel'; }
  }
  return false;
}

/** Hands `schannel` to every git a child of `env` runs, after any `GIT_CONFIG_*` entry already there. */
export function enableSchannel(env: Env): void {
  if (schannelActive(env)) { return; }
  const n = configCount(env);
  env[`GIT_CONFIG_KEY_${n}`] = 'http.sslBackend';
  env[`GIT_CONFIG_VALUE_${n}`] = 'schannel';
  env.GIT_CONFIG_COUNT = String(n + 1);
}

export interface GitRunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type GitRunner = (args: string[], timeoutMs: number) => Promise<GitRunResult>;

export interface SchannelOptions {
  platform: string
  env: Env
}

/** Runs git, and on a Windows certificate failure runs it once more with `schannel`. */
export async function runGitWithSchannel(run: GitRunner, args: string[], timeoutMs: number, o: SchannelOptions): Promise<GitRunResult> {
  const first = await run(args, timeoutMs);
  if (first.code === 0 || o.platform !== 'win32' || classifyGitFailure(first.stderr, first.timedOut) !== 'tls') { return first; }
  const retry = await run([...SCHANNEL_RETRY_ARGS, ...args], timeoutMs);
  if (retry.code === 0) { enableSchannel(o.env); }
  return retry;
}

export type RemoteBranch = 'present' | 'absent' | 'unverified';

export async function remoteBranchState(run: GitRunner, branch: string, o: SchannelOptions): Promise<RemoteBranch> {
  const r = await runGitWithSchannel(run, ['ls-remote', '--heads', 'origin', branch], 15_000, o);
  if (r.code !== 0) { return 'unverified'; }
  return r.stdout.trim().length > 0 ? 'present' : 'absent';
}

export type PublishResult
  = | { pushed: true, verified: boolean, schannel: boolean }
    | { pushed: false, failure: GitFailure, stderr: string };

/**
 * `git push -u origin <branch>`, then the read-back from the remote. A push
 * that succeeded stays a success when the read-back itself cannot run.
 * With `schannel` in play it is saved in this repository's config, so the
 * person's own later pushes work too.
 */
export async function publishBranch(run: GitRunner, branch: string, o: SchannelOptions): Promise<PublishResult> {
  const push = await runGitWithSchannel(run, ['push', '-u', 'origin', branch], 600_000, o);
  if (push.code !== 0) { return { pushed: false, failure: classifyGitFailure(push.stderr, push.timedOut), stderr: push.stderr }; }
  const state = await remoteBranchState(run, branch, o);
  const schannel = o.platform === 'win32' && schannelActive(o.env);
  if (schannel) { await run(['config', '--local', 'http.sslBackend', 'schannel'], 10_000); }
  if (state === 'absent') { return { pushed: false, failure: 'unknown', stderr: `origin does not list the branch ${branch}` }; }
  return { pushed: true, verified: state === 'present', schannel };
}

const MESSAGES: Record<GitFailure, { es: string, en: string }> = {
  'tls': {
    es: `Git no reconoce el certificado HTTPS (proxy corporativo, VPN o antivirus que inspecciona HTTPS). En Windows: <code>${SCHANNEL_GLOBAL_COMMAND}</code>. No desactives la verificación.`,
    en: `Git does not trust the HTTPS certificate (corporate proxy, VPN or antivirus inspecting HTTPS). On Windows: <code>${SCHANNEL_GLOBAL_COMMAND}</code>. Do not turn verification off.`,
  },
  'tls-revocation': {
    es: 'Tu red bloquea la comprobación de revocación del certificado. Consúltalo con IT; no desactives la verificación.',
    en: 'Your network blocks the certificate revocation check. Ask IT; do not turn verification off.',
  },
  'auth': {
    es: 'GitHub rechazó tus credenciales o permisos. Corre <code>gh auth login</code> y <code>gh auth setup-git</code>.',
    en: 'GitHub rejected your credentials or permissions. Run <code>gh auth login</code> and <code>gh auth setup-git</code>.',
  },
  'workflow-scope': {
    es: 'Tu token no puede subir <code>.github/workflows</code>. Corre <code>gh auth refresh -s workflow</code>.',
    en: 'Your token cannot push <code>.github/workflows</code>. Run <code>gh auth refresh -s workflow</code>.',
  },
  'rejected': {
    es: 'El remoto rechazó la subida.',
    en: 'The remote rejected the push.',
  },
  'network': {
    es: 'No se pudo conectar con GitHub. Revisa tu conexión o tu proxy.',
    en: 'Could not connect to GitHub. Check your connection or proxy.',
  },
  'timeout': {
    es: 'Git tardó demasiado y se canceló. Revisa tu conexión o tu proxy.',
    en: 'Git took too long and was cancelled. Check your connection or proxy.',
  },
  'no-commits': {
    es: 'La rama no tiene ningún commit (o no existe), así que no hay nada que subir. Haz el primer commit: <code>git add -A</code> y <code>git commit -m "chore: initial commit"</code>.',
    en: 'The branch has no commit (or does not exist), so there is nothing to push. Make the first commit: <code>git add -A</code> then <code>git commit -m "chore: initial commit"</code>.',
  },
  'hook': {
    es: 'Probablemente el hook <code>pre-push</code> detuvo la subida. Arregla lo que reporta.',
    en: 'This is probably the <code>pre-push</code> hook stopping the push. Fix what it reports.',
  },
  'unknown': {
    es: 'Git falló.',
    en: 'Git failed.',
  },
};

function tail(stderr: string): string {
  return stderr
    .split(/\r?\n|\r/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' · ')
    .replace(/(:\/\/)[^/@\s]+@/g, '$1***@')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, 400);
}

/** The person-facing diagnosis, in the installer's markup; git's own last lines where they carry the reason. */
export function gitFailureMessage(failure: GitFailure, lang: 'es' | 'en', stderr = ''): string {
  const base = MESSAGES[failure][lang];
  const detail = failure === 'rejected' || failure === 'unknown' || failure === 'auth' || failure === 'hook' ? tail(stderr) : '';
  return detail ? `${base} (${detail})` : base;
}
