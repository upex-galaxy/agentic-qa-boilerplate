import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scan, verify } from './cli.ts';
import { extract } from './extract.ts';
import { validate } from './graph.ts';
import { CARD, draw } from './layout.ts';
import { mermaid } from './mermaid.ts';
import { redact, Source } from './source.ts';
import { moments, story } from './story.ts';
import { drawn, visibleEdges, visibleNodes } from './view.ts';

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
  });

  test('the page data keeps every item and tags the ones that belong to one flow', () => {
    const home = tmp('hd-home-');
    const page = readFileSync(join(scan({ repo: src.root, home }).dir, 'view.html'), 'utf8');
    const data = JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '{}') as { nodes: { id: string; sc: string[] }[]; edges: { sc: string[] }[] };
    const gate = data.nodes.find(n => n.id === 'gate:merge');
    expect(gate?.sc).toEqual(['pr']);
    expect(data.nodes.length).toBe(g.nodes.length);
    expect(data.edges.length).toBe(g.edges.length);
    expect(page).toContain('prefers-reduced-motion');
    expect(page).toContain('Linear text equivalent');
    expect(page).toContain('aria-label="Parts of the harness"');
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
    expect(g.gaps.map(x => x.id)).toEqual(['manifest-missing:.github/workflows', 'manifest-missing:.mcp.json']);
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

  test('skills, commands and subagents are found in any harness folder, and mirrors count once', () => {
    const mirrored = extract(Source.open(fixture({
      'AGENTS.md': '# Rules\n',
      'skills/deploy/SKILL.md': '---\nname: deploy\ndescription: >\n  Ships the app\n  to production.\n---\n\nInvoke `/review` first. Never load `/danger`.\n',
      '.claude/skills/review/SKILL.md': '---\nname: review\ndescription: Reviews a change.\n---\n',
      '.windsurf/skills/review/SKILL.md': '---\nname: review\ndescription: Reviews a change.\n---\n',
      '.claude/skills/danger/SKILL.md': '---\nname: danger\n---\n',
      '.claude/commands/ship.md': '---\ndescription: Ship it.\n---\n',
      '.github/agents/helper.agent.md': '---\ndescription: Helps.\n---\n',
      'tests/fixtures/skills/fake/SKILL.md': '---\nname: fake\n---\n',
    })));
    expect(mirrored.nodes.filter(n => n.kind === 'skill').map(n => n.id)).toEqual(['skill:danger', 'skill:deploy', 'skill:review']);
    expect(mirrored.nodes.find(n => n.id === 'skill:deploy')?.purpose).toBe('Ships the app to production.');
    expect(mirrored.nodes.find(n => n.id === 'skill:review')?.note).toContain('.windsurf');
    expect(mirrored.edges.map(e => e.id)).toEqual(['skill:deploy|invokes|skill:review']);
    expect(mirrored.nodes.map(n => n.id)).toEqual(expect.arrayContaining(['command:ship', 'agent:helper']));
  });

  test('MCP servers are read from every harness manifest and merged into one card', () => {
    const many = extract(Source.open(fixture({
      '.codex/config.toml': '[mcp_servers.docs]\ncommand = "bun"\n',
      'opencode.jsonc': '{\n  // servers\n  "mcp": {\n    "docs": { "type": "local" }\n  }\n}\n',
      '.claude/agents/reader.md': '---\nname: reader\ntools:\n  - Read\n  - mcp__docs__search\n---\n',
    })));
    const docs = many.nodes.find(n => n.id === 'mcp:docs');
    expect(docs?.purpose).toBe('Set up for Codex, OpenCode.');
    expect(docs?.evidence.length).toBe(2);
    expect(many.edges.map(e => e.id)).toEqual(['agent:reader|invokes|mcp:docs']);
  });

  test('git hooks are found in lefthook and in the pre-commit tool', () => {
    const git = extract(Source.open(fixture({ 'lefthook.yml': 'pre-push:\n  commands:\n    t:\n      run: bun scripts/gate.ts\n', 'scripts/gate.ts': '// Runs the gate.\n', '.pre-commit-config.yaml': 'repos: []\n' })));
    expect(git.nodes.filter(n => n.kind === 'hook').map(n => n.label).sort()).toEqual(['git pre-commit', 'git pre-push']);
    expect(git.edges.some(e => e.to === 'script:scripts/gate.ts')).toBe(true);
  });

  test('excerpts embedded in the page are redacted', () => {
    const r = scan({ repo: other, home: tmp('hd-home-') });
    const page = readFileSync(join(r.dir, 'view.html'), 'utf8');
    expect(page).not.toContain('abcdefghijklmnop12345');
  });
});

describe('the story the page tells', () => {
  const g = extract(Source.open(fixture({
    ...BASE,
    '.husky/pre-push': 'bun run lint\n',
    '.github/workflows/nightly.yml': 'name: Nightly\non:\n  schedule:\n    - cron: "0 2 * * *"\njobs: {}\n',
    '.github/workflows/deploy.yml': 'name: Deploy\non:\n  push:\n    branches: [main]\njobs: {}\n',
  })));

  test('the route goes from the pull request to the merge, and from the push to a report', () => {
    expect(story(g, 'pr').route.nodes).toEqual(['event:pull_request', 'ci:edd-run', 'ci:edd-judge', 'check:edd/evidence', 'gate:merge']);
    expect(story(g, 'push').route.nodes.at(-1)).toBe('report:post-push');
    expect(story(g, 'pr').answer).toContain('edd/evidence');
    expect(story(g, 'pr').caveat).not.toBe('');
  });

  test('a workflow shows only in the flow that starts it', () => {
    expect(g.nodes.find(n => n.id === 'ci:deploy')?.scenarios).toEqual(['push']);
    expect(g.nodes.find(n => n.id === 'ci:nightly')?.zone).toBe('automation');
    expect(g.nodes.find(n => n.id === 'ci:edd-judge')?.scenarios).toEqual(['pr', 'push']);
    expect(mermaid(g, 'pr', false)).not.toContain('Deploy');
  });

  test('five stages in both flows, and every card named in them exists', () => {
    for (const s of ['pr', 'push'] as const) {
      const t = story(g, s);
      expect(t.stages.map(x => x.id)).toEqual(['read', 'work', 'commit', 'ci', 'verdict']);
      for (const id of t.stages.flatMap(x => x.items)) expect(visibleNodes(g, s).some(n => n.id === id)).toBe(true);
    }
    expect(story(g, 'pr').stages.find(x => x.id === 'commit')?.effect).toBe('stops');
  });

  test('a repo with no named required check never claims one', () => {
    const plain = extract(Source.open(fixture({ '.github/workflows/ci.yml': 'name: CI\non: [pull_request]\njobs: {}\n' })));
    expect(story(plain, 'pr').answer).toContain('does not say whether it must pass');
    expect(story(plain, 'pr').route.nodes).toEqual([]);
    expect(plain.gaps.map(x => x.id)).toContain('not-inspected:host-ruleset');
    expect(story(extract(Source.open(fixture({ 'AGENTS.md': '# x\n' }))), 'pr').answer).toContain('Nothing tracked');
  });

  test('every hook lands in one moment, and only blocking moments claim to stop anything', () => {
    const all = moments(g);
    const placed = all.flatMap(m => m.rows.flatMap(r => r.hooks));
    expect(new Set(placed)).toEqual(new Set(g.nodes.filter(n => n.event).map(n => n.id)));
    expect(all.find(m => m.id === 'after-tool')?.effect).toBe('guides');
    expect(all.find(m => m.id === 'push')?.effect).toBe('stops');
  });

  test('the contract lists the checks that depend on the change, in flow or block YAML', () => {
    const c = extract(Source.open(fixture({ '.agents/project.yaml': 'evidence:\n  static:\n    - id: lint\n      cmd: bun lint\n      where: [ci]\n  agentic:\n    - id: shots\n      kind: screenshots\n      paths: ["app/**"]\n' })));
    expect(c.edges.map(e => e.id)).toEqual(['policy:evidence-contract|requires|policy:check-lint', 'policy:evidence-contract|requires|policy:check-shots']);
    expect(c.gaps.some(x => x.id.includes('project.yaml'))).toBe(false);
  });
});

function drawingFaults(g: ReturnType<typeof extract>): string[] {
  const faults: string[] = [];
  for (const zone of ['verdict', 'automation'] as const) {
    const { nodes, edges } = drawn(g, zone);
    const d = draw(nodes, edges);
    for (const s of ['pr', 'push'] as const) {
      const on = (id: string) => zone === 'automation' || [...nodes, ...edges].find(x => x.id === id)?.scenarios.includes(s);
      const boxes = d.boxes.filter(b => on(b.id));
      for (const a of boxes) for (const b of boxes) if (a.id < b.id && Math.abs(a.x - b.x) < CARD.w && Math.abs(a.y - b.y) < CARD.h) faults.push(`${a.id} overlaps ${b.id}`);
      for (const r of d.routes.filter(x => on(x.id))) {
        const e = edges.find(x => x.id === r.id);
        for (const end of [e?.from, e?.to]) if (!boxes.some(b => b.id === end)) faults.push(`${r.id} ends at a hidden card`);
        for (let i = 1; i + 1 < r.points.length; i += 2) {
          const [[x1, y], [x2]] = [r.points[i], r.points[i + 1]];
          for (const b of boxes) if (Math.min(x1, x2) < b.x + CARD.w && Math.max(x1, x2) > b.x && y > b.y && y < b.y + CARD.h) faults.push(`${r.id} crosses ${b.id}`);
        }
      }
    }
  }
  return faults;
}

describe('drawing', () => {
  test('no card overlaps another, no line runs behind a card, and no line ends in the void', () => {
    expect(drawingFaults(extract(Source.open(fixture(BASE))))).toEqual([]);
    expect(drawingFaults(extract(Source.open(import.meta.dir)))).toEqual([]);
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
