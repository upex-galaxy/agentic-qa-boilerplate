import { spawnSync } from 'node:child_process';

const MAX_BYTES = 512 * 1024;

const SECRET_PATHS: RegExp[] = [
  /(^|\/)\.env(\.[^/]*)?$/,
  /(^|\/)\.auth\//,
  /(^|\/)settings\.local\.json$/,
  /\.(pem|key|p12|pfx)$/,
  /(^|\/)id_(rsa|ed25519|ecdsa)$/,
];
const SECRET_PATH_ALLOWED: RegExp[] = [/(^|\/)\.env[^/]*\.(example|schema)$/, /(^|\/)\.env\.example$/];
const SECRET_VALUE = /\b(?:gh[pousr]_|github_pat_|xox[abposr]-|sk-|AKIA)[\w-]{12,}/g;
const SECRET_ASSIGN = /\b([\w.-]*(?:token|secret|passw(?:or)?d|api[_-]?key|private[_-]?key|credential|bearer|auth)[\w.-]*)(["']?\s*[:=]\s*)(["']?)[^\s"',]{6,}\3/gi;
const BASIC_AUTH = /(:\/\/[^\s:@/]+:)[^\s@/]+@/g;
const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/gi;

export function isSecretPath(path: string): boolean {
  return SECRET_PATHS.some(rx => rx.test(path)) && !SECRET_PATH_ALLOWED.some(rx => rx.test(path));
}

export function redact(text: string): string {
  return text.replace(SECRET_VALUE, '<redacted>').replace(BASIC_AUTH, '$1<redacted>@').replace(BEARER, '$1<redacted>').replace(SECRET_ASSIGN, (_m, k: string, sep: string, q: string) => `${k}${sep}${q}<redacted>${q}`);
}

function git(root: string, args: string[]): { ok: boolean; out: Buffer } {
  const r = spawnSync('git', ['-C', root, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0) };
}

interface Entry { mode: string; blob: string }

export class Source {
  readonly root: string;
  readonly revision: string;
  readonly name: string;
  private readonly entries: Map<string, Entry>;
  private readonly cache = new Map<string, string | null>();

  private constructor(root: string, revision: string, name: string, entries: Map<string, Entry>) {
    this.root = root;
    this.revision = revision;
    this.name = name;
    this.entries = entries;
  }

  static open(repo: string, rev = 'HEAD'): Source {
    const top = git(repo, ['rev-parse', '--show-toplevel']);
    if (!top.ok) throw new Error(`not a git repository: ${repo}`);
    const root = top.out.toString('utf8').trim();
    const sha = git(root, ['rev-parse', '--verify', `${rev}^{commit}`]);
    if (!sha.ok) throw new Error(`unknown revision: ${rev}`);
    const revision = sha.out.toString('utf8').trim();
    const tree = git(root, ['ls-tree', '-r', '-z', revision]);
    if (!tree.ok) throw new Error(`cannot list tree at ${revision}`);
    const entries = new Map<string, Entry>();
    for (const rec of tree.out.toString('utf8').split('\0')) {
      const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/s.exec(rec);
      if (m) entries.set(m[3], { mode: m[1], blob: m[2] });
    }
    const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out.toString('utf8').trim();
    const name = (common.endsWith('/.git') ? common.slice(0, -5) : root).split('/').pop() || 'repo';
    return new Source(root, revision, name, entries);
  }

  paths(): string[] {
    return [...this.entries.keys()].sort();
  }

  has(path: string): boolean {
    const e = this.entries.get(path);
    return !!e && e.mode !== '120000' && !isSecretPath(path);
  }

  linkTarget(path: string): string | null {
    const e = this.entries.get(path);
    if (!e || e.mode !== '120000') return null;
    const r = git(this.root, ['cat-file', 'blob', e.blob]);
    return r.ok ? r.out.toString('utf8') : null;
  }

  text(path: string): string | null {
    if (this.cache.has(path)) return this.cache.get(path) ?? null;
    let value: string | null = null;
    const e = this.entries.get(path);
    if (e && e.mode !== '120000' && !isSecretPath(path)) {
      const r = git(this.root, ['cat-file', 'blob', e.blob]);
      if (r.ok && r.out.length <= MAX_BYTES) value = r.out.toString('utf8');
    }
    this.cache.set(path, value);
    return value;
  }

  lines(path: string): string[] | null {
    const t = this.text(path);
    return t === null ? null : t.split('\n');
  }
}
