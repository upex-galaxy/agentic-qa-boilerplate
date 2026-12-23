import { basename, dirname, posix } from 'node:path';
import type { Evidence, Gap, Graph, GraphEdge, GraphNode, Scenario, Status, Verb } from './graph.ts';
import { ALL, PARSER_VERSION, RULES } from './graph.ts';
import { layout } from './layout.ts';
import type { Source } from './source.ts';

interface FindOpts {
  after?: number;
  span?: number;
  through?: RegExp;
}

interface EdgeSpec {
  from: string;
  verb: Verb;
  to: string;
  condition: string;
  status: Status;
  scenarios?: Scenario[];
  evidence: (Evidence | null)[];
}

type NodeSpec = Omit<GraphNode, 'evidence' | 'scenarios' | 'pos'> & { scenarios?: Scenario[] };
type Json = Record<string, unknown>;

const PROJECT = '.agents/project.yaml';
const SCRIPT_PATH = /(?:\.?[\w-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|sh|py)\b/g;
const HARNESS_FILES: Record<string, RegExp[]> = {
  claude: [/^CLAUDE\.md$/, /^\.claude\//],
  codex: [/^\.codex\//],
  opencode: [/^opencode\.jsonc?$/, /^\.opencode\//],
  pi: [/^\.pi\//],
  antigravity: [/^GEMINI\.md$/, /^\.antigravity\//, /^\.agents\/hooks\.json$/],
  copilot: [/^\.github\/copilot-instructions\.md$/, /^\.github\/instructions\//],
};
const EVENT_LABEL: Record<string, string> = { pull_request: 'Pull request', push: 'Push to a branch', workflow_dispatch: 'Manual run', schedule: 'Schedule', workflow_call: 'Reusable call', merge_group: 'Merge queue' };

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function scenariosOf(event: string): Scenario[] {
  return event === 'pull_request' || event === 'pull_request_target' ? ['pr'] : event === 'push' ? ['push'] : ALL;
}

class Builder {
  readonly nodes = new Map<string, GraphNode>();
  readonly edges = new Map<string, GraphEdge>();
  readonly gaps = new Map<string, Gap>();

  constructor(readonly src: Source) {}

  gap(g: Gap): void {
    this.gaps.set(g.id, g);
  }

  find(path: string, rule: string, match: RegExp, opts: FindOpts = {}): Evidence | null {
    const lines = this.src.lines(path);
    if (!lines) {
      this.gap({ id: `manifest-missing:${path}`, kind: 'manifest-missing', path, note: 'tracked file not found at this revision' });
      return null;
    }
    let start = -1;
    for (let i = opts.after ?? 0; i < lines.length; i++) {
      if (match.test(lines[i])) {
        start = i + 1;
        break;
      }
    }
    if (start < 0) {
      this.gap({ id: `pattern-not-found:${path}:${match.source}`, kind: 'pattern-not-found', path, note: `no line matches ${match.source}` });
      return null;
    }
    let end = start + (opts.span ?? 0);
    if (opts.through) {
      for (let i = start; i < lines.length; i++) {
        if (opts.through.test(lines[i])) {
          end = i + 1;
          break;
        }
      }
    }
    return { path, lines: [start, Math.min(end, lines.length)], rule, match: match.source };
  }

  quiet(path: string, rule: string, match: RegExp, opts: FindOpts = {}): Evidence | null {
    const before = new Map(this.gaps);
    const ev = this.find(path, rule, match, opts);
    this.gaps.clear();
    for (const [k, v] of before) this.gaps.set(k, v);
    return ev;
  }

  node(spec: NodeSpec, evidence: (Evidence | null)[]): boolean {
    const ev = evidence.filter((e): e is Evidence => e !== null);
    if (ev.length === 0) return false;
    this.nodes.set(spec.id, { ...spec, pos: { col: 0, row: 0 }, scenarios: spec.scenarios ?? ALL, evidence: ev });
    return true;
  }

  edge(spec: EdgeSpec): boolean {
    const ev = spec.evidence.filter((e): e is Evidence => e !== null);
    if (ev.length === 0 || !this.nodes.has(spec.from) || !this.nodes.has(spec.to)) return false;
    const id = `${spec.from}|${spec.verb}|${spec.to}`;
    this.edges.set(id, { id, from: spec.from, verb: spec.verb, to: spec.to, condition: spec.condition, status: spec.status, scenarios: spec.scenarios ?? ALL, evidence: ev });
    return true;
  }
}

function parseYaml(text: string | null): Json | null {
  if (text === null) return null;
  try {
    const v = Bun.YAML.parse(text);
    return v && typeof v === 'object' ? (v as Json) : null;
  } catch {
    return null;
  }
}

function parseJson(text: string | null): Json | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Json) : null;
  } catch {
    return null;
  }
}

function frontmatter(lines: string[]): { end: number; get: (k: string) => string } {
  const close = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  const head = lines[0] === '---' && close > 0 ? lines.slice(1, close) : [];
  return {
    end: close,
    get: k => {
      const l = head.find(x => x.startsWith(`${k}:`));
      return l ? l.slice(k.length + 1).trim().replace(/^["']|["']$/g, '') : '';
    },
  };
}

function firstLine(b: Builder, path: string): Evidence | null {
  return b.find(path, 'file-header', /\S/);
}

function headerInfo(lines: string[]): { text: string; line: number } | null {
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const m = /^\s*(?:\/\/|#(?!!)|\*|\/\*\*?)\s*(?:@fileoverview\s*)?(\S.*)$/.exec(lines[i]);
    if (m && !/^[-=*/]+$/.test(m[1])) return { text: m[1].replace(/\*\/\s*$/, '').trim().slice(0, 160), line: i + 1 };
  }
  return null;
}

function headerPurpose(lines: string[]): string {
  return headerInfo(lines)?.text ?? '';
}

function headerEvidence(b: Builder, path: string): Evidence | null {
  const info = headerInfo(b.src.lines(path) ?? []);
  if (!info) return firstLine(b, path);
  return { path, lines: [info.line, info.line], rule: 'file-header', match: esc(info.text.slice(0, 24)) };
}

function resolveScripts(b: Builder, text: string, from: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SCRIPT_PATH)) {
    const parts = m[0].replace(/^\.\//, '').split('/');
    const candidates: string[] = [];
    for (let i = 0; i < Math.min(parts.length, 3); i++) {
      const tail = parts.slice(i).join('/');
      candidates.push(posix.normalize(tail), posix.normalize(posix.join(dirname(from), tail)));
    }
    const hit = candidates.find(c => b.src.has(c) && c !== from);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

function scriptNode(b: Builder, path: string): string | null {
  const id = `script:${path}`;
  if (b.nodes.has(id)) return id;
  const lines = b.src.lines(path) ?? [];
  const purpose = headerPurpose(lines);
  const ok = b.node({ id, kind: 'script', zone: 'feedback', label: basename(path), purpose: purpose || `Script ${path}`, status: 'configured' }, [headerEvidence(b, path)]);
  return ok ? id : null;
}

function instructions(b: Builder): void {
  const files = b.src.paths().filter(p => /(^|\/)(AGENTS|CLAUDE|GEMINI)\.md$/.test(p) || p === '.github/copilot-instructions.md').slice(0, 12);
  for (const path of files) {
    const text = b.src.text(path) ?? '';
    b.node({ id: `instruction:${path}`, kind: 'instruction', zone: 'instructions', label: path, purpose: `Instruction file read by an agent harness`, status: 'configured' }, [firstLine(b, path)]);
    for (const m of text.matchAll(/^@([\w./-]+\.md)\s*$/gm)) {
      const target = posix.normalize(posix.join(dirname(path), m[1]));
      if (b.src.has(target) && files.includes(target)) {
        b.edge({ from: `instruction:${path}`, verb: 'reads', to: `instruction:${target}`, condition: `${path} imports ${target}`, status: 'configured', evidence: [b.find(path, 'markdown-import', new RegExp(`^@${esc(m[1])}\\s*$`))] });
      }
    }
  }
  if (files.length === 0) b.gap({ id: 'manifest-missing:instructions', kind: 'manifest-missing', path: 'AGENTS.md', note: 'no AGENTS.md, CLAUDE.md or GEMINI.md is tracked' });
  for (const path of b.src.paths().filter(p => /^\.claude\/agents\/[^/]+\.md$/.test(p))) {
    const name = basename(path, '.md');
    const lines = b.src.lines(path) ?? [];
    const fm = frontmatter(lines);
    const head = b.find(path, 'frontmatter-key', /^name:/, { through: /^---\s*$/ });
    b.node({ id: `agent:${name}`, kind: 'agent', zone: 'instructions', label: `${name} agent`, purpose: fm.get('description') || `Subagent ${name}`, status: 'configured' }, [head]);
    const omit = b.quiet(path, 'frontmatter-key', /^omitClaudeMd:\s*true/);
    if (omit) b.edge({ from: `agent:${name}`, verb: 'omits', to: 'instruction:CLAUDE.md', condition: 'the agent starts without CLAUDE.md', status: 'configured', evidence: [omit] });
  }
}

function skills(b: Builder): void {
  const paths = b.src.paths().filter(p => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(p));
  const names = new Map<string, string>();
  for (const path of paths) {
    const dir = path.split('/')[2];
    const lines = b.src.lines(path) ?? [];
    const fm = frontmatter(lines);
    const name = fm.get('name') || dir;
    names.set(name, path);
    const head = b.find(path, 'frontmatter-key', /^name:/);
    b.node({ id: `skill:${name}`, kind: 'skill', zone: 'skills', label: name, purpose: (fm.get('description') || `Skill ${name}`).slice(0, 220), status: 'configured' }, [head]);
  }
  for (const [name, path] of names) {
    const lines = b.src.lines(path) ?? [];
    const seen = new Set<string>();
    lines.forEach((l, i) => {
      for (const m of l.matchAll(/Call the Skill tool with "([\w:-]+)"|load `\/([\w-]+)`/g)) {
        const target = m[1] ?? m[2];
        if (target && target !== name && names.has(target) && !seen.has(target) && seen.size < 4) {
          seen.add(target);
          b.edge({ from: `skill:${name}`, verb: 'invokes', to: `skill:${target}`, condition: 'the skill text tells the agent to load it', status: 'documented', evidence: [{ path, lines: [i + 1, i + 1], rule: 'prose-doc', match: esc(target) }] });
        }
      }
    });
  }
}

function delegation(b: Builder, project: Json | null): void {
  const orch = project?.orchestration as Json | undefined;
  if (!orch) return;
  const cfg = b.find(PROJECT, 'yaml-key', /^orchestration:/);
  const cap = orch.max_workers;
  const capLine = b.quiet(PROJECT, 'yaml-key', /^\s*max_workers:/) ?? cfg;
  b.node({ id: 'config:orchestration', kind: 'config', zone: 'delegation', label: cap !== undefined ? `Worker cap: ${String(cap)}` : 'Orchestration profile', purpose: 'The project profile configures how many workers run at once', status: 'configured' }, [capLine]);
  b.node({ id: 'worker:fleet', kind: 'worker', zone: 'delegation', label: 'Fleet workers', purpose: 'Documented handoff only: no live fleet is inferred', status: 'documented' }, [capLine]);
  b.edge({ from: 'config:orchestration', verb: 'configures', to: 'worker:fleet', condition: 'caps concurrent workers', status: 'configured', evidence: [capLine] });
  for (const n of [...b.nodes.values()].filter(x => x.kind === 'skill' && /orchestrat/i.test(x.id))) {
    const path = `.agents/skills/${n.id.slice(6)}/SKILL.md`;
    const lines = b.src.lines(path) ?? [];
    const fm = frontmatter(lines);
    const idx = lines.findIndex((l, i) => i > fm.end && /orchestrat/i.test(l));
    if (idx >= 0) b.edge({ from: n.id, verb: 'delegates', to: 'worker:fleet', condition: 'the skill sends work to a fleet', status: 'documented', evidence: [{ path, lines: [idx + 1, idx + 1], rule: 'prose-doc', match: 'orchestrat' }] });
  }
}

function eventsOf(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (on && typeof on === 'object') return Object.keys(on as Json);
  return [];
}

function artifactKey(value: string): { key: string; label: string } {
  const label = value.replace(/\$\{\{[^}]*\}\}/g, '<sha>').replace(/\$\{?[A-Z_]+\}?/g, '<sha>');
  return { key: label.split('<sha>')[0].replace(/-$/, ''), label };
}

function workflows(b: Builder, project: Json | null): void {
  const files = b.src.paths().filter(p => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p));
  if (files.length === 0) {
    b.gap({ id: 'manifest-missing:.github/workflows', kind: 'manifest-missing', path: '.github/workflows', note: 'no GitHub Actions workflow is tracked' });
    return;
  }
  const byName = new Map<string, string>();
  const meta = new Map<string, { doc: Json | null; text: string; lines: string[] }>();
  for (const f of files) {
    const text = b.src.text(f) ?? '';
    const doc = parseYaml(text);
    const base = basename(f).replace(/\.ya?ml$/, '');
    const name = typeof doc?.name === 'string' ? doc.name : base;
    byName.set(name, `ci:${base}`);
    meta.set(f, { doc, text, lines: text.split('\n') });
    const head = b.quiet(f, 'workflow-name', /^name:/) ?? b.find(f, 'workflow-name', /^(on|jobs):/);
    b.node({ id: `ci:${base}`, kind: 'ci-job', zone: 'verdict', label: name, purpose: `GitHub Actions workflow ${basename(f)}`, status: 'configured' }, [head]);
  }
  const written: { f: string; base: string; key: string; label: string; line: number }[] = [];
  const read: { base: string; key: string; line: number; f: string }[] = [];
  for (const f of files) {
    const { doc, lines } = meta.get(f) as { doc: Json | null; lines: string[] };
    const base = basename(f).replace(/\.ya?ml$/, '');
    const id = `ci:${base}`;
    const onLine = b.quiet(f, 'workflow-on', /^on:/)?.lines[0] ?? 0;
    const on = doc?.on;
    for (const e of eventsOf(on)) {
      if (e === 'workflow_run') {
        const wr = (on as Json).workflow_run as Json | undefined;
        const upstream = Array.isArray(wr?.workflows) ? (wr.workflows as string[]) : [];
        const wrLine = b.quiet(f, 'workflow-on', /^\s*workflow_run:/, { after: onLine })?.lines[0] ?? onLine;
        for (const u of upstream) {
          const from = byName.get(u);
          if (from) b.edge({ from, verb: 'triggers', to: id, condition: 'workflow_run of ' + u, status: 'configured', evidence: [b.find(f, 'workflow-on', new RegExp(`workflows:.*${esc(u)}|^\\s*-\\s*["']?${esc(u)}`), { after: wrLine })] });
        }
        continue;
      }
      const evId = `event:${e}`;
      const ev = b.quiet(f, 'workflow-on', new RegExp(`^\\s*${esc(e)}:|^on:.*\\b${esc(e)}\\b|^\\s*-\\s*${esc(e)}\\s*$`), { after: onLine > 0 ? onLine - 1 : 0 });
      if (!b.nodes.has(evId)) b.node({ id: evId, kind: 'event', zone: 'verdict', label: EVENT_LABEL[e] ?? e.replace(/_/g, ' '), purpose: `GitHub event ${e}`, status: 'configured', scenarios: scenariosOf(e) }, [ev]);
      b.edge({ from: evId, verb: 'triggers', to: id, condition: `${e} event`, status: 'configured', scenarios: scenariosOf(e), evidence: [ev] });
    }
    lines.forEach((l, i) => {
      if (/upload-artifact/.test(l)) {
        for (let k = i + 1; k < Math.min(lines.length, i + 9); k++) {
          const m = /^\s+name:\s*(\S.*?)\s*$/.exec(lines[k]);
          if (m) {
            const { key, label } = artifactKey(m[1].replace(/^["']|["']$/g, ''));
            if (key.length >= 3) written.push({ f, base, key, label, line: k + 1 });
            break;
          }
        }
      }
      const d = /(?:gh run download.*--name\s+["']?([^"'\s]+)|^\s+name:\s*(\S+).*)/.exec(l);
      const nearDownload = /download-artifact/.test(lines.slice(Math.max(0, i - 6), i).join('\n')) && /^\s+name:/.test(l);
      const value = /gh run download/.test(l) ? d?.[1] : nearDownload ? d?.[2] : undefined;
      if (value) {
        const { key } = artifactKey(value.replace(/^["']|["']$/g, ''));
        if (key.length >= 3) read.push({ base, key, line: i + 1, f });
      }
    });
  }
  for (const w of written) {
    const readers = read.filter(r => r.key === w.key && r.base !== w.base);
    if (readers.length === 0) continue;
    const id = `artifact:${w.key}`;
    b.node({ id, kind: 'artifact', zone: 'verdict', label: w.label, purpose: 'An artifact one workflow uploads and another downloads', status: 'configured' }, [{ path: w.f, lines: [w.line, w.line], rule: 'workflow-uses', match: 'name:' }]);
    b.edge({ from: `ci:${w.base}`, verb: 'writes', to: id, condition: 'the upload step runs', status: 'configured', evidence: [{ path: w.f, lines: [w.line, w.line], rule: 'workflow-uses', match: 'name:' }] });
    for (const r of readers) b.edge({ from: `ci:${r.base}`, verb: 'reads', to: id, condition: 'downloads the artifact of the run', status: 'configured', evidence: [{ path: r.f, lines: [r.line, r.line], rule: 'workflow-uses', match: esc(r.key) }] });
  }
  checks(b, files, meta);
  contract(b, project, files, meta);
}

function checks(b: Builder, files: string[], meta: Map<string, { lines: string[] }>): void {
  for (const f of files) {
    const lines = meta.get(f)?.lines ?? [];
    const base = basename(f).replace(/\.ya?ml$/, '');
    const comment = (rx: RegExp) => {
      const i = lines.findIndex(l => /^\s*#/.test(l) && rx.test(l));
      return i < 0 ? null : ({ path: f, lines: [i + 1, i + 1], rule: 'workflow-comment', match: rx.source } as Evidence);
    };
    const required = comment(/\(the required check\)/);
    const after = comment(/detection after the push, never a/);
    lines.forEach((l, i) => {
      const m = /^\s*(\w+)\)\s*name='([^']+)'\s*;;/.exec(l);
      if (!m) return;
      const sc = scenariosOf(m[1]);
      const ev: Evidence = { path: f, lines: [i + 1, i + 1], rule: 'workflow-step', match: `${m[1]}\\)\\s*name='${esc(m[2])}'` };
      const id = `check:${m[2]}`;
      b.node({ id, kind: 'check', zone: 'verdict', label: m[2], purpose: `Check the workflow posts for a ${m[1].replace(/_/g, ' ')}`, status: 'configured', scenarios: sc }, [ev]);
      b.edge({ from: `ci:${base}`, verb: 'writes', to: id, condition: `event is ${m[1].replace(/_/g, ' ')}`, status: 'configured', scenarios: sc, evidence: [ev] });
      if (m[1] === 'pull_request' && required) {
        b.node({ id: 'gate:merge', kind: 'decision', zone: 'verdict', label: 'Merge gate (if required)', purpose: 'A red required check blocks the merge', status: 'documented', scenarios: ['pr'] }, [required]);
        const policy = b.quiet('scripts/git-policy.ts', 'source-constant', /EDD_CHECK = '[^']+'/);
        b.edge({ from: id, verb: 'gates', to: 'gate:merge', condition: 'only when the host ruleset requires the check', status: 'documented', scenarios: ['pr'], evidence: [required, policy] });
        b.gap({ id: 'not-inspected:host-ruleset', kind: 'not-inspected', path: f, note: 'whether the host requires this check is a remote setting; no remote was read' });
      }
      if (m[1] === 'push' && after) {
        b.node({ id: 'report:post-push', kind: 'artifact', zone: 'verdict', label: 'Report after the push', purpose: 'A red result reaches people after the code landed', status: 'documented', scenarios: ['push'] }, [after]);
        b.edge({ from: id, verb: 'returns', to: 'report:post-push', condition: 'detection after the push, never a gate', status: 'documented', scenarios: ['push'], evidence: [after] });
      }
    });
  }
}

function contract(b: Builder, project: Json | null, files: string[], meta: Map<string, { text: string }>): void {
  const ev = project?.evidence as { static?: { id?: string; where?: string[] }[] } | undefined;
  if (!ev) return;
  const head = b.find(PROJECT, 'yaml-key', /^evidence:/);
  b.node({ id: 'policy:evidence-contract', kind: 'policy', zone: 'policy', label: 'Evidence contract', purpose: 'Which checks a change needs, at which depth, and where they run', status: 'configured' }, [head]);
  for (const c of (ev.static ?? []).slice(0, 8)) {
    if (!c.id) continue;
    const where = (c.where ?? []).join(', ');
    const entry = b.find(PROJECT, 'yaml-key', new RegExp(`\\{\\s*id:\\s*${esc(c.id)}\\s*,`));
    b.node({ id: `policy:check-${c.id}`, kind: 'policy', zone: 'policy', label: `${c.id} check`, purpose: `Static check that runs at: ${where || 'unspecified'}`, status: 'configured' }, [entry]);
    b.edge({ from: `policy:check-${c.id}`, verb: 'configures', to: 'policy:evidence-contract', condition: `where: ${where}`, status: 'configured', evidence: [entry] });
  }
  const edd = b.src.has('scripts/edd.ts');
  if (edd) b.node({ id: 'script:edd', kind: 'script', zone: 'policy', label: 'bun run edd', purpose: 'Plans and gates the evidence for a change', status: 'configured' }, [b.quiet('package.json', 'package-script', /^\s*"edd":\s*"bun scripts\/edd\.ts"/)]);
  for (const f of files) {
    const text = meta.get(f)?.text ?? '';
    if (!/scripts\/edd\.ts\s+plan/.test(text)) continue;
    const id = `ci:${basename(f).replace(/\.ya?ml$/, '')}`;
    b.edge({ from: 'policy:evidence-contract', verb: 'configures', to: id, condition: 'the plan step reads the base contract', status: 'documented', evidence: [b.quiet(f, 'workflow-comment', /contract/i)] });
    if (edd) b.edge({ from: id, verb: 'invokes', to: 'script:edd', condition: 'plan step', status: 'configured', evidence: [b.quiet(f, 'workflow-step', /^\s+bun scripts\/edd\.ts plan/)] });
  }
}

function hookEntries(doc: Json): { event: string; matcher: string; commands: string[] }[] {
  const out: { event: string; matcher: string; commands: string[] }[] = [];
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Json)) {
      if (Array.isArray(v) && /^[A-Z][A-Za-z]+$/.test(k) && v.every(x => x && typeof x === 'object' && ('command' in (x as Json) || 'hooks' in (x as Json)))) {
        for (const item of v as Json[]) {
          const inner = Array.isArray(item.hooks) ? (item.hooks as Json[]) : [item];
          out.push({ event: k, matcher: typeof item.matcher === 'string' ? item.matcher : '', commands: inner.map(h => String(h.command ?? '')).filter(Boolean) });
        }
      } else walk(v);
    }
  };
  walk(doc);
  return out;
}

function hooks(b: Builder): void {
  const sources: [string, string][] = [['.claude/settings.json', 'Claude'], ['.codex/hooks.json', 'Codex'], ['.agents/hooks.json', 'Agents'], ['.cursor/hooks.json', 'Cursor']];
  for (const [path, harness] of sources) {
    if (!b.src.has(path)) continue;
    const doc = parseJson(b.src.text(path));
    if (!doc) continue;
    for (const h of hookEntries(doc)) {
      const id = `hook:${path}#${h.event}:${h.matcher || '*'}`;
      const evLine = b.find(path, 'hook-registration', new RegExp(`"${esc(h.event)}"\\s*:`));
      if (!evLine) continue;
      const mLine = h.matcher ? b.quiet(path, 'hook-registration', new RegExp(`"matcher"\\s*:\\s*"${esc(h.matcher.replace(/\\/g, '\\\\'))}"`), { after: evLine.lines[0] - 1 }) : null;
      const ev = mLine ?? evLine;
      b.node({ id, kind: 'hook', zone: 'feedback', label: `${harness} ${h.event}${h.matcher ? ` (${h.matcher.length > 18 ? `${h.matcher.slice(0, 17)}…` : h.matcher})` : ''}`, purpose: `Runs on ${h.event}${h.matcher ? ` for ${h.matcher}` : ''}`, status: 'configured' }, [ev]);
      const seen = new Set<string>();
      for (const cmd of h.commands) {
        for (const s of resolveScripts(b, cmd, path)) {
          if (seen.has(s)) continue;
          seen.add(s);
          const sid = scriptNode(b, s);
          if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: `after ${h.event}`, status: 'configured', evidence: [b.find(path, 'hook-command', new RegExp(esc(basename(s))), { after: ev.lines[0] - 1 })] });
        }
      }
    }
  }
  for (const path of b.src.paths().filter(p => /^\.husky\/[a-z-]+$/.test(p))) {
    const id = `hook:${path}`;
    b.node({ id, kind: 'hook', zone: 'feedback', label: `git ${basename(path)}`, purpose: `Git hook ${basename(path)} run by husky`, status: 'configured' }, [firstLine(b, path)]);
    for (const s of resolveScripts(b, b.src.text(path) ?? '', path).slice(0, 3)) {
      const sid = scriptNode(b, s);
      if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: `git ${basename(path)}`, status: 'configured', evidence: [b.find(path, 'hook-command', new RegExp(esc(basename(s))))] });
    }
  }
  const exts = b.src.paths().filter(p => /^\.pi\/extensions\/[^/]+\.js$/.test(p) || /^\.opencode\/plugins\/[^/]+\.js$/.test(p));
  for (const path of exts) {
    const id = `extension:${path}`;
    const purpose = headerPurpose(b.src.lines(path) ?? []);
    b.node({ id, kind: 'extension', zone: 'feedback', label: basename(path), purpose: purpose || `Harness extension ${path}`, status: 'configured' }, [headerEvidence(b, path)]);
    for (const s of resolveScripts(b, b.src.text(path) ?? '', path).slice(0, 3)) {
      const sid = scriptNode(b, s);
      if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: 'the extension imports the script', status: 'configured', evidence: [b.find(path, 'hook-command', new RegExp(esc(basename(s))))] });
    }
  }
}

function tools(b: Builder): void {
  const text = b.src.text('.mcp.json');
  if (text === null) {
    b.gap({ id: 'manifest-missing:.mcp.json', kind: 'manifest-missing', path: '.mcp.json', note: 'tracked file not found at this revision' });
    return;
  }
  const doc = parseJson(text);
  if (!doc) {
    b.gap({ id: 'pattern-not-found:.mcp.json:parse', kind: 'pattern-not-found', path: '.mcp.json', note: 'file is not valid JSON' });
    return;
  }
  const ids = Object.keys((doc.mcpServers as Json | undefined) ?? {}).sort();
  const callers = b.src.paths().filter(p => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(p) || /^\.claude\/agents\/[^/]+\.md$/.test(p));
  ids.forEach((id) => {
    const decl = b.find('.mcp.json', 'json-key', new RegExp(`^\\s*"${esc(id)}"\\s*:\\s*\\{`));
    const calls: { path: string; ev: Evidence }[] = [];
    for (const path of callers) {
      const lines = b.src.lines(path) ?? [];
      const close = lines.findIndex((l, k) => k > 0 && /^---\s*$/.test(l));
      const head = lines.slice(0, close < 0 ? 0 : close);
      const rx = `^(allowed-tools|tools):.*mcp__${esc(id)}__`;
      const idx = head.findIndex(l => new RegExp(rx).test(l));
      if (idx >= 0) calls.push({ path, ev: { path, lines: [idx + 1, idx + 1], rule: 'frontmatter-key', match: rx } });
    }
    b.node({ id: `mcp:${id}`, kind: 'mcp-server', zone: 'tools', label: id, purpose: 'Declared MCP server', status: 'configured', connection: calls.length > 0 ? 'called' : 'disconnected', note: calls.length > 0 ? 'a tracked skill or agent lists its tools' : 'declared only: no tracked skill or agent lists a tool of this server' }, [decl]);
    for (const c of calls) {
      const owner = c.path.startsWith('.claude/agents/') ? `agent:${basename(c.path, '.md')}` : `skill:${c.path.split('/')[2]}`;
      b.edge({ from: owner, verb: 'invokes', to: `mcp:${id}`, condition: 'the tool list names this server', status: 'configured', evidence: [c.ev] });
    }
  });
}

function inferred(b: Builder): void {
  const edd = '.agents/skills/edd/SKILL.md';
  if (b.src.has(edd)) b.edge({ from: 'worker:fleet', verb: 'triggers', to: 'event:pull_request', condition: 'a worker that opens a PR starts the CI run', status: 'inferred', scenarios: ['pr'], evidence: [b.quiet(edd, 'prose-doc', /Watch your own PR/)] });
}

function harnessGaps(b: Builder, project: Json | null): void {
  const declared = Array.isArray(project?.harnesses) ? (project.harnesses as string[]) : [];
  const paths = b.src.paths();
  for (const h of declared.sort()) {
    const rx = HARNESS_FILES[h];
    if (rx && !paths.some(p => rx.some(r => r.test(p)))) b.gap({ id: `manifest-missing:harness-${h}`, kind: 'manifest-missing', path: PROJECT, note: `harness ${h} is declared in project.yaml but no tracked file belongs to it` });
  }
}

export function extract(src: Source): Graph {
  const b = new Builder(src);
  const project = parseYaml(src.text(PROJECT));
  if (project === null) b.gap({ id: `manifest-missing:${PROJECT}`, kind: 'manifest-missing', path: PROJECT, note: 'no project profile is tracked; policy and delegation are skipped' });
  instructions(b);
  skills(b);
  workflows(b, project);
  delegation(b, project);
  hooks(b);
  tools(b);
  inferred(b);
  harnessGaps(b, project);
  const nodes = [...b.nodes.values()].sort((x, y) => x.id.localeCompare(y.id));
  const ids = new Set(nodes.map(n => n.id));
  const edges = [...b.edges.values()].filter(e => ids.has(e.from) && ids.has(e.to)).sort((x, y) => x.id.localeCompare(y.id));
  layout(nodes, edges);
  const gaps = [...b.gaps.values()].sort((x, y) => x.id.localeCompare(y.id));
  return { schema: 'harness-graph/1', parser: PARSER_VERSION, repo: src.name, revision: src.revision, nodes, edges, gaps, rules: RULES };
}
