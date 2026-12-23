import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scan, verify } from './cli.ts';
import { extract } from './extract.ts';
import { validate } from './graph.ts';
import { redact, Source } from './source.ts';
import { visibleEdges, visibleNodes } from './view.ts';

const made: string[] = [];

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const BASE: Record<string, string> = {
  'CLAUDE.md': '@AGENTS.md\n',
  'AGENTS.md': '# AGENTS.md: fixture\n',
  'package.json': '{\n  "scripts": {\n    "edd": "bun scripts/edd.ts"\n  }\n}\n',
  'scripts/edd.ts': 'export {};\n',
  'scripts/git-policy.ts': "export const EDD_CHECK = 'edd/evidence';\n",
  '.agents/project.yaml': 'harnesses: [claude]\norchestration:\n  api_token: abcdefghijklmnop12345\n  max_workers: 3\nevidence:\n  static:\n    - { id: format, cmd: bun run format:check, where: [pre-push, ci] }\n',
  '.mcp.json': '{\n  "mcpServers": {\n    "context7": {\n      "command": "bun"\n    },\n    "dbhub": {\n      "command": "bun"\n    }\n  }\n}\n',
  '.agents/skills/ctx/SKILL.md': '---\nname: ctx\nallowed-tools: mcp__context7__query-docs\n---\n\n# ctx\n',
  '.github/workflows/edd-run.yml': [
    '# agentic checks the BASE contract requires (`bun scripts/edd.ts plan --json`)',
    'name: EDD Run',
    'on:',
    '  pull_request:',
    '    types: [opened]',
    '  push:',
    '    branches: [main]',
    'jobs:',
    '  run:',
    '    steps:',
    '      - name: Plan',
    '        run: |',
    '          bun scripts/edd.ts plan --json',
    '      - uses: actions/upload-artifact@x',
    '        with:',
    '          name: edd-run-${{ github.sha }}',
    '',
  ].join('\n'),
  '.github/workflows/edd-judge.yml': [
    '# `edd/evidence` for a',
    '# pull request (the required check), `edd/evidence (push)` for a push to a',
    '# protected branch (detection after the push, never a gate).',
    'name: EDD Judge',
    'on:',
    '  workflow_run:',
    '    workflows: [EDD Run]',
    'jobs:',
    '  j:',
    '    steps:',
    '      - run: gh run download "$RUN_ID" --name "edd-run-$HEAD_SHA"',
    '      - run: |',
    '          case "$EVENT" in',
    "            pull_request) name='edd/evidence' ;;",
    "            push) name='edd/evidence (push)' ;;",
    '          esac',
    '',
  ].join('\n'),
  '.agents/skills/edd/SKILL.md': '---\nname: edd\n---\n\n- Watch your own PR from the moment it opens until it merges.\n',
  '.agents/skills/orca-orchestration/SKILL.md': '---\nname: orca-orchestration\n---\n\n1. load `/agent-orchestration` for every step.\n2. Rules stay in `agentic-qa-core/references/fleet-launch-seam.md`.\n',
  '.agents/skills/agentic-qa-core/references/fleet-launch-seam.md': '# Fleet launch seam: fixture\n',
  '.agents/hooks/doc-contracts.mjs': '// Edit-time reminder of the contracts\n// the hook adds one `DOCS:` line to the context\n',
  '.claude/settings.json': '{\n  "hooks": {\n    "PostToolUse": [\n      {\n        "matcher": "Edit|Write",\n        "hooks": [\n          {\n            "command": "node \\"$CLAUDE_PROJECT_DIR/.agents/hooks/doc-contracts.mjs\\""\n          }\n        ]\n      }\n    ]\n  }\n}\n',
  '.claude/agents/Explore.md': '---\nname: Explore\ndescription: Read-only search.\ntools: Read, Glob, Grep\nomitClaudeMd: true\n---\n\nRead-only.\n',
  '.env': 'SECRET_TOKEN=supersecretvalue123456\n',
  '.claude/settings.local.json': '{"token":"ghp_abcdefghijklmnopqrstuvwxyz0123"}\n',
};

function fixture(files: Record<string, string>, drop: string[] = []): string {
  const dir = tmp('hd-repo-');
  const run = (...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  run('init', '-q', '-b', 'main');
  for (const [p, c] of Object.entries(files)) {
    if (drop.includes(p)) continue;
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  run('add', '-A', '-f');
  run('commit', '-q', '-m', 'fixture');
  return dir;
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}

describe('evidence', () => {
  const repo = fixture(BASE);
  const src = Source.open(repo);
  const g = extract(src);

  test('every arrow and node resolves to pinned file and lines', () => {
    expect(g.edges.length).toBeGreaterThan(10);
    expect(validate(g, src)).toEqual([]);
    for (const e of g.edges) expect(e.evidence.length).toBeGreaterThan(0);
  });

  test('verify re-checks a written graph against the pinned revision', () => {
    const home = tmp('hd-home-');
    const r = scan({ repo, home });
    expect(verify(join(r.dir, 'graph.json'), repo)).toEqual([]);
  });

  test('a stale line range fails validation', () => {
    const bad = structuredClone(g);
    bad.edges[0].evidence[0].lines = [999, 999];
    expect(validate(bad, src).length).toBeGreaterThan(0);
  });

  test('observed is refused because no run evidence is read', () => {
    const bad = structuredClone(g);
    bad.edges[0].status = 'observed';
    expect(validate(bad, src).some(m => m.includes('observed'))).toBe(true);
  });

  test('inferred links exist but stay hidden by default', () => {
    expect(g.edges.some(e => e.status === 'inferred')).toBe(true);
    expect(visibleEdges(g, 'pr', false).some(e => e.status === 'inferred')).toBe(false);
    expect(visibleEdges(g, 'pr', true).some(e => e.status === 'inferred')).toBe(true);
  });
});

describe('pull request versus push', () => {
  const src = Source.open(fixture(BASE));
  const g = extract(src);

  test('switching to push removes the merge gate and keeps the shared layout', () => {
    expect(visibleNodes(g, 'pr').some(n => n.id === 'gate:merge')).toBe(true);
    expect(visibleNodes(g, 'push').some(n => n.id === 'gate:merge')).toBe(false);
    expect(visibleEdges(g, 'push', true).some(e => e.to === 'gate:merge')).toBe(false);
    expect(visibleNodes(g, 'push').some(n => n.id === 'report:post-push')).toBe(true);
    const shared = visibleNodes(g, 'pr').filter(n => visibleNodes(g, 'push').some(p => p.id === n.id));
    expect(shared.length).toBeGreaterThan(10);
    const slots = new Set(g.nodes.map(n => `${n.pos.col},${n.pos.row}`));
    expect(slots.size).toBe(g.nodes.length);
  });

  test('the page data keeps every item in one layout and tags scenario-only items', () => {
    const home = tmp('hd-home-');
    const page = readFileSync(join(scan({ repo: src.root, home }).dir, 'view.html'), 'utf8');
    const data = JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '{}') as { nodes: { id: string; sc: string[]; pos: { col: number; row: number } }[]; edges: { sc: string[] }[] };
    const gate = data.nodes.find(n => n.id === 'gate:merge');
    expect(gate?.sc).toEqual(['pr']);
    expect(data.nodes.length).toBe(g.nodes.length);
    expect(data.edges.length).toBe(g.edges.length);
    expect(page).toContain('prefers-reduced-motion');
    expect(page).toContain('Linear text equivalent');
    expect(page).toContain('aria-label="Filter by zone"');
    expect(page).toContain('id="q"');
    expect(page).toContain('wheel');
    expect(page).toContain('pointerdown');
  });
});

describe('gaps and tools', () => {
  test('missing manifests become explicit gaps, never a crash', () => {
    const repo = fixture(BASE, ['.mcp.json', '.github/workflows/edd-judge.yml', 'CLAUDE.md']);
    const g = extract(Source.open(repo));
    const ids = g.gaps.map(x => x.id);
    expect(ids).toContain('manifest-missing:.mcp.json');
    expect(g.nodes.some(n => n.id === 'ci:edd-judge')).toBe(false);
    const bare = extract(Source.open(fixture(BASE, ['.github/workflows/edd-run.yml', '.github/workflows/edd-judge.yml'])));
    expect(bare.gaps.map(x => x.id)).toContain('manifest-missing:.github/workflows');
    expect(g.edges.every(e => g.nodes.some(n => n.id === e.from) && g.nodes.some(n => n.id === e.to))).toBe(true);
  });

  test('a repo without EDD still scans', () => {
    const repo = fixture({ 'AGENTS.md': '# AGENTS.md\n' });
    const src = Source.open(repo);
    const g = extract(src);
    expect(validate(g, src)).toEqual([]);
    expect(g.gaps.length).toBeGreaterThanOrEqual(3);
  });

  test('an MCP server nobody calls stays disconnected and has no arrow', () => {
    const g = extract(Source.open(fixture(BASE)));
    const dbhub = g.nodes.find(n => n.id === 'mcp:dbhub');
    expect(dbhub?.connection).toBe('disconnected');
    expect(g.edges.some(e => e.from === 'mcp:dbhub' || e.to === 'mcp:dbhub')).toBe(false);
    const ctx = g.nodes.find(n => n.id === 'mcp:context7');
    expect(ctx?.connection).toBe('called');
    expect(g.edges.some(e => e.to === 'mcp:context7' && e.verb === 'invokes')).toBe(true);
  });
});

describe('determinism and safety', () => {
  const repo = fixture(BASE);

  test('repeated scans of one commit are byte-identical in every output', () => {
    const a = scan({ repo, home: tmp('hd-a-') });
    const b = scan({ repo, home: tmp('hd-b-') });
    expect(a.files).toEqual(b.files);
    for (const f of a.files) expect(readFileSync(join(a.dir, f), 'utf8')).toBe(readFileSync(join(b.dir, f), 'utf8'));
  });

  test('output lands under home by repo and revision, and the checkout stays clean', () => {
    const home = tmp('hd-home-');
    const r = scan({ repo, home });
    expect(r.dir.startsWith(home)).toBe(true);
    expect(r.dir.endsWith(Source.open(repo).revision)).toBe(true);
    const status = spawnSync('git', ['-C', repo, 'status', '--porcelain', '--ignored'], { encoding: 'utf8' }).stdout;
    expect(status).toBe('');
  });

  test('refuses an output home inside the scanned checkout', () => {
    expect(() => scan({ repo, home: join(repo, 'out') })).toThrow(/inside the scanned checkout/);
    expect(() => scan({ repo, home: repo })).toThrow(/inside the scanned checkout/);
  });

  test('secret files and values never reach any output', () => {
    const r = scan({ repo, home: tmp('hd-home-') });
    const all = r.files.map(f => readFileSync(join(r.dir, f), 'utf8')).join('\n');
    expect(all).not.toContain('supersecretvalue123456');
    expect(all).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123');
    const src = Source.open(repo);
    expect(src.text('.env')).toBeNull();
    expect(src.text('.claude/settings.local.json')).toBeNull();
  });

  test('token-shaped text in a snippet is redacted', () => {
    expect(redact('token: ghp_abcdefghijklmnopqrstuvwxyz0123')).not.toContain('ghp_');
    expect(redact('api_key = "abcdef123456"')).toContain('<redacted>');
    expect(redact('name: edd-run')).toBe('name: edd-run');
  });

  test('a tracked symlink is never followed', () => {
    const dir = tmp('hd-link-');
    const run = (...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    run('init', '-q', '-b', 'main');
    symlinkSync('/etc/hosts', join(dir, 'AGENTS.md'));
    run('add', '-A');
    run('commit', '-q', '-m', 'link');
    const src = Source.open(dir);
    expect(src.has('AGENTS.md')).toBe(false);
    expect(src.text('AGENTS.md')).toBeNull();
  });

  test('the page makes no network requests and loads nothing external', () => {
    const r = scan({ repo, home: tmp('hd-home-') });
    const page = readFileSync(join(r.dir, 'view.html'), 'utf8');
    expect(page).not.toMatch(/\s(?:src|href)="(?:https?:)?\/\//);
    expect(page).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|@import/);
    expect(page).toContain("default-src 'none'");
  });

  test('the scripts contain no network, eval or repo-code execution', () => {
    const dir = import.meta.dir;
    const own = listFiles(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    for (const f of own) {
      const code = readFileSync(join(dir, f), 'utf8');
      expect(code).not.toMatch(/\bfetch\(|node:(?:net|http|https|dgram|tls)|\beval\(|new Function\(|\bimport\(|Bun\.(?:spawn|\$)|execSync|(?<![.\w])exec\(/);
    }
    const spawns = own.flatMap(f => readFileSync(join(dir, f), 'utf8').match(/spawnSync\([^,]+/g) ?? []);
    expect(spawns.every(s => s.includes("'git'"))).toBe(true);
  });
});

describe('generalization', () => {
  const other = fixture({
    ...BASE,
    '.pi/extensions/my-tool.js': '// Pi adapter for this repo\nexport {};\n',
    '.agents/hooks/guard.mjs': '// Blocks a risky edit\nexport {};\n',
    '.agents/hooks.json': '{\n  "grp": {\n    "PreToolUse": [\n      {\n        "matcher": "Bash",\n        "hooks": [\n          {\n            "command": "node \\"$root/.agents/hooks/guard.mjs\\""\n          }\n        ]\n      }\n    ]\n  }\n}\n',
    '.agents/project.yaml': 'harnesses: [claude, pi, codex]\n',
  });
  const g = extract(Source.open(other));

  test('extensions, hooks and scripts are discovered from the tree, never from fixed names', () => {
    expect(g.nodes.some(n => n.id === 'extension:.pi/extensions/my-tool.js')).toBe(true);
    const hook = g.nodes.find(n => n.kind === 'hook' && n.id.includes('.agents/hooks.json'));
    expect(hook?.label).toContain('PreToolUse');
    expect(g.edges.some(e => e.from === hook?.id && e.to === 'script:.agents/hooks/guard.mjs')).toBe(true);
    expect(g.nodes.find(n => n.id === 'script:.agents/hooks/guard.mjs')?.purpose).toBe('Blocks a risky edit');
  });

  test('skills are discovered and a QA-only path never becomes a gap', () => {
    expect(g.nodes.filter(n => n.kind === 'skill').length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(g.gaps);
    expect(text).not.toContain('agentic-qa');
    expect(text).not.toContain('fleet-launch-seam');
    expect(g.gaps.map(x => x.id)).toContain('manifest-missing:harness-codex');
    expect(g.gaps.map(x => x.id)).not.toContain('manifest-missing:harness-pi');
  });

  test('every node gets its own grid slot and the layout never changes with the flow', () => {
    const slots = new Set(g.nodes.map(n => `${n.pos.col},${n.pos.row}`));
    expect(slots.size).toBe(g.nodes.length);
    const again = extract(Source.open(other));
    expect(again.nodes.map(n => n.pos)).toEqual(g.nodes.map(n => n.pos));
  });

  test('excerpts embedded in the page are redacted', () => {
    const r = scan({ repo: other, home: tmp('hd-home-') });
    const page = readFileSync(join(r.dir, 'view.html'), 'utf8');
    expect(page).not.toContain('abcdefghijklmnop12345');
  });
});

describe('this repository', () => {
  test('HEAD scans, validates and covers every zone it can ground', () => {
    const src = Source.open(import.meta.dir);
    const g = extract(src);
    expect(validate(g, src)).toEqual([]);
    expect(g.nodes.length).toBeGreaterThan(0);
  });
});
