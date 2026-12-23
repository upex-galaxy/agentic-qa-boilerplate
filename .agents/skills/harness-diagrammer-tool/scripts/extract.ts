import { basename } from 'node:path';
import type { Evidence, Gap, Graph, GraphEdge, GraphNode, Scenario, Status, Verb } from './graph.ts';
import { ALL, PARSER_VERSION, RULES } from './graph.ts';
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

type NodeSpec = Omit<GraphNode, 'evidence' | 'scenarios'> & { scenarios?: Scenario[] };

const RUN = '.github/workflows/edd-run.yml';
const JUDGE = '.github/workflows/edd-judge.yml';
const PROJECT = '.agents/project.yaml';

const HARNESS_MANIFESTS: Record<string, string[]> = {
  claude: ['CLAUDE.md', '.claude/settings.json', '.mcp.json'],
  codex: ['.codex/hooks.json', '.codex/config.toml'],
  opencode: ['opencode.jsonc', '.opencode/plugins/personality-reinject.js'],
  pi: ['.pi/mcp.json', '.pi/extensions/agentic-qa.js'],
};

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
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

  node(spec: NodeSpec, evidence: (Evidence | null)[]): boolean {
    const ev = evidence.filter((e): e is Evidence => e !== null);
    if (ev.length === 0) return false;
    this.nodes.set(spec.id, { ...spec, scenarios: spec.scenarios ?? ALL, evidence: ev });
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

function parseYaml(src: Source, path: string): Record<string, unknown> | null {
  const t = src.text(path);
  if (t === null) return null;
  try {
    const v = Bun.YAML.parse(t);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function instructions(b: Builder): void {
  const imp = b.find('CLAUDE.md', 'markdown-import', /^@AGENTS\.md\s*$/);
  b.node({ id: 'instruction:CLAUDE.md', kind: 'instruction', zone: 'instructions', label: 'CLAUDE.md', purpose: 'Claude Code entry file that imports AGENTS.md', status: 'configured', pos: { col: 1, row: 0 } }, [imp]);
  b.node({ id: 'instruction:AGENTS.md', kind: 'instruction', zone: 'instructions', label: 'AGENTS.md', purpose: 'The one instruction body every harness reads', status: 'configured', pos: { col: 2, row: 0 } }, [b.find('AGENTS.md', 'prose-doc', /^# AGENTS\.md/)]);
  b.edge({ from: 'instruction:CLAUDE.md', verb: 'reads', to: 'instruction:AGENTS.md', condition: 'Claude Code loads CLAUDE.md, which imports AGENTS.md', status: 'configured', evidence: [imp] });

  const agents = b.src.paths().filter(p => /^\.claude\/agents\/[^/]+\.md$/.test(p));
  agents.forEach((path, k) => {
    const name = basename(path, '.md');
    const head = b.find(path, 'frontmatter-key', /^name:/, { through: /^---\s*$/ });
    const lines = b.src.lines(path) ?? [];
    const desc = lines.find(l => l.startsWith('description:'))?.slice(12).trim() ?? '';
    b.node({ id: `agent:${name}`, kind: 'agent', zone: 'instructions', label: `${name} helper`, purpose: desc, status: 'configured', pos: { col: k === 0 ? 0 : 2 + k, row: 0 } }, [head]);
    b.edge({ from: `agent:${name}`, verb: 'omits', to: 'instruction:CLAUDE.md', condition: 'the helper starts without CLAUDE.md', status: 'configured', evidence: [b.find(path, 'frontmatter-key', /^omitClaudeMd:\s*true/)] });
  });
}

function delegation(b: Builder, project: Record<string, unknown> | null): void {
  const orch = (project?.orchestration ?? {}) as Record<string, unknown>;
  const cap = orch.max_workers;
  const cfg = b.find(PROJECT, 'yaml-key', /^\s*max_workers:/);
  b.node({ id: 'config:orchestration', kind: 'config', zone: 'delegation', label: `Worker cap: ${cap ?? 'unset'}`, purpose: 'The project profile limits how many workers run at once', status: 'configured', pos: { col: 3, row: 1 } }, [cfg]);

  const skillPath = '.agents/skills/orca-orchestration/SKILL.md';
  const redirect = b.find(skillPath, 'prose-doc', /load `\/agent-orchestration`/);
  b.node({ id: 'skill:orca-orchestration', kind: 'skill', zone: 'delegation', label: 'orca-orchestration', purpose: 'Redirects every fleet step to the user-level agent-orchestration skill', status: 'configured', pos: { col: 1, row: 1 } }, [b.find(skillPath, 'frontmatter-key', /^name:\s*orca-orchestration/)]);
  const seamPath = '.agents/skills/agentic-qa-core/references/fleet-launch-seam.md';
  b.node({ id: 'ref:fleet-launch-seam', kind: 'reference', zone: 'delegation', label: 'Fleet launch seam', purpose: 'How a workflow skill hands a brief to a worker', status: 'documented', pos: { col: 0, row: 1 } }, [b.find(seamPath, 'prose-doc', /^# Fleet launch seam/)]);
  b.node({ id: 'worker:fleet', kind: 'worker', zone: 'delegation', label: 'Fleet workers', purpose: 'Documented handoff only: no live fleet is inferred', status: 'documented', pos: { col: 2, row: 1 } }, [cfg, redirect]);
  b.edge({ from: 'skill:orca-orchestration', verb: 'reads', to: 'ref:fleet-launch-seam', condition: 'repo-specific launch rules stay in this reference', status: 'documented', evidence: [b.find(skillPath, 'prose-doc', /fleet-launch-seam\.md/)] });
  b.edge({ from: 'skill:orca-orchestration', verb: 'delegates', to: 'worker:fleet', condition: 'through the user-level agent-orchestration skill', status: 'documented', evidence: [redirect] });
  b.edge({ from: 'config:orchestration', verb: 'configures', to: 'worker:fleet', condition: 'caps concurrent workers', status: 'configured', evidence: [cfg] });
  if (redirect) b.gap({ id: 'external:agent-orchestration', kind: 'external', path: skillPath, note: 'agent-orchestration is a user-level skill outside the tracked files' });
}

function feedback(b: Builder): void {
  const scriptPath = '.agents/hooks/doc-contracts.mjs';
  b.node({ id: 'script:doc-contracts', kind: 'script', zone: 'feedback', label: 'doc-contracts hook', purpose: 'Reads an edit and names the pages a marked region documents', status: 'configured', pos: { col: 1, row: 2.5 } }, [b.find(scriptPath, 'script-header', /Edit-time reminder/)]);
  b.node({ id: 'artifact:docs-reminder', kind: 'artifact', zone: 'feedback', label: 'DOCS: reminder', purpose: 'One line added to the agent context once per session per label', status: 'documented', pos: { col: 2, row: 2.5 } }, [b.find(scriptPath, 'script-header', /`DOCS:` line/)]);
  b.edge({ from: 'script:doc-contracts', verb: 'returns', to: 'artifact:docs-reminder', condition: 'the edit lands inside a LINT.IfChange region', status: 'documented', evidence: [b.find(scriptPath, 'script-header', /`DOCS:` line/)] });

  const sources: [string, string, string, number][] = [
    ['.claude/settings.json', 'hook:claude-posttooluse', 'Claude Code PostToolUse', 2],
    ['.codex/hooks.json', 'hook:codex-posttooluse', 'Codex PostToolUse', 3],
  ];
  for (const [path, id, label, row] of sources) {
    const reg = b.find(path, 'hook-registration', /"PostToolUse"\s*:/, { through: /doc-contracts\.mjs/ });
    b.node({ id, kind: 'hook', zone: 'feedback', label, purpose: 'Runs after every file edit', status: 'configured', pos: { col: 0, row } }, [reg]);
    const after = reg ? reg.lines[0] : 0;
    b.edge({ from: id, verb: 'invokes', to: 'script:doc-contracts', condition: 'after an edit tool call', status: 'configured', evidence: [b.find(path, 'hook-command', /doc-contracts\.mjs/, { after })] });
  }
}

function tools(b: Builder): void {
  const text = b.src.text('.mcp.json');
  if (text === null) {
    b.gap({ id: 'manifest-missing:.mcp.json', kind: 'manifest-missing', path: '.mcp.json', note: 'tracked file not found at this revision' });
    return;
  }
  let ids: string[] = [];
  try {
    ids = Object.keys((JSON.parse(text) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}).sort();
  } catch {
    b.gap({ id: 'pattern-not-found:.mcp.json:parse', kind: 'pattern-not-found', path: '.mcp.json', note: 'file is not valid JSON' });
    return;
  }
  const callers = b.src.paths().filter(p => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(p) || /^\.claude\/agents\/[^/]+\.md$/.test(p));
  ids.forEach((id, i) => {
    const decl = b.find('.mcp.json', 'json-key', new RegExp(`^\\s*"${esc(id)}"\\s*:\\s*\\{`));
    const calls: { path: string; ev: Evidence }[] = [];
    for (const path of callers) {
      const lines = b.src.lines(path) ?? [];
      const close = lines.findIndex((l, k) => k > 0 && /^---\s*$/.test(l));
      const head = lines.slice(0, close < 0 ? 0 : close);
      const idx = head.findIndex(l => new RegExp(`^(allowed-tools|tools):.*mcp__${esc(id)}__`).test(l));
      if (idx >= 0) calls.push({ path, ev: { path, lines: [idx + 1, idx + 1], rule: 'frontmatter-key', match: `^(allowed-tools|tools):.*mcp__${esc(id)}__` } });
    }
    b.node({ id: `mcp:${id}`, kind: 'mcp-server', zone: 'tools', label: id, purpose: 'Declared MCP server', status: 'configured', pos: { col: 4 + (i % 2), row: Math.floor(i / 2) }, connection: calls.length > 0 ? 'called' : 'disconnected', note: calls.length > 0 ? 'a tracked skill or agent lists its tools' : 'declared only: no tracked skill or agent lists a tool of this server' }, [decl]);
    for (const c of calls) {
      const owner = c.path.startsWith('.claude/agents/') ? `agent:${basename(c.path, '.md')}` : `skill:${c.path.split('/')[2]}`;
      if (!b.nodes.has(owner)) b.node({ id: owner, kind: owner.startsWith('agent:') ? 'agent' : 'skill', zone: 'tools', label: owner.split(':')[1], purpose: 'Lists tools of an MCP server', status: 'configured', pos: { col: 4 + (i % 2), row: 2 + Math.floor(i / 2) } }, [c.ev]);
      b.edge({ from: owner, verb: 'invokes', to: `mcp:${id}`, condition: 'the tool list names this server', status: 'configured', evidence: [c.ev] });
    }
  });
}

function policy(b: Builder, project: Record<string, unknown> | null): void {
  const evidence = (project?.evidence ?? {}) as { static?: { id?: string; where?: string[] }[] };
  const check = (evidence.static ?? []).find(c => c.id && c.where?.includes('pre-push') && c.where.includes('ci'));
  const contract = b.find(PROJECT, 'yaml-key', /^evidence:/);
  b.node({ id: 'policy:evidence-contract', kind: 'policy', zone: 'policy', label: 'Evidence contract', purpose: 'Which checks a change needs, at which depth, and where they run', status: 'configured', pos: { col: 1, row: 7 } }, [contract]);
  const scriptOk = b.src.has('scripts/edd.ts');
  if (!scriptOk) b.gap({ id: 'manifest-missing:scripts/edd.ts', kind: 'manifest-missing', path: 'scripts/edd.ts', note: 'the evidence gate script is not tracked here' });
  b.node({ id: 'script:edd', kind: 'script', zone: 'policy', label: 'bun run edd', purpose: 'Plans and gates the evidence for a change', status: 'configured', pos: { col: 2, row: 7 } }, scriptOk ? [b.find('package.json', 'package-script', /^\s*"edd":\s*"bun scripts\/edd\.ts"/)] : []);
  if (check?.id) {
    const where = (check.where ?? []).join(' and ');
    const entry = b.find(PROJECT, 'yaml-key', new RegExp(`\\{\\s*id:\\s*${esc(check.id)}\\s*,`));
    b.node({ id: `policy:check-${check.id}`, kind: 'policy', zone: 'policy', label: `${check.id} check`, purpose: `Example static check: runs at ${where}`, status: 'configured', pos: { col: 0, row: 7 } }, [entry]);
    b.edge({ from: `policy:check-${check.id}`, verb: 'configures', to: 'policy:evidence-contract', condition: `where: ${where}`, status: 'configured', evidence: [entry] });
  }
  b.edge({ from: 'policy:evidence-contract', verb: 'configures', to: 'ci:edd-run', condition: 'the plan step reads the base contract', status: 'documented', evidence: [b.find(RUN, 'workflow-comment', /BASE contract requires/)] });
  b.edge({ from: 'ci:edd-run', verb: 'invokes', to: 'script:edd', condition: 'plan step', status: 'configured', evidence: [b.find(RUN, 'workflow-step', /^\s+bun scripts\/edd\.ts plan/)] });
}

function verdict(b: Builder): void {
  const on = b.find(RUN, 'workflow-on', /^on:/);
  const onLine = on ? on.lines[0] : 0;
  const pr = b.find(RUN, 'workflow-on', /^\s{2}pull_request:/, { after: onLine });
  const push = b.find(RUN, 'workflow-on', /^\s{2}push:/, { after: onLine });
  b.node({ id: 'event:pull_request', kind: 'event', zone: 'verdict', label: 'Pull request', purpose: 'A PR opens or updates', status: 'configured', scenarios: ['pr'], pos: { col: 0, row: 4 } }, [pr]);
  b.node({ id: 'event:push', kind: 'event', zone: 'verdict', label: 'Push to a protected branch', purpose: 'A direct push lands on main', status: 'configured', scenarios: ['push'], pos: { col: 0, row: 5 } }, [push]);
  b.node({ id: 'ci:edd-run', kind: 'ci-job', zone: 'verdict', label: 'EDD Run', purpose: 'Runs the required checks and collects their evidence', status: 'configured', pos: { col: 1, row: 4.5 } }, [b.find(RUN, 'workflow-name', /^name:\s*EDD Run/)]);
  const bundle = b.find(RUN, 'workflow-step', /name:\s*edd-run-\$\{\{/);
  b.node({ id: 'artifact:edd-run-bundle', kind: 'artifact', zone: 'verdict', label: 'edd-run-<sha>', purpose: 'The evidence bundle of one run', status: 'configured', pos: { col: 2, row: 5.5 } }, [bundle]);
  b.node({ id: 'ci:edd-judge', kind: 'ci-job', zone: 'verdict', label: 'EDD Judge', purpose: 'Reads the bundle and posts the verdict as a check', status: 'configured', pos: { col: 3, row: 4.5 } }, [b.find(JUDGE, 'workflow-name', /^name:\s*EDD Judge/)]);
  const prName = b.find(JUDGE, 'workflow-step', /pull_request\) name='edd\/evidence' ;;/);
  const pushName = b.find(JUDGE, 'workflow-step', /push\) name='edd\/evidence \(push\)' ;;/);
  b.node({ id: 'check:edd-evidence', kind: 'check', zone: 'verdict', label: 'edd/evidence', purpose: 'The check a pull request gets', status: 'configured', scenarios: ['pr'], pos: { col: 4, row: 4 } }, [prName]);
  b.node({ id: 'check:edd-evidence-push', kind: 'check', zone: 'verdict', label: 'edd/evidence (push)', purpose: 'The check a push gets', status: 'configured', scenarios: ['push'], pos: { col: 4, row: 5 } }, [pushName]);
  const required = b.find(JUDGE, 'workflow-comment', /\(the required check\)/);
  b.node({ id: 'gate:merge', kind: 'decision', zone: 'verdict', label: 'Merge gate (if required)', purpose: 'A red required check blocks the merge', status: 'documented', scenarios: ['pr'], pos: { col: 5, row: 4 } }, [required]);
  const after = b.find(JUDGE, 'workflow-comment', /detection after the push, never a/);
  b.node({ id: 'report:post-push', kind: 'artifact', zone: 'verdict', label: 'Report after the push', purpose: 'A red result reaches people after the code landed', status: 'documented', scenarios: ['push'], pos: { col: 5, row: 5 } }, [after]);

  b.edge({ from: 'event:pull_request', verb: 'triggers', to: 'ci:edd-run', condition: 'pull_request event', status: 'configured', scenarios: ['pr'], evidence: [pr] });
  b.edge({ from: 'event:push', verb: 'triggers', to: 'ci:edd-run', condition: 'push to a listed branch', status: 'configured', scenarios: ['push'], evidence: [push] });
  b.edge({ from: 'ci:edd-run', verb: 'writes', to: 'artifact:edd-run-bundle', condition: 'upload step runs', status: 'configured', evidence: [bundle] });
  const wr = b.find(JUDGE, 'workflow-on', /^\s{2}workflow_run:/);
  b.edge({ from: 'ci:edd-run', verb: 'triggers', to: 'ci:edd-judge', condition: 'workflow_run of EDD Run', status: 'configured', evidence: [b.find(JUDGE, 'workflow-on', /workflows:\s*\[EDD Run\]/, { after: wr ? wr.lines[0] : 0 })] });
  b.edge({ from: 'ci:edd-judge', verb: 'reads', to: 'artifact:edd-run-bundle', condition: 'downloads the bundle of the run', status: 'configured', evidence: [b.find(JUDGE, 'workflow-step', /--name "edd-run-\$HEAD_SHA"/)] });
  b.edge({ from: 'ci:edd-judge', verb: 'writes', to: 'check:edd-evidence', condition: 'event is a pull request', status: 'configured', scenarios: ['pr'], evidence: [prName] });
  b.edge({ from: 'ci:edd-judge', verb: 'writes', to: 'check:edd-evidence-push', condition: 'event is a push', status: 'configured', scenarios: ['push'], evidence: [pushName] });
  b.edge({ from: 'check:edd-evidence', verb: 'gates', to: 'gate:merge', condition: 'only when the host ruleset requires edd/evidence', status: 'documented', scenarios: ['pr'], evidence: [required, b.find('scripts/git-policy.ts', 'source-constant', /EDD_CHECK = 'edd\/evidence'/)] });
  b.edge({ from: 'check:edd-evidence-push', verb: 'returns', to: 'report:post-push', condition: 'detection after the push, never a gate', status: 'documented', scenarios: ['push'], evidence: [after] });
  if (required) b.gap({ id: 'not-inspected:host-ruleset', kind: 'not-inspected', path: 'scripts/git-policy.ts', note: 'whether the host requires edd/evidence is a remote setting; no remote was read' });
}

function inferred(b: Builder): void {
  b.edge({ from: 'worker:fleet', verb: 'triggers', to: 'event:pull_request', condition: 'a worker that opens a PR starts EDD Run', status: 'inferred', scenarios: ['pr'], evidence: [b.find('.agents/skills/edd/SKILL.md', 'prose-doc', /Watch your own PR/)] });
}

function manifests(b: Builder, project: Record<string, unknown> | null): void {
  const declared = Array.isArray(project?.harnesses) ? (project.harnesses as string[]) : Object.keys(HARNESS_MANIFESTS);
  for (const h of declared.sort()) {
    for (const path of HARNESS_MANIFESTS[h] ?? []) {
      if (!b.src.has(path)) b.gap({ id: `manifest-missing:${path}`, kind: 'manifest-missing', path, note: `declared harness ${h} lacks this tracked file` });
    }
  }
}

export function extract(src: Source): Graph {
  const b = new Builder(src);
  const project = parseYaml(src, PROJECT);
  instructions(b);
  verdict(b);
  delegation(b, project);
  feedback(b);
  tools(b);
  policy(b, project);
  inferred(b);
  manifests(b, project);
  const nodes = [...b.nodes.values()].sort((x, y) => x.id.localeCompare(y.id));
  const ids = new Set(nodes.map(n => n.id));
  const edges = [...b.edges.values()].filter(e => ids.has(e.from) && ids.has(e.to)).sort((x, y) => x.id.localeCompare(y.id));
  const gaps = [...b.gaps.values()].sort((x, y) => x.id.localeCompare(y.id));
  return { schema: 'harness-graph/1', parser: PARSER_VERSION, repo: src.name, revision: src.revision, nodes, edges, gaps, rules: RULES };
}
