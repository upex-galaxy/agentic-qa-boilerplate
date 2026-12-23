import type { Source } from './source.ts';

export type Status = 'configured' | 'documented' | 'inferred' | 'observed';
export type Scenario = 'pr' | 'push';
export type Verb = 'reads' | 'writes' | 'invokes' | 'delegates' | 'returns' | 'triggers' | 'configures' | 'gates' | 'requires';
export type Zone = 'instructions' | 'skills' | 'delegation' | 'feedback' | 'tools' | 'policy' | 'verdict' | 'automation';

export interface Evidence {
  path: string;
  lines: [number, number];
  rule: string;
  match: string;
}

export interface GraphNode {
  id: string;
  kind: string;
  zone: Zone;
  label: string;
  purpose: string;
  status: Status;
  scenarios: Scenario[];
  evidence: Evidence[];
  connection?: 'called' | 'disconnected';
  note?: string;
  group?: string;
  harness?: string;
  event?: string;
  matchers?: string[];
  where?: string[];
}

export interface GraphEdge {
  id: string;
  from: string;
  verb: Verb;
  to: string;
  condition: string;
  status: Status;
  scenarios: Scenario[];
  evidence: Evidence[];
}

export interface Gap {
  id: string;
  kind: 'manifest-missing' | 'pattern-not-found' | 'external' | 'not-inspected';
  path: string;
  note: string;
}

export interface Graph {
  schema: 'harness-graph/1';
  parser: string;
  repo: string;
  revision: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  gaps: Gap[];
  rules: Record<string, string>;
}

export const PARSER_VERSION = 'harness-diagrammer/0.3.0';
export const ALL: Scenario[] = ['pr', 'push'];

export const RULES: Record<string, string> = {
  'markdown-import': 'A Markdown line that imports another file with @path.',
  'frontmatter-key': 'A key in the YAML frontmatter of an agent or skill file.',
  'yaml-key': 'A key or entry in a tracked YAML manifest.',
  'json-key': 'A key in a tracked JSON or TOML manifest.',
  'workflow-on': 'An event under the on: key of a GitHub Actions workflow.',
  'workflow-name': 'The name: of a GitHub Actions workflow.',
  'workflow-step': 'A step line in a workflow that runs a named command or action.',
  'workflow-comment': 'A comment in a workflow that documents its role.',
  'hook-registration': 'A hook event registered in a harness settings file.',
  'hook-command': 'The command a registered hook runs.',
  'package-script': 'A script entry in package.json.',
  'prose-doc': 'A sentence in a tracked Markdown file that documents the link.',
  'source-constant': 'A constant in a tracked source file.',
  'file-header': 'The header of a tracked file, or its first line when it has no header.',
  'workflow-uses': 'A workflow step that uploads or downloads a named artifact.',
};

export function evidenceFor(src: Source, e: Evidence): string[] | null {
  const lines = src.lines(e.path);
  if (!lines) return null;
  const [a, b] = e.lines;
  if (a < 1 || b < a || b > lines.length) return null;
  const rx = new RegExp(e.match);
  for (let i = a; i <= b; i++) if (rx.test(lines[i - 1])) return lines.slice(a - 1, b);
  return null;
}

export function stable(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map(k => [k, sortKeys(o[k])]));
  }
  return v;
}

export function validate(g: Graph, src: Source): string[] {
  const errors: string[] = [];
  const ids = new Set(g.nodes.map(n => n.id));
  if (ids.size !== g.nodes.length) errors.push('duplicate node id');
  for (const n of g.nodes) {
    if (n.evidence.length === 0) errors.push(`node ${n.id} has no evidence`);
    for (const e of n.evidence) if (!evidenceFor(src, e)) errors.push(`node ${n.id}: unresolved evidence ${e.path}:${e.lines.join('-')}`);
  }
  for (const e of g.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) errors.push(`edge ${e.id}: endpoint missing`);
    if (e.evidence.length === 0) errors.push(`edge ${e.id} has no evidence`);
    for (const ev of e.evidence) if (!evidenceFor(src, ev)) errors.push(`edge ${e.id}: unresolved evidence ${ev.path}:${ev.lines.join('-')}`);
    if (e.status === 'observed') errors.push(`edge ${e.id}: observed is reserved for run evidence`);
  }
  return errors;
}
