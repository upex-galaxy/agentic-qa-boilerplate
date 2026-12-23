import { basename, dirname, posix } from 'node:path';
import type { Evidence, Graph, GraphNode, Scenario, Zone } from './graph.ts';
import type { Frontmatter, Json } from './builder.ts';
import { Builder, clip, described, esc, firstLine, frontmatter, parseJson, parseToml, parseYaml, resolveScripts, scriptNode } from './builder.ts';
import { ALL, PARSER_VERSION, RULES } from './graph.ts';
import { redact, type Source } from './source.ts';

const PROJECT = '.agents/project.yaml';
const NOT_HARNESS = /(?:^|\/)(?:node_modules|vendor|third_party|fixtures?|__fixtures__|testdata|contract|templates?|examples?|tests?|__tests__|evals)\//;
const HARNESS_FILES: Record<string, RegExp[]> = {
  claude: [/^CLAUDE\.md$/, /^\.claude\//],
  codex: [/^\.codex\//],
  opencode: [/^opencode\.jsonc?$/, /^\.opencode\//],
  pi: [/^\.pi\//],
  antigravity: [/^GEMINI\.md$/, /^\.antigravity\//, /^\.agents\/hooks\.json$/],
  copilot: [/^\.github\/copilot-instructions\.md$/, /^\.github\/instructions\//],
};
const EVENT_LABEL: Record<string, string> = { pull_request: 'Pull request', pull_request_target: 'Pull request (base branch code)', push: 'Push to a branch', workflow_dispatch: 'Manual run', schedule: 'Schedule', repository_dispatch: 'External call', merge_group: 'Merge queue', release: 'Release', issues: 'Issue activity', issue_comment: 'Comment' };
const GIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge', 'post-checkout', 'pre-rebase', 'post-rewrite', 'pre-push'];
const HOOK_FILES: [RegExp, string][] = [
  [/^\.claude\/settings\.json$/, 'Claude'],
  [/^\.codex\/hooks\.json$/, 'Codex'],
  [/^\.agents\/hooks\.json$/, 'Antigravity'],
  [/^\.gemini\/settings\.json$/, 'Gemini'],
  [/^\.cursor\/hooks\.json$/, 'Cursor'],
  [/^\.github\/hooks\/[^/]+\.json$/, 'Copilot'],
  [/^(?:plugins\/[^/]+\/)?hooks\/hooks\.json$/, 'Plugin'],
];
const MCP_FILES: [RegExp, string, string][] = [
  [/^\.mcp\.json$/, 'mcpServers', 'Claude'],
  [/^\.codex\/config\.toml$/, 'mcp_servers', 'Codex'],
  [/^opencode\.jsonc?$/, 'mcp', 'OpenCode'],
  [/^\.pi\/mcp\.json$/, 'mcpServers', 'Pi'],
  [/^\.agents\/mcp_config\.json$/, 'mcpServers', 'Antigravity'],
  [/^\.gemini\/settings\.json$/, 'mcpServers', 'Gemini'],
  [/^\.cursor\/mcp\.json$/, 'mcpServers', 'Cursor'],
  [/^\.vscode\/mcp\.json$/, 'servers', 'VS Code'],
];
const SKILL_FILE = /(?:^|\/)skills?\/(?:[^/]+\/){1,2}SKILL\.md$/;
const AGENT_FILE = /^(?:\.(?:claude|agents|github|opencode|cursor|codex|gemini)\/|plugins\/[^/]+\/)?agents?\/[^/]+\.(?:md|toml)$/;
const COMMAND_FILE = /^(?:\.[\w-]+\/|plugins\/[^/]+\/)commands?\/(?:[^/]+\/)?[^/]+\.(?:md|toml)$/;
const RULE_FILE = /^(?:\.(?:agents|claude|github)\/(?:instructions|rules)\/.+\.md|\.cursor\/rules\/.+\.mdc?)$/;
const MAIN_FILE = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$|^\.github\/copilot-instructions\.md$/;

function scenariosOf(event: string): Scenario[] {
  return event === 'pull_request' || event === 'pull_request_target' || event === 'merge_group' ? ['pr'] : event === 'push' ? ['push'] : ALL;
}

function ships(event: string): boolean {
  return scenariosOf(event).length === 1;
}

function rank(path: string): number {
  const at = ['.agents/', '.claude/', 'skills/', 'plugins/', '.codex/', '.github/'].findIndex(p => path.startsWith(p));
  return at < 0 ? 99 : at;
}

function byName(paths: string[], name: (path: string) => string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of [...paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) out.set(name(p), [...(out.get(name(p)) ?? []), p]);
  return out;
}

function copiesNote(paths: string[]): string | undefined {
  if (paths.length < 2) return undefined;
  const roots = [...new Set(paths.slice(1).map(p => p.split('/')[0]))];
  return `${paths.length - 1} more tracked ${paths.length === 2 ? 'copy or variant' : 'copies or variants'} in ${roots.slice(0, 6).join(', ')}${roots.length > 6 ? ` and ${roots.length - 6} more folders` : ''}. This card reads ${paths[0]}.`;
}

function keyLine(b: Builder, path: string, key: string): Evidence | null {
  return b.quiet(path, 'frontmatter-key', new RegExp(`^${key}\\s*[:=]`)) ?? firstLine(b, path);
}

function instructions(b: Builder): void {
  const all = b.src.paths().filter(p => MAIN_FILE.test(p) && !NOT_HARNESS.test(p) && !SKILL_FILE.test(posix.join(dirname(p), 'SKILL.md')));
  const main = all.filter(p => b.src.has(p));
  for (const path of main) {
    const dir = dirname(path);
    const root = dir === '.' || dir === '.github';
    b.node({ id: `instruction:${path}`, kind: 'instruction', zone: 'instructions', group: root ? 'Read first' : 'Read inside a folder', label: path, purpose: root ? 'The first file a coding agent reads in this repo.' : `Extra rules for work under ${dir}/.`, status: 'configured' }, [firstLine(b, path)]);
  }
  for (const path of all.filter(p => !b.src.has(p))) {
    const link = b.src.linkTarget(path);
    const target = link === null ? null : b.nodes.get(`instruction:${posix.normalize(posix.join(dirname(path), link))}`);
    if (target) target.note = `${target.note ? `${target.note} ` : ''}${path} is a link to this file.`;
    else b.gap({ id: `external:${path}`, kind: 'external', path, note: 'This instruction file is a link to something outside the tracked instruction files.' });
  }
  if (main.length === 0) b.gap({ id: 'manifest-missing:instructions', kind: 'manifest-missing', path: 'AGENTS.md', note: 'No AGENTS.md, CLAUDE.md or GEMINI.md is tracked, so agents start with no repo rules.' });
  const rules = b.src.paths().filter(p => RULE_FILE.test(p) && b.src.has(p) && basename(p) !== 'README.md');
  for (const path of rules) {
    const lines = b.src.lines(path) ?? [];
    const fm = frontmatter(lines);
    const heading = lines.find((l, i) => i > fm.end && /^#\s+\S/.test(l))?.replace(/^#\s+/, '');
    const when = fm.get('load_when') || fm.get('description') || fm.get('globs') || fm.get('paths');
    b.node({ id: `instruction:${path}`, kind: 'instruction', zone: 'instructions', group: 'Loaded when the task needs it', label: fm.get('title') || heading || basename(path), purpose: when ? `Loads for: ${clip(when, 220)}` : `Rules in ${path}.`, note: path, status: 'configured' }, [fm.get('title') ? keyLine(b, path, 'title') : firstLine(b, path)]);
  }
  for (const path of main) {
    const lines = b.src.lines(path) ?? [];
    for (const target of [...main, ...rules]) {
      if (target === path) continue;
      const rel = posix.relative(dirname(path), target);
      const imported = lines.findIndex(l => new RegExp(`(?:^|\\s)@(?:\\./)?${esc(rel)}(?![\\w/])`).test(l));
      if (imported >= 0) {
        b.edge({ from: `instruction:${path}`, verb: 'reads', to: `instruction:${target}`, condition: `${path} imports ${target}`, status: 'configured', evidence: [{ path, lines: [imported + 1, imported + 1], rule: 'markdown-import', match: `@(?:\\./)?${esc(rel)}` }] });
        continue;
      }
      if (!rules.includes(target)) continue;
      const named = lines.findIndex(l => l.includes(basename(target)));
      if (named >= 0) b.edge({ from: `instruction:${path}`, verb: 'reads', to: `instruction:${target}`, condition: `${path} names this file; the agent opens it when the task matches`, status: 'documented', evidence: [{ path, lines: [named + 1, named + 1], rule: 'prose-doc', match: esc(basename(target)) }] });
    }
  }
}

function cards(b: Builder, files: Map<string, string[]>, spec: { kind: string; zone: Zone; fallback: string; group: (fm: Frontmatter) => string }): Map<string, string> {
  const owner = new Map<string, string>();
  for (const [name, paths] of files) {
    const path = paths[0];
    const fm = frontmatter(b.src.lines(path) ?? []);
    const doc = path.endsWith('.toml') ? parseToml(b.src.text(path)) : null;
    const description = typeof doc?.description === 'string' ? doc.description : fm.get('description');
    const id = `${spec.kind}:${name}`;
    for (const p of paths) owner.set(p, id);
    b.node({ id, kind: spec.kind, zone: spec.zone, group: spec.group(fm), label: spec.kind === 'command' ? `/${name}` : name, purpose: description ? clip(description, 600) : `${spec.fallback} ${name}`, note: copiesNote(paths), status: 'configured' }, [keyLine(b, path, path.endsWith('.toml') || !fm.get('name') ? 'description' : 'name')]);
  }
  return owner;
}

function skills(b: Builder): Map<string, string> {
  const tracked = b.src.paths().filter(p => b.src.has(p) && !NOT_HARNESS.test(p));
  const files = byName(tracked.filter(p => SKILL_FILE.test(p)), p => frontmatter(b.src.lines(p) ?? []).get('name') || basename(dirname(p)));
  const label = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)} skills`;
  const owner = cards(b, files, { kind: 'skill', zone: 'skills', fallback: 'Skill', group: fm => label(fm.get('metadata.kind') || fm.get('kind') || 'project') });
  const commands = byName(tracked.filter(p => COMMAND_FILE.test(p) && basename(p) !== 'README.md'), p => basename(p).replace(/\.\w+$/, ''));
  for (const [p, id] of cards(b, commands, { kind: 'command', zone: 'skills', fallback: 'Command', group: () => 'Commands' })) owner.set(p, id);
  const agents = byName(tracked.filter(p => AGENT_FILE.test(p) && !/(?:^|\/)(?:README|AGENTS)\.md$/.test(p)), p => basename(p).replace(/(?:\.agent)?\.\w+$/, ''));
  for (const [p, id] of cards(b, agents, { kind: 'agent', zone: 'delegation', fallback: 'Subagent', group: () => 'Subagents' })) {
    owner.set(p, id);
    const node = b.nodes.get(id);
    if (node && b.quiet(p, 'frontmatter-key', /^omitClaudeMd:\s*true/)) node.note = `${node.note ? `${node.note} ` : ''}Starts without CLAUDE.md.`;
  }
  for (const [name, [path]] of files) {
    const seen = new Set<string>();
    (b.src.lines(path) ?? []).forEach((l, i) => {
      for (const m of l.matchAll(/Call the Skill tool with "([\w:-]+)"|(?<!\b(?:not|never|don't|without)\s)\b(?:load|invoke)s?\s+(?:the\s+)?`\/?([\w-]+)`/gi)) {
        const target = m[1] ?? m[2];
        if (target === name || !files.has(target) || seen.has(target)) continue;
        seen.add(target);
        b.edge({ from: `skill:${name}`, verb: 'invokes', to: `skill:${target}`, condition: 'the skill text tells the agent to load it', status: 'documented', evidence: [{ path, lines: [i + 1, i + 1], rule: 'prose-doc', match: esc(target) }] });
      }
    });
  }
  return owner;
}

function delegation(b: Builder, project: Json | null): void {
  const orch = project?.orchestration as Json | undefined;
  if (!orch) return;
  const cap = orch.max_workers;
  const capLine = b.quiet(PROJECT, 'yaml-key', /^\s*max_workers:/) ?? b.find(PROJECT, 'yaml-key', /^orchestration:/);
  b.node({ id: 'config:orchestration', kind: 'config', zone: 'delegation', group: 'Parallel workers', label: cap !== undefined ? `Worker cap: ${String(cap)}` : 'Orchestration profile', purpose: 'The project profile sets how many workers may run at once.', status: 'configured' }, [capLine]);
  b.node({ id: 'worker:fleet', kind: 'worker', zone: 'delegation', group: 'Parallel workers', label: 'Fleet workers', purpose: 'Separate agent sessions a conductor may start. The files document the handoff; this scan did not look for live workers.', status: 'documented' }, [capLine]);
  b.edge({ from: 'config:orchestration', verb: 'configures', to: 'worker:fleet', condition: 'caps concurrent workers', status: 'configured', evidence: [capLine] });
  for (const n of [...b.nodes.values()].filter(x => x.kind === 'skill' && /orchestrat|conductor|fleet/i.test(x.id))) {
    const path = n.evidence[0].path;
    const lines = b.src.lines(path) ?? [];
    const end = frontmatter(lines).end;
    const idx = lines.findIndex((l, i) => i > end && /\b(?:orchestrat|fleet|worker)/i.test(l));
    if (idx >= 0) b.edge({ from: n.id, verb: 'delegates', to: 'worker:fleet', condition: 'the skill sends work to a fleet', status: 'documented', evidence: [{ path, lines: [idx + 1, idx + 1], rule: 'prose-doc', match: '[Oo]rchestrat|[Ff]leet|[Ww]orker' }] });
  }
}

function eventsOf(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (on && typeof on === 'object') return Object.keys(on as Json);
  return [];
}

function limits(on: unknown, event: string): string {
  const spec = on && typeof on === 'object' && !Array.isArray(on) ? ((on as Json)[event] as Json | null) : null;
  if (!spec || typeof spec !== 'object') return '';
  const parts = [['branches', 'on'], ['paths', 'when a file matches'], ['paths-ignore', 'unless only these change:']].flatMap(([key, word]) => {
    const v = spec[key];
    return Array.isArray(v) && v.length ? [`${word} ${v.slice(0, 3).map(String).join(', ')}${v.length > 3 ? ` and ${v.length - 3} more` : ''}`] : [];
  });
  return parts.length ? `, ${parts.join(', ')}` : '';
}

function artifactKey(value: string): { key: string; label: string } {
  const label = value.replace(/\$\{\{[^}]*\}\}/g, '<sha>').replace(/\$\{?[A-Z_]+\}?/g, '<sha>');
  return { key: label.split('<sha>')[0].replace(/-$/, ''), label };
}

interface Workflow { path: string; id: string; name: string; doc: Json | null; lines: string[]; events: string[] }

function flowsOf(files: Workflow[]): Map<string, Scenario[]> {
  const flows = new Map(files.map(w => [w.id, new Set(w.events.filter(ships).flatMap(scenariosOf))]));
  const parents = new Map(files.map(w => [w.id, files.filter((u) => {
    const run = (w.doc?.on as Json | undefined)?.workflow_run as Json | undefined;
    const upstream = Array.isArray(run?.workflows) && (run.workflows as unknown[]).includes(u.name);
    return upstream || (u !== w && u.lines.some(l => new RegExp(`uses:\\s*["']?\\./\\.github/workflows/${esc(basename(w.path))}`).test(l)));
  })]));
  for (let i = 0; i < files.length; i++) for (const w of files) for (const u of parents.get(w.id) ?? []) for (const s of flows.get(u.id) ?? []) flows.get(w.id)?.add(s);
  return new Map([...flows].map(([id, s]) => [id, [...s].sort()]));
}

function workflows(b: Builder, project: Json | null): void {
  const files: Workflow[] = b.src.paths().filter(p => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p) && b.src.has(p)).map((path) => {
    const text = b.src.text(path) ?? '';
    const doc = parseYaml(text);
    const base = basename(path).replace(/\.ya?ml$/, '');
    if (!doc) b.gap({ id: `pattern-not-found:${path}:parse`, kind: 'pattern-not-found', path, note: 'This workflow is not valid YAML for the parser, so its triggers are unknown.' });
    return { path, id: `ci:${base}`, name: typeof doc?.name === 'string' ? doc.name : base, doc, lines: text.split('\n'), events: eventsOf(doc?.on) };
  });
  if (files.length === 0) b.gap({ id: 'manifest-missing:.github/workflows', kind: 'manifest-missing', path: '.github/workflows', note: 'No GitHub Actions workflow is tracked. Another CI system may exist; this scan reads only GitHub Actions.' });
  const flows = flowsOf(files);
  for (const w of files) {
    const own = flows.get(w.id) ?? [];
    const d = described(b, w.path, `GitHub Actions workflow ${basename(w.path)}.`);
    const head = b.quiet(w.path, 'workflow-name', /^name:/) ?? b.quiet(w.path, 'workflow-name', /^["']?(?:on|jobs)["']?:/) ?? firstLine(b, w.path);
    b.node({ id: w.id, kind: 'ci-job', zone: own.length ? 'verdict' : 'automation', label: w.name, purpose: d.purpose, note: w.path, status: 'configured', scenarios: own.length ? own : ALL }, [head, d.evidence]);
  }
  const written: { w: Workflow; key: string; label: string; line: number }[] = [];
  const read: { w: Workflow; key: string; line: number }[] = [];
  for (const w of files) {
    const { path, id, lines } = w;
    const on = w.doc?.on;
    const onLine = Math.max(0, (b.quiet(path, 'workflow-on', /^["']?on["']?:/)?.lines[0] ?? 1) - 1);
    for (const e of w.events) {
      if (e === 'workflow_call') continue;
      if (e === 'workflow_run') {
        const upstream = ((on as Json).workflow_run as Json | undefined)?.workflows;
        const after = (b.quiet(path, 'workflow-on', /^\s*workflow_run:/, { after: onLine })?.lines[0] ?? onLine + 1) - 1;
        for (const u of Array.isArray(upstream) ? upstream.map(String) : []) {
          const from = files.find(f => f.name === u);
          if (from) b.edge({ from: from.id, verb: 'triggers', to: id, condition: `starts when ${u} runs`, status: 'configured', scenarios: flows.get(from.id)?.length ? flows.get(from.id) : ALL, evidence: [b.find(path, 'workflow-on', new RegExp(`workflows:.*${esc(u)}|^\\s*-\\s*["']?${esc(u)}`), { after })] });
          else b.gap({ id: `external:${path}:${u}`, kind: 'external', path, note: `It waits for a workflow named "${u}", and no tracked workflow has that name.` });
        }
        continue;
      }
      const evId = `event:${e}`;
      const ev = b.quiet(path, 'workflow-on', new RegExp(`^\\s*["']?${esc(e)}["']?:|^["']?on["']?:.*\\b${esc(e)}\\b|^\\s*-\\s*${esc(e)}\\s*$`), { after: onLine });
      if (!b.nodes.has(evId)) b.node({ id: evId, kind: 'event', zone: ships(e) ? 'verdict' : 'automation', label: EVENT_LABEL[e] ?? e.replace(/_/g, ' '), purpose: `GitHub sends the ${e} event.`, status: 'configured', scenarios: scenariosOf(e) }, [ev]);
      b.edge({ from: evId, verb: 'triggers', to: id, condition: `on ${e}${limits(on, e)}`, status: 'configured', scenarios: scenariosOf(e), evidence: [ev] });
    }
    lines.forEach((l, i) => {
      const call = /uses:\s*["']?\.\/\.github\/workflows\/([\w.-]+)/.exec(l);
      const callee = call && files.find(f => basename(f.path) === call[1]);
      if (callee && callee !== w) b.edge({ from: id, verb: 'invokes', to: callee.id, condition: 'calls it as a reusable workflow', status: 'configured', scenarios: flows.get(id)?.length ? flows.get(id) : ALL, evidence: [{ path, lines: [i + 1, i + 1], rule: 'workflow-uses', match: esc(call[1]) }] });
      if (/uses:.*upload-artifact/.test(l)) {
        for (let k = i + 1; k < Math.min(lines.length, i + 9); k++) {
          const m = /^\s+name:\s*(\S.*?)\s*$/.exec(lines[k]);
          if (!m) continue;
          const { key, label } = artifactKey(m[1].replace(/^["']|["']$/g, ''));
          if (key.length >= 3) written.push({ w, key, label, line: k + 1 });
          break;
        }
      }
      const cli = /gh run download.*--name\s+["']?([^"'\s]+)/.exec(l)?.[1];
      const step = /^\s+name:\s*(\S+)/.exec(l)?.[1];
      const value = cli ?? (step && /uses:.*download-artifact/.test(lines.slice(Math.max(0, i - 6), i).join('\n')) ? step : undefined);
      if (value) {
        const { key } = artifactKey(value.replace(/^["']|["']$/g, ''));
        if (key.length >= 3) read.push({ w, key, line: i + 1 });
      }
    });
  }
  for (const u of written) {
    const readers = read.filter(r => r.key === u.key && r.w !== u.w);
    if (readers.length === 0) continue;
    const id = `artifact:${u.key}`;
    const at: Evidence = { path: u.w.path, lines: [u.line, u.line], rule: 'workflow-uses', match: 'name:' };
    const home = b.nodes.get(u.w.id) as GraphNode;
    b.node({ id, kind: 'artifact', zone: home.zone, label: u.label, purpose: 'Files one workflow uploads and another downloads.', status: 'configured', scenarios: home.scenarios }, [at]);
    b.edge({ from: u.w.id, verb: 'writes', to: id, condition: 'the upload step runs', status: 'configured', scenarios: home.scenarios, evidence: [at] });
    for (const r of readers) b.edge({ from: r.w.id, verb: 'reads', to: id, condition: 'downloads the artifact of the run', status: 'configured', scenarios: home.scenarios, evidence: [{ path: r.w.path, lines: [r.line, r.line], rule: 'workflow-uses', match: esc(r.key) }] });
  }
  checks(b, files);
  contract(b, project, files);
  const gated = files.find(w => w.events.some(e => scenariosOf(e)[0] === 'pr' && ships(e)));
  if (gated) b.gap({ id: 'not-inspected:host-ruleset', kind: 'not-inspected', path: [...b.nodes.values()].find(n => n.id === 'gate:merge')?.evidence[0].path ?? gated.path, note: 'Branch rules live on GitHub, not in the repo. This scan cannot confirm which checks are required, so it cannot promise that a red one blocks the merge.' });
}

function checks(b: Builder, files: Workflow[]): void {
  for (const { path, id: writer, lines } of files) {
    const comment = (rx: RegExp): Evidence | null => {
      const i = lines.findIndex(l => /^\s*#/.test(l) && rx.test(l));
      return i < 0 ? null : { path, lines: [i + 1, i + 1], rule: 'workflow-comment', match: rx.source };
    };
    const required = comment(/\(the required check\)/);
    const after = comment(/detection after the push, never a/);
    lines.forEach((l, i) => {
      const m = /^\s*(\w+)\)\s*name='([^']+)'\s*;;/.exec(l);
      if (!m || !ships(m[1])) return;
      const sc = scenariosOf(m[1]);
      const ev: Evidence = { path, lines: [i + 1, i + 1], rule: 'workflow-step', match: `${m[1]}\\)\\s*name='${esc(m[2])}'` };
      const id = `check:${m[2]}`;
      const event = m[1].replace(/_/g, ' ');
      b.node({ id, kind: 'check', zone: 'verdict', label: m[2], purpose: `The check result this workflow posts for a ${event}.`, status: 'configured', scenarios: sc }, [ev]);
      b.edge({ from: writer, verb: 'writes', to: id, condition: `when the event is a ${event}`, status: 'configured', scenarios: sc, evidence: [ev] });
      if (sc[0] === 'pr' && required) {
        b.node({ id: 'gate:merge', kind: 'decision', zone: 'verdict', label: 'Merge', purpose: 'The merge waits while a required check is red or missing. The repo says this check is required; GitHub holds the setting.', status: 'documented', scenarios: ['pr'] }, [required]);
        b.edge({ from: id, verb: 'gates', to: 'gate:merge', condition: 'holds the merge while red, if GitHub requires this check', status: 'documented', scenarios: ['pr'], evidence: [required, b.quiet('scripts/git-policy.ts', 'source-constant', /EDD_CHECK = '[^']+'/)] });
      }
      if (sc[0] === 'push' && after) {
        b.node({ id: 'report:post-push', kind: 'decision', zone: 'verdict', label: 'Report', purpose: 'A red result reaches people after the code landed. The fix is a new commit.', status: 'documented', scenarios: ['push'] }, [after]);
        b.edge({ from: id, verb: 'returns', to: 'report:post-push', condition: 'reports after the push and never blocks it', status: 'documented', scenarios: ['push'], evidence: [after] });
      }
    });
  }
}

function contract(b: Builder, project: Json | null, files: Workflow[]): void {
  const ev = project?.evidence as { static?: Json[]; agentic?: Json[] } | undefined;
  if (!ev) return;
  const root = 'policy:evidence-contract';
  b.node({ id: root, kind: 'policy', zone: 'policy', label: 'Evidence contract', purpose: 'The list of checks a change needs and where each one runs.', status: 'configured' }, [b.find(PROJECT, 'yaml-key', /^evidence:/)]);
  const start = (b.quiet(PROJECT, 'yaml-key', /^evidence:/)?.lines[0] ?? 1) - 1;
  const add = (c: Json, group: string, purpose: string, where: string[]): void => {
    if (typeof c.id !== 'string') return;
    const entry = b.find(PROJECT, 'yaml-key', new RegExp(`^\\s*(?:-\\s*)?(?:\\{\\s*)?id:\\s*["']?${esc(c.id)}["']?\\s*(?:[,}]|$)`), { after: start });
    const id = `policy:check-${c.id}`;
    b.node({ id, kind: 'policy', zone: 'policy', group, label: c.id, purpose, where, status: 'configured' }, [entry]);
    b.edge({ from: root, verb: 'requires', to: id, condition: group === 'Every change' ? `runs at: ${where.join(', ') || 'unspecified'}` : 'only when a changed file matches its paths', status: 'configured', evidence: [entry] });
  };
  for (const c of ev.static ?? []) add(c, 'Every change', typeof c.cmd === 'string' ? `Runs ${c.cmd}` : 'Static check.', Array.isArray(c.where) ? c.where.map(String) : []);
  for (const c of ev.agentic ?? []) {
    const paths = Array.isArray(c.paths) ? c.paths.map(String) : [];
    add(c, 'Only when matching files change', `Asks for ${c.kind === 'test-run' ? 'a test run' : String(c.kind ?? 'evidence').replace(/-/g, ' ')}${c.tool ? ` made with ${String(c.tool)}` : ''}${paths.length ? `, when a change touches ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` or ${paths.length - 3} more patterns` : ''}` : ''}.`, []);
  }
  const edd = b.node({ id: 'script:edd', kind: 'script', zone: 'policy', label: 'bun run edd', purpose: 'Works out which evidence a change needs, and checks it.', status: 'configured' }, [b.quiet('package.json', 'package-script', /^\s*"edd":\s*"bun scripts\/edd\.ts"/)]);
  for (const w of files) {
    if (!w.lines.some(l => /scripts\/edd\.ts\s+plan/.test(l))) continue;
    const scenarios = b.nodes.get(w.id)?.scenarios;
    b.edge({ from: root, verb: 'configures', to: w.id, condition: 'the plan step reads the contract of the base branch', status: 'documented', scenarios, evidence: [b.quiet(w.path, 'workflow-comment', /contract/i)] });
    if (edd) b.edge({ from: w.id, verb: 'invokes', to: 'script:edd', condition: 'the plan step', status: 'configured', scenarios, evidence: [b.quiet(w.path, 'workflow-step', /^\s+[^#]*bun scripts\/edd\.ts plan/)] });
  }
}

function hookEntries(doc: Json): { event: string; matcher: string; commands: string[] }[] {
  const out: { event: string; matcher: string; commands: string[] }[] = [];
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const [k, v] of Object.entries(o as Json)) {
      if (k !== 'hooks' && Array.isArray(v) && v.length > 0 && v.every(x => x && typeof x === 'object' && ('command' in (x as Json) || 'hooks' in (x as Json)))) {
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

function commandHooks(b: Builder, path: string, harness: string): void {
  const doc = parseJson(b.src.text(path));
  if (!doc) {
    b.gap({ id: `pattern-not-found:${path}:parse`, kind: 'pattern-not-found', path, note: 'This file is not valid JSON, so its hooks are unknown.' });
    return;
  }
  const merged = new Map<string, { event: string; matchers: string[]; scripts: string[]; inline: string; at: Evidence[] }>();
  for (const h of hookEntries(doc)) {
    const evLine = b.find(path, 'hook-registration', new RegExp(`"${esc(h.event)}"\\s*:`));
    if (!evLine) continue;
    const json = JSON.stringify(h.matcher).slice(1, -1);
    const at = (h.matcher ? b.quiet(path, 'hook-registration', new RegExp(`"matcher"\\s*:\\s*"${esc(json)}"`), { after: evLine.lines[0] - 1 }) : null) ?? evLine;
    const scripts = [...new Set(h.commands.flatMap(c => resolveScripts(b, c, path)))];
    const inline = scripts.length ? '' : clip(redact(h.commands.join(' ; ')), 140);
    const key = `${h.event}|${scripts.join()}|${inline}`;
    const m = merged.get(key) ?? { event: h.event, matchers: [], scripts, inline, at: [] };
    if (h.matcher && !m.matchers.includes(h.matcher)) m.matchers.push(h.matcher);
    m.at.push(at);
    merged.set(key, m);
  }
  for (const m of merged.values()) {
    const base = `hook:${path}#${m.event}:${m.matchers.join(',') || '*'}`;
    const id = b.nodes.has(base) ? `${base}:${m.scripts.join() || m.inline}` : base;
    const only = m.matchers.length ? ` Only for: ${m.matchers.join(', ')}.` : '';
    b.node({ id, kind: 'hook', zone: 'feedback', harness, event: m.event, matchers: m.matchers, label: `${harness} ${m.event}`, purpose: `${harness} runs this on ${m.event}.${only}`, note: m.inline ? `Runs an inline command: ${m.inline}` : undefined, status: 'configured' }, m.at);
    for (const s of m.scripts) {
      const sid = scriptNode(b, s);
      const lines = m.at.map(at => b.quiet(path, 'hook-command', new RegExp(esc(basename(s))), { after: at.lines[0] - 1 }));
      if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: `on ${m.event}`, status: 'configured', evidence: lines });
    }
  }
}

function gitHook(b: Builder, path: string, name: string, text: string, at: Evidence | null, purpose: string): void {
  const id = `hook:${path}${path.endsWith(name) ? '' : `#${name}`}`;
  b.node({ id, kind: 'hook', zone: 'feedback', harness: 'Git', event: name, label: `git ${name}`, purpose, status: 'configured' }, [at]);
  for (const s of resolveScripts(b, text, path)) {
    const sid = scriptNode(b, s);
    if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: `on git ${name}`, status: 'configured', evidence: [b.quiet(path, 'hook-command', new RegExp(esc(basename(s))), { after: (at?.lines[0] ?? 1) - 1 })] });
  }
}

function hooks(b: Builder): void {
  const paths = b.src.paths().filter(p => b.src.has(p));
  for (const [rx, harness] of HOOK_FILES) for (const path of paths.filter(p => rx.test(p))) commandHooks(b, path, harness);
  for (const path of paths.filter(p => /^\.(?:husky|githooks)\/[a-z-]+$/.test(p) && GIT_HOOKS.includes(basename(p)))) {
    const text = b.src.text(path) ?? '';
    const d = described(b, path, `Git runs this on ${basename(path)}.`);
    gitHook(b, path, basename(path), text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n'), d.evidence ?? firstLine(b, path), d.purpose);
  }
  for (const path of paths.filter(p => /^\.?lefthook\.ya?ml$/.test(p))) {
    const doc = parseYaml(b.src.text(path)) ?? {};
    for (const name of GIT_HOOKS.filter(n => n in doc)) gitHook(b, path, name, JSON.stringify(doc[name]), b.quiet(path, 'yaml-key', new RegExp(`^${name}:`)), `Lefthook runs this on git ${name}.`);
  }
  if (b.src.has('.pre-commit-config.yaml')) gitHook(b, '.pre-commit-config.yaml', 'pre-commit', '', b.quiet('.pre-commit-config.yaml', 'yaml-key', /^repos:/), 'The pre-commit tool runs the hooks this file lists.');
  for (const path of paths.filter(p => /^\.(?:pi\/extensions|opencode\/plugins?)\/(?:[^/]+\/)?[^/]+\.(?:js|mjs|ts)$/.test(p))) {
    const id = `extension:${path}`;
    const d = described(b, path, `Extension ${path}.`);
    b.node({ id, kind: 'extension', zone: 'feedback', harness: path.startsWith('.pi/') ? 'Pi' : 'OpenCode', event: 'extension', label: basename(path), purpose: d.purpose, status: 'configured' }, [d.evidence ?? firstLine(b, path)]);
    const imports = (b.src.lines(path) ?? []).filter(l => /\bimport\b|\brequire\(/.test(l) && !/^\s*(?:\/\/|\*)/.test(l)).join('\n');
    for (const s of resolveScripts(b, imports, path)) {
      const sid = scriptNode(b, s);
      if (sid) b.edge({ from: id, verb: 'invokes', to: sid, condition: 'the extension imports the script', status: 'configured', evidence: [b.find(path, 'hook-command', new RegExp(esc(basename(s))))] });
    }
  }
  const deny = ((parseJson(b.src.text('.claude/settings.json'))?.permissions as Json | undefined)?.deny as unknown[] | undefined) ?? [];
  if (deny.length) b.node({ id: 'config:claude-deny', kind: 'config', zone: 'feedback', harness: 'Claude', event: 'PreToolUse', label: `Deny list: ${deny.length} rules`, purpose: 'Tool calls Claude Code refuses in this repo, before any hook runs.', status: 'configured' }, [b.quiet('.claude/settings.json', 'json-key', /^\s*"deny"\s*:/)]);
}

function toolCall(fm: Frontmatter, server: string): number {
  let key = '';
  return fm.head.findIndex((l) => {
    key = /^([\w-]+)\s*:/.exec(l)?.[1] ?? key;
    return /^(?:allowed-tools|tools)$/.test(key) && l.includes(`mcp__${server}__`);
  });
}

function tools(b: Builder, owner: Map<string, string>): void {
  const servers = new Map<string, { harness: string[]; at: Evidence[] }>();
  let manifests = 0;
  for (const [rx, key, harness] of MCP_FILES) {
    for (const path of b.src.paths().filter(p => rx.test(p) && b.src.has(p))) {
      const doc = path.endsWith('.toml') ? parseToml(b.src.text(path)) : parseJson(b.src.text(path));
      if (!doc) {
        b.gap({ id: `pattern-not-found:${path}:parse`, kind: 'pattern-not-found', path, note: 'This file could not be parsed, so its MCP servers are unknown.' });
        continue;
      }
      if (!doc[key]) continue;
      manifests++;
      const block = b.quiet(path, 'json-key', new RegExp(path.endsWith('.toml') ? `^\\[${key}` : `"${key}"\\s*:`))?.lines[0] ?? 1;
      for (const id of Object.keys(doc[key] as Json)) {
        const at = b.quiet(path, 'json-key', path.endsWith('.toml') ? new RegExp(`^\\[${key}\\.["']?${esc(id)}["']?\\]`) : new RegExp(`"${esc(id)}"\\s*:\\s*\\{`), { after: block - 1 });
        if (!at) continue;
        const s = servers.get(id) ?? { harness: [], at: [] };
        s.harness.push(harness);
        s.at.push(at);
        servers.set(id, s);
      }
    }
  }
  if (manifests === 0) b.gap({ id: 'manifest-missing:.mcp.json', kind: 'manifest-missing', path: '.mcp.json', note: 'No tracked file declares an MCP server. Servers set up at user level are not visible here.' });
  for (const [id, s] of [...servers].sort(([x], [y]) => x.localeCompare(y))) {
    const calls = [...owner].flatMap(([path, by]) => {
      const idx = toolCall(frontmatter(b.src.lines(path) ?? []), id);
      return idx < 0 ? [] : [{ by, ev: { path, lines: [idx + 2, idx + 2], rule: 'frontmatter-key', match: `mcp__${esc(id)}__` } as Evidence }];
    });
    b.node({ id: `mcp:${id}`, kind: 'mcp-server', zone: 'tools', label: id, group: calls.length ? 'Named by a skill or agent' : 'Declared only', purpose: `Set up for ${s.harness.join(', ')}.`, status: 'configured', connection: calls.length ? 'called' : 'disconnected', note: calls.length ? undefined : 'No tracked skill or agent lists its tools. An agent can still call it during a session.' }, s.at);
    for (const c of calls) b.edge({ from: c.by, verb: 'invokes', to: `mcp:${id}`, condition: 'its tool list names this server', status: 'configured', evidence: [c.ev] });
  }
}

function inferred(b: Builder): void {
  const edd = b.nodes.get('skill:edd')?.evidence[0].path;
  if (edd) b.edge({ from: 'worker:fleet', verb: 'triggers', to: 'event:pull_request', condition: 'a worker that opens a pull request starts the CI run', status: 'inferred', scenarios: ['pr'], evidence: [b.quiet(edd, 'prose-doc', /Watch your own PR/)] });
}

function harnessGaps(b: Builder, project: Json | null): void {
  const declared = Array.isArray(project?.harnesses) ? project.harnesses.map(String) : [];
  const paths = b.src.paths();
  for (const h of declared.sort()) {
    const rx = HARNESS_FILES[h];
    if (rx && !paths.some(p => rx.some(r => r.test(p)))) b.gap({ id: `manifest-missing:harness-${h}`, kind: 'manifest-missing', path: PROJECT, note: `The project profile lists ${h}, and no tracked file is specific to it. It may still read AGENTS.md.` });
  }
}

export function extract(src: Source): Graph {
  const b = new Builder(src);
  const project = parseYaml(src.text(PROJECT));
  if (src.has(PROJECT) && !project) b.gap({ id: `pattern-not-found:${PROJECT}:parse`, kind: 'pattern-not-found', path: PROJECT, note: 'The project profile could not be parsed, so its checks and worker cap are unknown.' });
  if (!src.has(PROJECT) && src.has('scripts/edd.ts')) b.gap({ id: `manifest-missing:${PROJECT}`, kind: 'manifest-missing', path: PROJECT, note: 'No project profile is tracked, so there is no evidence contract or worker cap to show.' });
  instructions(b);
  const owner = skills(b);
  workflows(b, project);
  delegation(b, project);
  hooks(b);
  tools(b, owner);
  inferred(b);
  harnessGaps(b, project);
  const nodes = [...b.nodes.values()].sort((x, y) => x.id.localeCompare(y.id));
  const edges = [...b.edges.values()].sort((x, y) => x.id.localeCompare(y.id));
  const gaps = [...b.gaps.values()].sort((x, y) => x.id.localeCompare(y.id));
  return { schema: 'harness-graph/1', parser: PARSER_VERSION, repo: src.name, revision: src.revision, nodes, edges, gaps, rules: RULES };
}
