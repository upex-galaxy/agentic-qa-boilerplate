import { basename, dirname, posix } from 'node:path';
import type { Evidence, Gap, GraphEdge, GraphNode, Scenario, Status, Verb } from './graph.ts';
import { ALL } from './graph.ts';
import { redact, type Source } from './source.ts';

interface FindOpts {
  after?: number;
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

export type NodeSpec = Omit<GraphNode, 'evidence' | 'scenarios'> & { scenarios?: Scenario[] };
export type Json = Record<string, unknown>;

const SCRIPT_PATH = /(?:\.?[\w-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|sh|py)\b/g;
const COMMENT = /^\s*(?:\/\/+|#(?!!)|\/\*\*?|\*(?!\/)|<!--)\s?(.*?)(?:\*\/|-->)?\s*$/;
const DIRECTIVE = /^(?:shellcheck|eslint|prettier|biome|oxlint|@ts-|@format|type:|-\*-|vim:|yaml-language-server|syntax=|copyright|license|spdx)/i;

export function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1).replace(/\s+\S*$/, '').replace(/[,;:(]+$/, '')}…`;
}

export function firstSentence(text: string, max = 240): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const end = /[.!?](?=\s+["'`(]?[A-Z]|$)/.exec(t);
  return clip(end && end.index >= 12 ? t.slice(0, end.index + 1) : t, max);
}

export class Builder {
  readonly nodes = new Map<string, GraphNode>();
  readonly edges = new Map<string, GraphEdge>();
  readonly gaps = new Map<string, Gap>();

  constructor(readonly src: Source) {}

  gap(g: Gap): void {
    this.gaps.set(g.id, g);
  }

  quiet(path: string, rule: string, match: RegExp, opts: FindOpts = {}): Evidence | null {
    const lines = this.src.lines(path);
    if (!lines) return null;
    const from = opts.after ?? 0;
    const at = lines.findIndex((l, i) => i >= from && match.test(l));
    if (at < 0) return null;
    let end = at + 1;
    if (opts.through) {
      const close = lines.findIndex((l, i) => i > at && opts.through?.test(l));
      if (close >= 0) end = close + 1;
    }
    return { path, lines: [at + 1, end], rule, match: match.source };
  }

  find(path: string, rule: string, match: RegExp, opts: FindOpts = {}): Evidence | null {
    const ev = this.quiet(path, rule, match, opts);
    if (ev) return ev;
    if (!this.src.lines(path)) this.gap({ id: `manifest-missing:${path}`, kind: 'manifest-missing', path, note: 'This file is not tracked at this revision, or it could not be read.' });
    else this.gap({ id: `pattern-not-found:${path}:${match.source}`, kind: 'pattern-not-found', path, note: `No line matches ${match.source}, so its arrow is left out.` });
    return null;
  }

  node(spec: NodeSpec, evidence: (Evidence | null)[]): boolean {
    const ev = evidence.filter((e): e is Evidence => e !== null);
    if (ev.length === 0) return false;
    this.nodes.set(spec.id, { ...spec, purpose: redact(spec.purpose), scenarios: spec.scenarios ?? ALL, evidence: ev });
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

function parsed(read: () => unknown): Json | null {
  try {
    const v = read();
    return v && typeof v === 'object' ? (v as Json) : null;
  } catch {
    return null;
  }
}

export function parseYaml(text: string | null): Json | null {
  return text === null ? null : parsed(() => Bun.YAML.parse(text));
}

export function parseToml(text: string | null): Json | null {
  return text === null ? null : parsed(() => Bun.TOML.parse(text));
}

export function parseJson(text: string | null): Json | null {
  if (text === null) return null;
  return parsed(() => JSON.parse(text)) ?? parsed(() => Bun.JSONC.parse(text));
}

export interface Frontmatter {
  end: number;
  head: string[];
  get: (key: string) => string;
}

export function frontmatter(lines: string[]): Frontmatter {
  const close = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  const head = /^---\s*$/.test(lines[0] ?? '') && close > 0 ? lines.slice(1, close) : [];
  const doc = head.length ? parseYaml(head.join('\n')) : null;
  return {
    end: head.length ? close : -1,
    head,
    get: (key) => {
      const v = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Json)[k] : undefined), doc);
      if (typeof v === 'string') return v.replace(/\s+/g, ' ').trim();
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      const raw = doc ? undefined : head.find(l => l.startsWith(`${key}:`));
      return raw ? raw.slice(key.length + 1).trim().replace(/^["']|["']$/g, '') : '';
    },
  };
}

export function headerInfo(lines: string[]): { text: string; line: number; probe: string } | null {
  const paragraphs: { text: string; line: number; probe: string }[] = [];
  let open: { text: string; line: number; probe: string } | null = null;
  let started = false;
  for (let i = 0; i < Math.min(lines.length, 60); i++) {
    const m = COMMENT.exec(lines[i]);
    const body = m ? m[1].trim().replace(/^@fileoverview\s*/, '') : '';
    if (!m && started && paragraphs.length > 0) break;
    if (!m || !/[a-z0-9]/i.test(body) || DIRECTIVE.test(body)) {
      open = null;
      continue;
    }
    started = true;
    if (open) open.text += ` ${body}`;
    else {
      open = { text: body, line: i + 1, probe: body.slice(0, 24) };
      paragraphs.push(open);
    }
  }
  const pick = paragraphs.find(p => /^purpose:/i.test(p.text)) ?? paragraphs[0];
  if (!pick) return null;
  const text = pick.text.replace(/^purpose:\s*/i, '');
  return { ...pick, text: firstSentence(text.charAt(0).toUpperCase() + text.slice(1)) };
}

export function firstLine(b: Builder, path: string): Evidence | null {
  return b.find(path, 'file-header', /\S/);
}

export function described(b: Builder, path: string, fallback: string): { purpose: string; evidence: Evidence | null } {
  const info = headerInfo(b.src.lines(path) ?? []);
  if (!info) return { purpose: fallback, evidence: null };
  return { purpose: info.text, evidence: { path, lines: [info.line, info.line], rule: 'file-header', match: esc(info.probe) } };
}

export function resolveScripts(b: Builder, text: string, from: string): string[] {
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

export function scriptNode(b: Builder, path: string): string | null {
  const id = `script:${path}`;
  if (b.nodes.has(id)) return id;
  const d = described(b, path, `Script ${path}`);
  return b.node({ id, kind: 'script', zone: 'feedback', label: basename(path), purpose: d.purpose, status: 'configured' }, [d.evidence ?? firstLine(b, path)]) ? id : null;
}
