import type { Component, SyncStateV6, SyncStateV7 } from './updater-types.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import {
  advanceSyncStateV7,
  classifyFile,
  cleanupBoilerplateCopies,
  collectContextMapBootstrap,
  componentOwnedPaths,
  componentsWithoutDelta,
  computeComponentAdvancement,
  computeDelta,
  detectLocalEdits,
  dirtyTreeExemptions,
  dropDeprecatedDeletes,
  foreignDirtyPaths,
  isBootstrapOnlyFile,
  isLocalTemplateSource,
  isProjectLocalSkillPath,
  isRepoOnlyForRun,
  isRepoOnlyPath,
  isWithinWriteSurface,
  LAST_APPLY_FILE,
  parsePorcelainPaths,
  prefetchedUpstreamDir,
  readLastApply,
  reconcileComponentsByContent,
  repairParentOverwrites,
  restoreParentOverwrittenEdits,
  restoreSelfUpdate,
  selfUpdateComponentByContent,
  selfUpdatedComponents,
  selfUpdateImportError,
  selfUpdatePlan,
  splitByLastApply,
  syncStateWriteNeeded,
  UPDATER_OWNED_PATHS_ENV,
  UPDATER_SELF_UPDATED_ENV,
  UPDATER_UPSTREAM_DIR_ENV,
  UPSTREAM_CONTEXT_SUFFIX_SKILLS,
  upstreamBlobHistory,
  writeLastApply,
} from './updater-core.ts';

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'updater core '));
  temporaryRoots.push(root);
  return root;
}

function git(root: string, args: string[]): string {
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (res.status !== 0) { throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`); }
  return res.stdout;
}

function write(root: string, relativePath: string, contents: string): void {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents);
}

/**
 * An env object for the pure helpers. Cast through `unknown`, never straight
 * to `NodeJS.ProcessEnv`: this file is synced into downstream projects, and a
 * Next.js host augments `ProcessEnv` with a REQUIRED `NODE_ENV`, under which a
 * direct `{ X: '1' } as NodeJS.ProcessEnv` fails `tsc` with TS2352 (seen on
 * the first live sync). `cli/updater-host-types.test.ts` guards this.
 */
function fakeEnv(vars: Record<string, string> = {}): NodeJS.ProcessEnv {
  return vars as unknown as NodeJS.ProcessEnv;
}

/** A committed consumer repo: the CLI, the memory file, the lock, a `.backups/` ignore rule. */
function committedConsumer(): string {
  const root = temporaryRoot();
  git(root, ['init', '--quiet', '--initial-branch=main']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'test']);
  write(root, 'cli/update-boilerplate.ts', 'old cli\n');
  write(root, 'cli/lib/updater-core.ts', 'old core\n');
  write(root, 'AGENTS.md', '# memory\n');
  write(root, '.template/boilerplate.lock.json', '{}\n');
  write(root, '.gitignore', '.backups/\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '--quiet', '-m', 'baseline']);
  return root;
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root) { rmSync(root, { recursive: true, force: true }); }
  }
});

const CLI: Component = { name: 'cli', type: 'directory', paths: ['cli'] };
const CFG = { components: [CLI], selfUpdateComponent: 'cli', versionFile: '.template/boilerplate.lock.json' };

describe('dirty-tree guard: self-update re-exec', () => {
  // Bunkai PR #234: `bun sync --auto` ran the migration preflight, the parent
  // refreshed `cli/` and re-exec'd, and the CHILD aborted on the dirty tree the
  // parent had just produced; `--force` was the only way through.

  test('the re-exec child ignores the CLI files its parent rewrote, and still refuses user work', () => {
    const root = committedConsumer();
    // What the parent does before re-exec: overwrite the self-update component, write a backup.
    write(root, 'cli/update-boilerplate.ts', 'new cli\n');
    write(root, 'cli/lib/updater-parity.ts', 'new file\n');
    write(root, '.backups/update-1/cli/update-boilerplate.ts', 'old cli\n');

    const porcelain = git(root, ['status', '--porcelain']);
    expect(porcelain).toContain('cli/update-boilerplate.ts');

    const child = fakeEnv({ UPEX_UPDATER_REEXEC: '1' });
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, {}, child))).toEqual([]);

    // A parent process (no REEXEC) has no such exemption: that dirt is foreign to it.
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, {}, fakeEnv())).sort())
      .toEqual(['cli/lib/updater-parity.ts', 'cli/update-boilerplate.ts']);

    // Genuine uncommitted work next to the self-update still aborts the child.
    write(root, 'AGENTS.md', '# memory, edited and never committed\n');
    expect(foreignDirtyPaths(git(root, ['status', '--porcelain']), dirtyTreeExemptions(CFG, {}, child))).toEqual(['AGENTS.md']);
  });

  test('the lock file and .backups/ are updater-owned in the parent as well as the child', () => {
    const root = committedConsumer();
    // A previous run rewrote the lock and left a backup; the user committed neither.
    write(root, '.template/boilerplate.lock.json', '{"schemaVersion":7}\n');
    write(root, '.backups/update-1/AGENTS.md', '# memory\n');
    const porcelain = git(root, ['status', '--porcelain', '--untracked-files=all']);
    expect(porcelain).toContain('.template/boilerplate.lock.json');

    const parent = fakeEnv();
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, {}, parent))).toEqual([]);
    // Ignored by git anyway (.gitignore has .backups/), but exempt even when it is not.
    expect(foreignDirtyPaths('?? .backups/update-2/x.ts\n M .template/boilerplate.lock.json', dirtyTreeExemptions(CFG, {}, parent))).toEqual([]);
    // User work next to them still aborts.
    write(root, 'AGENTS.md', '# edited\n');
    expect(foreignDirtyPaths(git(root, ['status', '--porcelain']), dirtyTreeExemptions(CFG, {}, parent))).toEqual(['AGENTS.md']);
  });

  test('preflight output handed down through the env is exempt in the child too', () => {
    const root = committedConsumer();
    // The cross-harness migration promoted CLAUDE.md, appended .gitignore and unindexed skills.
    write(root, 'CLAUDE.md', '@AGENTS.md\n');
    write(root, '.gitignore', '.backups/\n.claude/skills\n');
    git(root, ['add', '.gitignore']);
    const porcelain = git(root, ['status', '--porcelain']);

    const owned = ['CLAUDE.md', '.gitignore', '.claude/skills'];
    // Parent: the wrapper passes what the migration touched.
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, { updaterOwnedPaths: owned }, fakeEnv()))).toEqual([]);
    // Child: same list arrives through the env var the parent set on spawn.
    const env = fakeEnv({ UPEX_UPDATER_REEXEC: '1', [UPDATER_OWNED_PATHS_ENV]: owned.join('\n') });
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, {}, env))).toEqual([]);
    // Without either, the same dirt is refused.
    expect(foreignDirtyPaths(porcelain, dirtyTreeExemptions(CFG, {}, fakeEnv())).sort()).toEqual(['.gitignore', 'CLAUDE.md']);
  });

  test('porcelain parsing handles renames, quoted paths and both status columns', () => {
    const porcelain = [
      ' M cli/a.ts',
      'A  cli/b.ts',
      '?? AGENTS.md',
      'R  old/name.ts -> new/name.ts',
      '?? "dir with space/file.md"',
      // A caller that `.trim()`ed the output loses the first line's leading column.
      'D .claude/hooks/personality-reinject.js',
    ].join('\n');
    expect(parsePorcelainPaths(porcelain)).toEqual([
      'cli/a.ts',
      'cli/b.ts',
      'AGENTS.md',
      'old/name.ts',
      'new/name.ts',
      'dir with space/file.md',
      '.claude/hooks/personality-reinject.js',
    ]);
    // The real guard lists untracked files one by one (-uall), so a directory the
    // migration created matches its per-skill exemption file by file.
    expect(foreignDirtyPaths('?? .agents/skills/acli/SKILL.md\n?? .agents/skills/acli/references/x.md', ['.agents/skills/acli'])).toEqual([]);
    // Segment-aware: `cli` never swallows `cli-tools`.
    expect(foreignDirtyPaths(' M cli-tools/x.ts\n M cli/y.ts', ['cli'])).toEqual(['cli-tools/x.ts']);
  });

  test('an accented filename survives git C-quoting, from real git output', () => {
    // The downstream repos are Spanish. With `core.quotepath` at its default,
    // git wraps any non-ASCII path in quotes and escapes its UTF-8 bytes as
    // octal. Decoding those wrong gives a path that matches no exemption and
    // hashes to nothing, so the dirty-tree guard aborts `bun sync` naming a
    // file that does not exist. Drive the real binary, not a hand-typed line.
    const root = temporaryRoot();
    git(root, ['init', '--quiet', '--initial-branch=main']);
    write(root, 'src/configuración.md', 'hola\n');
    write(root, 'src/plain.md', 'plain\n');
    const porcelain = git(root, ['status', '--porcelain', '--untracked-files=all']).trimEnd();
    // Guard the premise: if this git ever stopped quoting, the test would pass
    // for the wrong reason and the regression could come back unnoticed.
    expect(porcelain).toContain('\\303\\263');
    expect(parsePorcelainPaths(porcelain).sort()).toEqual(['src/configuración.md', 'src/plain.md']);
    // And the guard it feeds: the accented path is dirt like any other, and an
    // exemption on its directory covers it.
    expect(foreignDirtyPaths(porcelain, [])).toContain('src/configuración.md');
    expect(foreignDirtyPaths(porcelain, ['src'])).toEqual([]);
  });

  test('C-quoted escapes decode by byte, and unquoted paths are left literal', () => {
    // Multi-byte characters are several octal escapes that only mean anything
    // decoded together; a per-escape decode yields replacement characters.
    expect(parsePorcelainPaths('?? "a/\\360\\237\\232\\200.md"')).toEqual(['a/🚀.md']);
    // The named single-character escapes, and a literal backslash in a name.
    expect(parsePorcelainPaths('?? "a/b\\\\c.md"')).toEqual(['a/b\\c.md']);
    expect(parsePorcelainPaths('?? "a/say \\"hi\\".md"')).toEqual(['a/say "hi".md']);
    expect(parsePorcelainPaths('?? "a/tab\\there.md"')).toEqual(['a/tab\there.md']);
    // An UNQUOTED path is already literal: porcelain uses forward slashes on
    // every platform, so a backslash there is part of the filename and must
    // survive. The old code turned it into a separator.
    expect(parsePorcelainPaths(' M a/b\\c.ts')).toEqual(['a/b\\c.ts']);
  });

  test('component claims cover directory trees and file-list literals', () => {
    expect(componentOwnedPaths(CLI)).toEqual(['cli']);
    expect(componentOwnedPaths({ name: 'tooling', type: 'file-list', paths: ['.'], files: ['.editorconfig'] })).toEqual(['.editorconfig']);
    expect(componentOwnedPaths({ name: 'agents', type: 'file-list', paths: ['.agents'], files: ['project.yaml'] })).toEqual(['.agents/project.yaml']);
  });
});

describe('advanceSyncStateV7 with a retired component', () => {
  // A consumer lock written before a component was retired (the `commands`
  // alias wrappers) still carries its cursor. Every walk iterates the CURRENT
  // component list, so the stale key must never hold `templateCommit` back
  // nor abort the run; it simply stays behind, unread.
  test('a stale cursor in the lock neither blocks the advance nor gets walked', () => {
    const prior: SyncStateV7 = {
      schemaVersion: 7,
      templateRepo: 'upex-galaxy/agentic-qa-boilerplate',
      templateCommit: 'old',
      perComponentCommit: { cli: 'old', docs: 'old', commands: 'old' },
      syncedComponents: ['cli', 'docs', 'commands'],
      ignoreFileSync: {},
      packageJsonSync: {},
      cliVersion: '8.4',
      lastSyncedAt: '2026-09-04T10:00:00.000Z',
      variableSystemVersion: 1,
    };
    const current: Component[] = [
      { name: 'cli', type: 'directory', paths: ['cli'] },
      { name: 'docs', type: 'directory', paths: ['docs/core'] },
    ];
    const next = advanceSyncStateV7(prior, { applied: [], skipped: [], failed: [], newHeadSha: 'new', componentsAdvanced: ['cli', 'docs'], componentsHeldBack: [] }, current, 'new', '8.5');
    expect(next.templateCommit).toBe('new');
    expect(next.perComponentCommit).toMatchObject({ cli: 'new', docs: 'new', commands: 'old' });
  });
});

describe('templateCommit after a partial-delta sync (componentsWithoutDelta)', () => {
  // Live finding: a sync to a new upstream advanced the 13 components that had
  // a delta and never touched the 9 that had none, so `templateCommit` (which
  // moves only when EVERY component sits at the new head) stayed at a SHA
  // releases old, and every parity prompt printed that stale "project lock".
  const components: Component[] = [
    { name: 'cli', type: 'directory', paths: ['cli'] },
    { name: 'docs', type: 'directory', paths: ['docs/core'] },
    { name: 'husky', type: 'directory', paths: ['.husky'] },
  ];
  const prior: SyncStateV7 = {
    schemaVersion: 7,
    templateRepo: 'upex-galaxy/agentic-qa-boilerplate',
    templateCommit: 'old',
    perComponentCommit: { cli: 'old', docs: 'old', husky: 'old' },
    syncedComponents: ['cli', 'docs', 'husky'],
    ignoreFileSync: {},
    packageJsonSync: {},
    cliVersion: '8.4',
    lastSyncedAt: '2026-10-01T10:00:00.000Z',
    variableSystemVersion: 1,
  };
  const entry = (component: string): never => ({ component, path: `${component}/a.md`, status: 'M', fromSha: '', toSha: 'x', added: 1, removed: 0, isBinary: false, templateOldSha: 'y', templateNewSha: 'x', classification: 'clean-fastforward' }) as never;
  const advance = (applied: string[], settled: string[]): SyncStateV7 => {
    const advancement = computeComponentAdvancement({ applied: applied.map(c => ({ entry: entry(c), resolution: 'theirs' as const })), skipped: [], failed: [] }, [], settled);
    return advanceSyncStateV7(prior, { applied: [], skipped: [], failed: [], newHeadSha: 'new', ...advancement }, components, 'new', '8.5');
  };

  test('the stuck-SHA repro: without settling the no-delta component, templateCommit never moves', () => {
    expect(advance(['cli', 'docs'], []).templateCommit).toBe('old');
  });

  test('a component with no delta at the new head is settled, so templateCommit reaches the head', () => {
    const visible = [entry('cli'), entry('docs')];
    const settled = componentsWithoutDelta(components, visible, prior.perComponentCommit, 'new');
    expect(settled).toEqual(['husky']);
    const next = advance(['cli', 'docs'], settled);
    expect(next.perComponentCommit).toEqual({ cli: 'new', docs: 'new', husky: 'new' });
    expect(next.templateCommit).toBe('new');
  });

  test('a re-run at the same head with zero file delta heals a lock a partial sync left behind', () => {
    const behind = { cli: 'new', docs: 'new', husky: 'old' };
    expect(componentsWithoutDelta(components, [], behind, 'new')).toEqual(['husky']);
  });

  test('every cursor already at the head: nothing to settle, so a true no-op still exits untouched', () => {
    expect(componentsWithoutDelta(components, [], { cli: 'new', docs: 'new', husky: 'new' }, 'new')).toEqual([]);
  });

  test('a component with a visible entry is never settled (a deselected scope keeps its pending delta)', () => {
    // `docs` has a delta the operator did not pick: it reached neither applied nor skipped.
    const settled = componentsWithoutDelta(components, [entry('cli'), entry('docs')], prior.perComponentCommit, 'new');
    expect(settled).not.toContain('docs');
    const next = advance(['cli'], settled);
    expect(next.perComponentCommit.docs).toBe('old');
    expect(next.templateCommit).toBe('old');
  });

  test('a component with no cursor yet is never listed: the bootstrap path owns it', () => {
    // Only `cli` has a cursor; `docs` and `husky` would be bootstrapped, not settled here.
    expect(componentsWithoutDelta(components, [], { cli: 'old' }, 'new')).toEqual(['cli']);
  });
});

describe('syncStateWriteNeeded', () => {
  const state: SyncStateV7 = {
    schemaVersion: 7,
    templateRepo: 'upex-galaxy/agentic-qa-boilerplate',
    templateCommit: 'abc',
    perComponentCommit: { cli: 'abc', docs: 'abc' },
    syncedComponents: ['cli', 'docs'],
    ignoreFileSync: {},
    packageJsonSync: {},
    cliVersion: '8.0',
    lastSyncedAt: '2026-09-04T10:00:00.000Z',
    variableSystemVersion: 1,
  };

  test('a run that changed nothing but the timestamp leaves the lock alone, whatever the key order', () => {
    const onDisk = `${JSON.stringify(state, null, 2)}\n`;
    expect(syncStateWriteNeeded(onDisk, { ...state, lastSyncedAt: '2026-09-05T00:00:00.000Z' })).toBe(false);
    const { perComponentCommit: _cursors, lastSyncedAt: _stamp, ...rest } = state;
    const reordered = JSON.stringify({ lastSyncedAt: 'x', perComponentCommit: { docs: 'abc', cli: 'abc' }, ...rest });
    expect(syncStateWriteNeeded(reordered, state)).toBe(false);
  });

  test('any real change, a missing lock or an unreadable one still writes', () => {
    const onDisk = JSON.stringify(state);
    expect(syncStateWriteNeeded(onDisk, { ...state, perComponentCommit: { ...state.perComponentCommit, cli: 'def' } })).toBe(true);
    expect(syncStateWriteNeeded(onDisk, { ...state, cliVersion: '9.0' })).toBe(true);
    expect(syncStateWriteNeeded(onDisk, { ...state, ignoreFileSync: { '.gitignore': { lastSyncedSha: 'x', appendedLines: [] } } })).toBe(true);
    expect(syncStateWriteNeeded(null, state)).toBe(true);
    expect(syncStateWriteNeeded('{not json', state)).toBe(true);
  });
});

describe('.claude/settings.json is delivered once, then project-owned', () => {
  const rootConfig: Component = { name: 'agent-root-config', type: 'file-list', paths: ['.claude'], files: ['settings.json'], bootstrapOnly: true };

  function template(): string {
    const dir = temporaryRoot();
    git(dir, ['init', '--quiet', '--initial-branch=main']);
    git(dir, ['config', 'user.email', 'test@example.com']);
    git(dir, ['config', 'user.name', 'test']);
    write(dir, '.claude/settings.json', '{"permissions":{"allow":[]},"hooks":{}}\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '--quiet', '-m', 'upstream']);
    return dir;
  }

  test('a project without the file receives upstream\'s copy', () => {
    const upstream = template();
    const project = temporaryRoot();
    const entries = reconcileComponentsByContent(upstream, [rootConfig], project, []);
    expect(entries.map(e => [e.path, e.classification])).toEqual([['.claude/settings.json', 'new-upstream']]);
    expect(classifyFile({ component: 'agent-root-config', path: '.claude/settings.json', status: 'A', fromSha: '', toSha: 'x', added: 1, removed: 0, isBinary: false, templateOldSha: null, templateNewSha: 'x' }, upstream, project, [rootConfig], [])).toBe('new-upstream');
  });

  test('a bootstrapped component with nothing to deliver still gets its lock cursor', () => {
    // Otherwise the lock never learns the component and every later run
    // repeats "bootstrap parcial" for it.
    const entry = { component: 'docs', path: 'docs/a.md', status: 'A' as const, fromSha: '', toSha: 'x', added: 1, removed: 0, isBinary: false, templateOldSha: null, templateNewSha: 'x', classification: 'new-upstream' as const };
    const advancement = computeComponentAdvancement({ applied: [{ entry, resolution: 'theirs' }], skipped: [], failed: [] }, [], ['agent-root-config', 'docs']);
    expect(advancement.componentsAdvanced.sort()).toEqual(['agent-root-config', 'docs']);
    expect(advancement.componentsHeldBack).toEqual([]);
    // A bootstrapped component that DID skip something is still held back.
    const held = computeComponentAdvancement({ applied: [], skipped: [entry], failed: [] }, [], ['docs']);
    expect(held).toEqual({ componentsAdvanced: [], componentsHeldBack: ['docs'] });
  });

  test('an existing file is never offered as diverged, however different it is', () => {
    const upstream = template();
    const project = temporaryRoot();
    write(project, '.claude/settings.json', '{"permissions":{"allow":["Bash(bun *)"]},"hooks":{}}\n');
    expect(reconcileComponentsByContent(upstream, [rootConfig], project, [])).toEqual([]);
    expect(classifyFile({ component: 'agent-root-config', path: '.claude/settings.json', status: 'M', fromSha: '', toSha: 'x', added: 1, removed: 1, isBinary: false, templateOldSha: 'y', templateNewSha: 'x' }, upstream, project, [rootConfig], [])).toBe('unchanged');
    expect(isBootstrapOnlyFile('.claude/settings.json', rootConfig, [])).toBe(true);
  });
});

describe('isLocalTemplateSource', () => {
  test('GitHub handles go through gh; paths and file URLs are local', () => {
    expect(isLocalTemplateSource('upex-galaxy/agentic-qa-boilerplate')).toBe(false);
    expect(isLocalTemplateSource('/tmp/upstream')).toBe(true);
    expect(isLocalTemplateSource('./upstream')).toBe(true);
    expect(isLocalTemplateSource('../upstream')).toBe(true);
    expect(isLocalTemplateSource('file:///tmp/upstream')).toBe(true);
    expect(isLocalTemplateSource('C:\\upstream')).toBe(true);
  });
});

describe('isBootstrapOnlyFile', () => {
  const agents: Component = { name: 'agents', type: 'file-list', paths: ['.agents'], files: ['README.md', 'project.yaml'] };
  const compat: Component = { name: 'agent-compatibility', type: 'directory', paths: ['.agents/skills', '.agents/hooks'] };
  const paths = ['.agents/project.yaml', '.agents/hooks/project-hook.mjs'];

  test('an exact listed path binds for ANY component, not only `agents`', () => {
    expect(isBootstrapOnlyFile('.agents/hooks/project-hook.mjs', compat, paths)).toBe(true);
    expect(isBootstrapOnlyFile('.agents/hooks/personality-reinject.mjs', compat, paths)).toBe(false);
    expect(isBootstrapOnlyFile('.agents\\hooks\\project-hook.mjs', compat, paths)).toBe(true);
  });

  test('the legacy agents basename contract and its framework-file override still hold', () => {
    expect(isBootstrapOnlyFile('.agents/project.yaml', agents, paths)).toBe(true);
    expect(isBootstrapOnlyFile('.agents/project.yaml', agents, ['project.yaml'])).toBe(true);
    expect(isBootstrapOnlyFile('.agents/README.md', agents, paths, ['README.md'])).toBe(false);
    // A basename is NOT enough outside `agents`.
    expect(isBootstrapOnlyFile('docs/project.yaml', { name: 'docs', type: 'directory', paths: ['docs'] }, ['project.yaml'])).toBe(false);
  });

  test('a bootstrapOnly component is bootstrap-only regardless of the list, minus its framework files', () => {
    expect(isBootstrapOnlyFile('.codex/config.toml', { name: 'codex-config', type: 'directory', paths: ['.codex'], bootstrapOnly: true }, [])).toBe(true);
    // The fresh-install walk used to ignore `frameworkFiles`, so a legacy repo's
    // README scaffolds stayed stale until the NEXT (delta) run re-applied them.
    const context: Component = { name: 'context', type: 'directory', paths: ['.context'], bootstrapOnly: true, frameworkFiles: ['README.md'], frameworkFilesExcept: ['.context/ADR/README.md'] };
    expect(isBootstrapOnlyFile('.context/PRD/README.md', context, [])).toBe(false);
    expect(isBootstrapOnlyFile('.context/ADR/README.md', context, [])).toBe(true);
    expect(isBootstrapOnlyFile('.context/PRD/prd.md', context, [])).toBe(true);
  });
});

describe('re-run over an uncommitted sync (last-apply record)', () => {
  // Live finding (Bunkai): the first `--auto` left 283 files uncommitted by
  // design (the parity prompt is reviewed first) and the second `--auto`
  // aborted on them as a dirty tree. The record makes the guard tell the
  // updater's own output from the user's work by hash.

  test('recorded paths stay exempt while their hash holds; an edited or unrelated path is still the user\'s', () => {
    const root = committedConsumer();
    write(root, 'cli/update-boilerplate.ts', 'new cli\n');
    write(root, 'docs/new.md', 'delivered by the sync\n');
    const record = writeLastApply(root, ['cli/update-boilerplate.ts', 'docs/new.md'], {
      upstreamSha: 'abcdef1234567',
      suggestedCommit: 'chore(boilerplate): sync to abcdef1',
      promptFile: '.agents/prompts/parity-plan.md',
    });
    expect(record).not.toBeNull();
    expect(existsSync(join(root, LAST_APPLY_FILE))).toBe(true);
    expect(readLastApply(root)).toEqual(record);
    expect(Object.keys(record!.files).sort()).toEqual(['cli/update-boilerplate.ts', 'docs/new.md']);

    const foreignOf = (): string[] => foreignDirtyPaths(git(root, ['status', '--porcelain', '--untracked-files=all']), dirtyTreeExemptions(CFG, {}, fakeEnv()));
    // Same content as recorded: the updater's, not the user's.
    expect(splitByLastApply(foreignOf(), readLastApply(root), root)).toEqual({ recorded: ['cli/update-boilerplate.ts', 'docs/new.md'], userOwned: [] });
    // Without a record, the plain guard applies.
    expect(splitByLastApply(foreignOf(), null, root)).toEqual({ recorded: [], userOwned: ['cli/update-boilerplate.ts', 'docs/new.md'] });

    // The user edits one synced file and adds an unrelated one.
    write(root, 'docs/new.md', 'edited by hand after the sync\n');
    write(root, 'README.md', 'unrelated work\n');
    const split = splitByLastApply(foreignOf(), readLastApply(root), root);
    expect(split.recorded).toEqual(['cli/update-boilerplate.ts']);
    expect(split.userOwned.sort()).toEqual(['README.md', 'docs/new.md']);
  });

  test('a path the sync deleted or unindexed is recorded as null and stays exempt while absent', () => {
    const root = committedConsumer();
    git(root, ['rm', '--quiet', 'AGENTS.md']);
    const record = writeLastApply(root, ['AGENTS.md'], { upstreamSha: 'a', suggestedCommit: 'c', promptFile: null });
    expect(record?.files).toEqual({ 'AGENTS.md': null });
    const foreign = foreignDirtyPaths(git(root, ['status', '--porcelain', '--untracked-files=all']), dirtyTreeExemptions(CFG, {}, fakeEnv()));
    expect(foreign).toEqual(['AGENTS.md']);
    expect(splitByLastApply(foreign, record, root)).toEqual({ recorded: ['AGENTS.md'], userOwned: [] });
    // Recreated by the user: no longer what was recorded.
    write(root, 'AGENTS.md', '# back\n');
    expect(splitByLastApply(['AGENTS.md'], record, root).userOwned).toEqual(['AGENTS.md']);
  });

  test('a malformed record is ignored', () => {
    const root = committedConsumer();
    write(root, LAST_APPLY_FILE, '{not json');
    expect(readLastApply(root)).toBeNull();
    write(root, LAST_APPLY_FILE, '{"files": "nope"}');
    expect(readLastApply(root)).toBeNull();
  });
});

describe('prefetched upstream (dry-run preview through the fetched updater)', () => {
  test('only a directory holding a git clone counts', () => {
    const clone = temporaryRoot();
    expect(prefetchedUpstreamDir(fakeEnv())).toBeNull();
    expect(prefetchedUpstreamDir(fakeEnv({ [UPDATER_UPSTREAM_DIR_ENV]: clone }))).toBeNull();
    git(clone, ['init', '--quiet']);
    expect(prefetchedUpstreamDir(fakeEnv({ [UPDATER_UPSTREAM_DIR_ENV]: clone }))).toBe(clone);
    expect(prefetchedUpstreamDir(fakeEnv({ [UPDATER_UPSTREAM_DIR_ENV]: join(clone, 'missing') }))).toBeNull();
  });
});

describe('detectLocalEdits (3-way: local vs the upstream copy at the lock cursor)', () => {
  const SKILLS: Component = { name: 'agent-compatibility', type: 'directory', paths: ['.agents/skills'] };

  /** Template repo with two commits: the lock cursor, then HEAD. */
  function templateRepo(): { template: string, lock: string } {
    const template = temporaryRoot();
    git(template, ['init', '--quiet', '--initial-branch=main']);
    git(template, ['config', 'user.email', 'test@example.com']);
    git(template, ['config', 'user.name', 'test']);
    write(template, '.agents/skills/a/SKILL.md', 'a v1\n');
    write(template, '.agents/skills/b/SKILL.md', 'b v1\n');
    write(template, '.agents/skills/c/SKILL.md', 'c v1\n');
    git(template, ['add', '-A']);
    git(template, ['commit', '--quiet', '-m', 'lock']);
    const lock = git(template, ['rev-parse', 'HEAD']).trim();
    write(template, '.agents/skills/a/SKILL.md', 'a v2\n');
    write(template, '.agents/skills/c/SKILL.md', 'c v2\n');
    write(template, '.agents/skills/d/SKILL.md', 'd, added upstream after the lock\n');
    git(template, ['add', '-A']);
    git(template, ['commit', '--quiet', '-m', 'head']);
    return { template, lock };
  }

  function stateAt(lock: string): SyncStateV6 {
    return { schemaVersion: 6, lastSync: '', templateCommit: lock, cliVersion: '8.1', syncedComponents: [], variableSystemVersion: 1, perComponentCommit: { 'agent-compatibility': lock } };
  }

  test('a skill the project edited is an edit; one that merely lags upstream is not', () => {
    const { template, lock } = templateRepo();
    const local = temporaryRoot();
    write(local, '.agents/skills/a/SKILL.md', 'a v1\n'); // lags upstream: fast-forward
    write(local, '.agents/skills/b/SKILL.md', 'b v1, project edit\n'); // upstream unchanged since the lock
    write(local, '.agents/skills/c/SKILL.md', 'c v1, project edit\n'); // upstream changed AND the project edited
    // No base copy at the lock: the migration moved it here from `.claude/skills/`.
    write(local, '.agents/skills/d/SKILL.md', 'd, older copy the preflight moved\n');

    const reconciled = reconcileComponentsByContent(template, [SKILLS], local, []);
    expect(reconciled.map(e => e.path).sort()).toEqual(['.agents/skills/a/SKILL.md', '.agents/skills/b/SKILL.md', '.agents/skills/c/SKILL.md', '.agents/skills/d/SKILL.md']);
    expect(reconciled.every(e => e.classification === 'locally-diverged')).toBe(true);
    const delta = computeDelta(template, [SKILLS], stateAt(lock), local, []);

    const edits = detectLocalEdits(template, [SKILLS], stateAt(lock).perComponentCommit, delta, reconciled, local);
    expect([...edits].sort()).toEqual(['.agents/skills/b/SKILL.md', '.agents/skills/c/SKILL.md']);
  });

  test('an unreachable cursor or a component without one reports nothing (unknown is never an edit)', () => {
    const { template } = templateRepo();
    const local = temporaryRoot();
    write(local, '.agents/skills/b/SKILL.md', 'b edited\n');
    const reconciled = reconcileComponentsByContent(template, [SKILLS], local, []);
    expect(detectLocalEdits(template, [SKILLS], { 'agent-compatibility': 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }, [], reconciled, local).size).toBe(0);
    expect(detectLocalEdits(template, [SKILLS], {}, [], reconciled, local).size).toBe(0);
  });
});

describe('watched files inside a synced component (.husky hooks, updater.protected_paths)', () => {
  // Live finding (Bunkai, second run): `.husky/pre-push` carried a committed
  // project merge and every `--auto` force-applied upstream's copy over it,
  // then re-raised the same "project edit overwritten" row. A watched path is
  // fed into `bootstrapOnlyPaths`: delivered once when missing, never
  // overwritten; the rest of the component keeps syncing.
  const husky: Component = { name: 'husky', type: 'directory', paths: ['.husky'] };
  const scripts: Component = { name: 'scripts', type: 'directory', paths: ['scripts'] };
  const protectedPaths = ['.husky/pre-commit', '.husky/pre-push', 'scripts/lint-vars.ts'];

  function template(): string {
    const dir = temporaryRoot();
    git(dir, ['init', '--quiet', '--initial-branch=main']);
    git(dir, ['config', 'user.email', 'test@example.com']);
    git(dir, ['config', 'user.name', 'test']);
    write(dir, '.husky/pre-commit', '#!/bin/sh\nbunx lint-staged\n');
    write(dir, '.husky/pre-push', '#!/bin/sh\nbun run repo:check\n');
    write(dir, '.husky/_/husky.sh', 'helper v2\n');
    write(dir, 'scripts/lint-vars.ts', 'upstream lint-vars\n');
    write(dir, 'scripts/other.ts', 'upstream other\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '--quiet', '-m', 'upstream']);
    return dir;
  }

  test('a project edit on a watched hook is never offered as diverged; the helper next to it still syncs', () => {
    const upstream = template();
    const project = temporaryRoot();
    write(project, '.husky/pre-commit', '#!/bin/sh\nbunx lint-staged\n');
    write(project, '.husky/pre-push', '#!/bin/sh\nbun run repo:check\nbun run e2e\n'); // project gate
    write(project, '.husky/_/husky.sh', 'helper v1\n'); // lags upstream
    const entries = reconcileComponentsByContent(upstream, [husky], project, protectedPaths);
    expect(entries.map(e => [e.path, e.classification])).toEqual([['.husky/_/husky.sh', 'locally-diverged']]);
    expect(isBootstrapOnlyFile('.husky/pre-push', husky, protectedPaths)).toBe(true);
    expect(isBootstrapOnlyFile('.husky/_/husky.sh', husky, protectedPaths)).toBe(false);
    // Without the watchlist the same edit would be overwritten ('theirs').
    expect(reconcileComponentsByContent(upstream, [husky], project, []).map(e => e.path).sort()).toEqual(['.husky/_/husky.sh', '.husky/pre-push']);
  });

  test('a synced file the project listed in updater.protected_paths behaves the same', () => {
    const upstream = template();
    const project = temporaryRoot();
    write(project, 'scripts/lint-vars.ts', 'project merge of lint-vars\n');
    write(project, 'scripts/other.ts', 'upstream other\n');
    expect(reconcileComponentsByContent(upstream, [scripts], project, protectedPaths)).toEqual([]);
    write(project, 'scripts/other.ts', 'stale other\n');
    expect(reconcileComponentsByContent(upstream, [scripts], project, protectedPaths).map(e => [e.path, e.classification])).toEqual([['scripts/other.ts', 'locally-diverged']]);
  });

  test('a watched path absent locally is delivered once from upstream', () => {
    const upstream = template();
    const project = temporaryRoot();
    write(project, '.husky/_/husky.sh', 'helper v2\n');
    const entries = reconcileComponentsByContent(upstream, [husky], project, protectedPaths);
    expect(entries.map(e => [e.path, e.classification]).sort()).toEqual([['.husky/pre-commit', 'new-upstream'], ['.husky/pre-push', 'new-upstream']]);
    expect(classifyFile({ component: 'husky', path: '.husky/pre-push', status: 'A', fromSha: '', toSha: 'x', added: 1, removed: 0, isBinary: false, templateOldSha: null, templateNewSha: 'x' }, upstream, project, [husky], protectedPaths)).toBe('new-upstream');
    // Once present, a later upstream change never reaches it.
    write(project, '.husky/pre-push', '#!/bin/sh\nbun run repo:check\n');
    expect(classifyFile({ component: 'husky', path: '.husky/pre-push', status: 'M', fromSha: '', toSha: 'y', added: 1, removed: 0, isBinary: false, templateOldSha: 'x', templateNewSha: 'y' }, upstream, project, [husky], protectedPaths)).toBe('unchanged');
  });
});

describe('isWithinWriteSurface (the dirty-tree guard blocks only on paths the sync writes)', () => {
  // QA keeps the scoped gate from 7.x: uncommitted work in tests/ or project
  // code is never overwritten by the sync, so it must never abort the run.
  const cfg: Parameters<typeof isWithinWriteSurface>[0] = {
    components: [
      { name: 'skills', type: 'directory', paths: ['.agents/skills'] },
      { name: 'husky', type: 'directory', paths: ['.husky'] },
      { name: 'codex-config', type: 'directory', paths: ['.codex'], bootstrapOnly: true },
      { name: 'tooling', type: 'file-list', paths: ['.'], files: ['.editorconfig'] },
    ],
    ignoreFiles: [{ path: '.gitignore', sentinel: '#' }],
    packageJsonSpecs: [{ path: 'package.json', sections: ['scripts'] }],
    deprecatedFiles: [],
    excludePaths: ['.agents/skills/REGISTRY.md'],
    repoOnlyPaths: ['docs/reports'],
    bootstrapOnlyPaths: ['.husky/pre-push', '.agents/project.yaml', 'scripts/lint-skills.ts'],
  };

  test('synced component files, ignore files and package.json are inside', () => {
    expect(isWithinWriteSurface(cfg, '.agents/skills/acli/SKILL.md')).toBe(true);
    expect(isWithinWriteSurface(cfg, '.husky/_/husky.sh')).toBe(true);
    expect(isWithinWriteSurface(cfg, '.editorconfig')).toBe(true);
    expect(isWithinWriteSurface(cfg, '.gitignore')).toBe(true);
    expect(isWithinWriteSurface(cfg, 'package.json')).toBe(true);
    expect(isWithinWriteSurface(cfg, '.agents\\skills\\acli\\SKILL.md')).toBe(true);
  });

  test('a consumer\'s `<aspect>-context/` skill is outside; upstream\'s `iql-context` is inside', () => {
    expect(isWithinWriteSurface(cfg, '.agents/skills/data-context/SKILL.md')).toBe(false);
    expect(isWithinWriteSurface(cfg, '.agents/skills/iql-context/SKILL.md')).toBe(true);
  });

  test('project code, protected paths, bootstrap-only components, excluded and repo-only paths are outside', () => {
    expect(isWithinWriteSurface(cfg, 'tests/e2e/login.spec.ts')).toBe(false);
    expect(isWithinWriteSurface(cfg, 'tests/components/pages/login.page.ts')).toBe(false);
    expect(isWithinWriteSurface(cfg, 'AGENTS.md')).toBe(false);
    expect(isWithinWriteSurface(cfg, '.husky/pre-push')).toBe(false);
    expect(isWithinWriteSurface(cfg, 'scripts/lint-skills.ts')).toBe(false);
    expect(isWithinWriteSurface(cfg, '.agents/project.yaml')).toBe(false);
    expect(isWithinWriteSurface(cfg, '.codex/config.toml')).toBe(false);
    expect(isWithinWriteSurface(cfg, '.agents/skills/REGISTRY.md')).toBe(false);
    expect(isWithinWriteSurface(cfg, 'docs/reports/x.md')).toBe(false);
    // Segment-aware: `.husky` never swallows `.husky-old`.
    expect(isWithinWriteSurface(cfg, '.husky-old/pre-push')).toBe(false);
  });
});

describe('cli lock cursor after a self-update', () => {
  // Live finding: the re-exec child found `cli/` identical to upstream (the
  // parent had just written it), walked no entry for the component and never
  // advanced its cursor, so the lock kept `cli@<scaffold sha>` forever.
  const cfg = { selfUpdateComponent: 'cli' };
  const head = 'a'.repeat(40);

  test('the component the parent refreshed to this very sha is settled without an entry', () => {
    expect(selfUpdatedComponents(cfg, head, fakeEnv({ [UPDATER_SELF_UPDATED_ENV]: head }))).toEqual(['cli']);
    // No self-update, an upstream that moved since the parent's fetch, or no self-update component: nothing.
    expect(selfUpdatedComponents(cfg, head, fakeEnv())).toEqual([]);
    expect(selfUpdatedComponents(cfg, head, fakeEnv({ [UPDATER_SELF_UPDATED_ENV]: 'b'.repeat(40) }))).toEqual([]);
    expect(selfUpdatedComponents({}, head, fakeEnv({ [UPDATER_SELF_UPDATED_ENV]: head }))).toEqual([]);
  });

  test('a settled component advances next to the ones with entries; one with a skipped entry is still held back', () => {
    const entry = { component: 'docs', path: 'docs/a.md', status: 'M' as const, fromSha: '', toSha: 'x', added: 1, removed: 0, isBinary: false, templateOldSha: 'y', templateNewSha: 'x', classification: 'clean-fastforward' as const };
    const advanced = computeComponentAdvancement({ applied: [{ entry, resolution: 'theirs' }], skipped: [], failed: [] }, [], ['cli']);
    expect(advanced.componentsAdvanced.sort()).toEqual(['cli', 'docs']);
    expect(advanced.componentsHeldBack).toEqual([]);
    // Settled alone (a no-op run after the self-update): the cursor still moves.
    expect(computeComponentAdvancement({ applied: [], skipped: [], failed: [] }, [], ['cli'])).toEqual({ componentsAdvanced: ['cli'], componentsHeldBack: [] });
    // A component with a skipped entry of its own is never settled by the list.
    const cliEntry = { ...entry, component: 'cli', path: 'cli/x.ts' };
    expect(computeComponentAdvancement({ applied: [], skipped: [cliEntry], failed: [] }, [], ['cli'])).toEqual({ componentsAdvanced: [], componentsHeldBack: ['cli'] });
  });

  // Live finding: a pre-8.1 (7.x) parent predates UPDATER_SELF_UPDATED_ENV, so
  // it re-execs on UPEX_UPDATER_REEXEC=1 alone. The child must detect the same
  // settle-worthy fact by content instead of the missing env signal.
  describe('the content fallback for a pre-8.1 parent', () => {
    const cliComponent: Component = { name: 'cli', type: 'directory', paths: ['cli'] };
    const cfg = { components: [cliComponent], selfUpdateComponent: 'cli' };
    const scaffoldSha = 'a'.repeat(40);

    function upstreamAtHead(): { dir: string, sha: string } {
      const dir = temporaryRoot();
      git(dir, ['init', '--quiet', '--initial-branch=main']);
      git(dir, ['config', 'user.email', 'test@example.com']);
      git(dir, ['config', 'user.name', 'test']);
      write(dir, 'cli/update-boilerplate.ts', 'new code\n');
      write(dir, 'cli/lib/updater-core.ts', 'new core\n');
      git(dir, ['add', '-A']);
      git(dir, ['commit', '--quiet', '-m', 'upstream']);
      return { dir, sha: git(dir, ['rev-parse', 'HEAD']).trim() };
    }

    test('every cli/ file already matching upstream settles the component in the re-exec child', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      // The 7.x parent already overwrote cli/ with upstream's content before re-exec'ing.
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'new core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' }); // no UPEX_UPDATER_SELF_UPDATED

      expect(selfUpdateComponentByContent(cfg, upstream, project, head, scaffoldSha, reexecEnv)).toEqual(['cli']);
    });

    test('not the re-exec child: no signal to act on', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'new core\n');
      expect(selfUpdateComponentByContent(cfg, upstream, project, head, scaffoldSha, fakeEnv())).toEqual([]);
    });

    test('cursor already at HEAD: nothing left to settle', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'new core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' });
      expect(selfUpdateComponentByContent(cfg, upstream, project, head, head, reexecEnv)).toEqual([]);
    });

    test('no prior cursor at all (fresh install): nothing to settle, bootstrap handles it', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'new core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' });
      expect(selfUpdateComponentByContent(cfg, upstream, project, head, undefined, reexecEnv)).toEqual([]);
    });

    test('upstream moved again since the parent fetched: files differ again, syncs as usual', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'stale core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' });
      expect(selfUpdateComponentByContent(cfg, upstream, project, head, scaffoldSha, reexecEnv)).toEqual([]);
    });

    // Live shape: the --dry-run preview's re-exec (UPEX_UPDATER_REEXEC=1, no
    // UPEX_UPDATER_SELF_UPDATED) runs the fetched updater from the upstream
    // clone WITHOUT ever writing cli/ in the project (see the SELF-UPDATE
    // block's opts.dryRun branch). Local content is untouched and still
    // differs from upstream, so nothing settles: a preview must never move
    // the lock cursor.
    test('dry-run preview re-exec: cli/ was never written, content still differs, nothing settles', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      // The preview never wrote cli/: the project keeps its pre-existing (stale) copy.
      write(project, 'cli/update-boilerplate.ts', 'old code\n');
      write(project, 'cli/lib/updater-core.ts', 'old core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' }); // no UPEX_UPDATER_SELF_UPDATED
      expect(selfUpdateComponentByContent(cfg, upstream, project, head, scaffoldSha, reexecEnv)).toEqual([]);
    });

    test('guard branches all short-circuit to []: no self-update component, component not declared, no files to walk', () => {
      const { dir: upstream, sha: head } = upstreamAtHead();
      const project = temporaryRoot();
      write(project, 'cli/update-boilerplate.ts', 'new code\n');
      write(project, 'cli/lib/updater-core.ts', 'new core\n');
      const reexecEnv = fakeEnv({ UPEX_UPDATER_REEXEC: '1' });

      // !cfg.selfUpdateComponent
      expect(selfUpdateComponentByContent({ components: [cliComponent] }, upstream, project, head, scaffoldSha, reexecEnv)).toEqual([]);
      // component not found among cfg.components
      expect(selfUpdateComponentByContent({ components: [], selfUpdateComponent: 'cli' }, upstream, project, head, scaffoldSha, reexecEnv)).toEqual([]);
      // no relPaths: the declared component's path does not exist in the upstream clone
      const missingPathComp: Component = { name: 'cli', type: 'directory', paths: ['does-not-exist'] };
      expect(selfUpdateComponentByContent({ components: [missingPathComp], selfUpdateComponent: 'cli' }, upstream, project, head, scaffoldSha, reexecEnv)).toEqual([]);
    });
  });
});

describe('isRepoOnlyPath', () => {
  const prefixes = ['docs/reports'];

  test('matches the prefix itself', () => {
    expect(isRepoOnlyPath('docs/reports', prefixes)).toBe(true);
  });

  test('matches anything beneath the prefix', () => {
    expect(isRepoOnlyPath('docs/reports/2026-01-01-report.md', prefixes)).toBe(true);
    expect(isRepoOnlyPath('docs/reports/nested/deep.md', prefixes)).toBe(true);
  });

  test('leaves siblings alone', () => {
    // The bug this guards: a naive startsWith would swallow all three.
    expect(isRepoOnlyPath('docs/reportsx/x.md', prefixes)).toBe(false);
    expect(isRepoOnlyPath('docs/reports-archive/x.md', prefixes)).toBe(false);
    expect(isRepoOnlyPath('docs/reportsish.md', prefixes)).toBe(false);
  });

  test('leaves unrelated paths alone', () => {
    expect(isRepoOnlyPath('docs/methodology/kata-fundamentals.md', prefixes)).toBe(false);
    expect(isRepoOnlyPath('.agents/skills/acli/SKILL.md', prefixes)).toBe(false);
  });

  test('does not match a parent of the prefix', () => {
    expect(isRepoOnlyPath('docs', prefixes)).toBe(false);
  });

  test('normalizes backslashes on both sides', () => {
    expect(isRepoOnlyPath('docs\\reports\\x.md', prefixes)).toBe(true);
    expect(isRepoOnlyPath('docs/reports/x.md', ['docs\\reports'])).toBe(true);
  });

  test('tolerates a trailing slash in the configured prefix', () => {
    expect(isRepoOnlyPath('docs/reports/x.md', ['docs/reports/'])).toBe(true);
  });

  test('an empty prefix never matches, so a stray entry cannot blank the sync', () => {
    expect(isRepoOnlyPath('docs/anything.md', [''])).toBe(false);
    expect(isRepoOnlyPath('docs/anything.md', ['/'])).toBe(false);
  });

  test('no prefixes configured means nothing is filtered', () => {
    expect(isRepoOnlyPath('docs/reports/x.md', [])).toBe(false);
  });
});

describe('isRepoOnlyForRun (repo-only prefixes plus patterns)', () => {
  const cfg = { repoOnlyPaths: ['docs/reports'], repoOnlyPatterns: [/^cli\/.*\.test\.ts$/] };

  test('a prefix or a pattern match keeps the path out, whatever the separator', () => {
    expect(isRepoOnlyForRun(cfg, 'docs/reports/x.md')).toBe(true);
    expect(isRepoOnlyForRun(cfg, 'cli/lib/updater-core.test.ts')).toBe(true);
    expect(isRepoOnlyForRun(cfg, 'cli\\lib\\updater-core.test.ts')).toBe(true);
  });

  test('everything else travels, and no pattern configured filters nothing', () => {
    expect(isRepoOnlyForRun(cfg, 'cli/lib/updater-core.ts')).toBe(false);
    expect(isRepoOnlyForRun({ repoOnlyPaths: [] }, 'cli/lib/updater-core.test.ts')).toBe(false);
  });
});

describe('project-local context skills (a consumer\'s `<aspect>-context/` is never synced)', () => {
  test('isProjectLocalSkillPath: any `-context` slug under the skills dir, except the ones upstream owns', () => {
    expect(isProjectLocalSkillPath('.agents/skills/data-context/SKILL.md')).toBe(true);
    expect(isProjectLocalSkillPath('.agents/skills/api-context/references/gotchas.md')).toBe(true);
    expect(isProjectLocalSkillPath('.agents\\skills\\data-context\\SKILL.md')).toBe(true);
    expect(isProjectLocalSkillPath('.agents/skills/iql-context/SKILL.md')).toBe(false);
    expect(isProjectLocalSkillPath('.agents/skills/project-context/SKILL.md')).toBe(false);
    expect(isProjectLocalSkillPath('.agents/skills/sync-ai-context/references/sync.md')).toBe(false);
    expect(isProjectLocalSkillPath('.agents/skills/acli/SKILL.md')).toBe(false);
    // Segment-aware: the suffix binds the SLUG, not a deeper directory or a sibling store.
    expect(isProjectLocalSkillPath('.agents/skills/acli/references/data-context/x.md')).toBe(false);
    expect(isProjectLocalSkillPath('.agents/skills-context/x.md')).toBe(false);
    expect(isProjectLocalSkillPath('tests/data-context/x.ts')).toBe(false);
  });

  test('the upstream set matches the `-context` slugs scripts/lint-skills.ts grandfathers (cli/ is import-closed, so this is the seam)', () => {
    const lint = readFileSync(join(import.meta.dir, '..', '..', 'scripts', 'lint-skills.ts'), 'utf8');
    const m = /const KIND_SUFFIX_EXEMPT = new Set<string>\(\[([^\]]+)\]\)/.exec(lint);
    expect(m).not.toBeNull();
    const exempt = [...m![1].matchAll(/'([^']+)'/g)].map(x => x[1]).filter(slug => slug.endsWith('-context'));
    for (const slug of exempt) { expect(UPSTREAM_CONTEXT_SUFFIX_SKILLS.has(slug)).toBe(true); }
    expect(UPSTREAM_CONTEXT_SUFFIX_SKILLS.has('iql-context')).toBe(true);
  });

  test('the upstream walk skips a same-slug context skill, and a delete upstream never reaches the consumer copy', () => {
    const SKILLS: Component = { name: 'skills', type: 'directory', paths: ['.agents/skills'] };
    const template = temporaryRoot();
    git(template, ['init', '--quiet', '--initial-branch=main']);
    git(template, ['config', 'user.email', 'test@example.com']);
    git(template, ['config', 'user.name', 'test']);
    write(template, '.agents/skills/iql-context/SKILL.md', 'iql v1\n');
    write(template, '.agents/skills/api-context/SKILL.md', 'an example upstream should never ship, but might\n');
    git(template, ['add', '-A']);
    git(template, ['commit', '--quiet', '-m', 'lock']);
    const lock = git(template, ['rev-parse', 'HEAD']).trim();
    git(template, ['rm', '--quiet', '-r', '.agents/skills/api-context']);
    write(template, '.agents/skills/iql-context/SKILL.md', 'iql v2\n');
    git(template, ['add', '-A']);
    git(template, ['commit', '--quiet', '-m', 'head']);

    const local = temporaryRoot();
    write(local, '.agents/skills/iql-context/SKILL.md', 'iql v1\n');
    write(local, '.agents/skills/api-context/SKILL.md', 'the consumer\'s own judgment layer\n');

    const reconciled = reconcileComponentsByContent(template, [SKILLS], local, []);
    expect(reconciled.map(e => e.path)).toEqual(['.agents/skills/iql-context/SKILL.md']);

    const state: SyncStateV6 = { schemaVersion: 6, lastSync: '', templateCommit: lock, cliVersion: '8.1', syncedComponents: [], variableSystemVersion: 1, perComponentCommit: { skills: lock } };
    const delta = computeDelta(template, [SKILLS], state, local, []);
    expect(delta.map(e => e.path)).toEqual(['.agents/skills/iql-context/SKILL.md']);
    expect(delta.some(e => e.classification === 'deleted-upstream')).toBe(false);
  });
});

describe('dropDeprecatedDeletes', () => {
  test('a deprecated file leaves through the cleanup, not the delete prompt; every other entry stays', () => {
    const deprecated = [{ path: '.agents/skills/adapt-framework/SKILL.md' }];
    const entries = [
      { path: '.agents/skills/adapt-framework/SKILL.md', classification: 'deleted-upstream' },
      { path: '.agents/skills/gone/SKILL.md', classification: 'deleted-upstream' },
      { path: '.agents/skills/adapt-framework/SKILL.md', classification: 'locally-diverged' },
    ];
    expect(dropDeprecatedDeletes(entries, deprecated)).toEqual(entries.slice(1));
    expect(dropDeprecatedDeletes(entries, [])).toEqual(entries);
  });
});

describe('collectContextMapBootstrap: context map skills delivered once', () => {
  const skills: Component[] = [{ name: 'skills', type: 'directory', paths: ['.agents/skills'] }];

  function seedTemplate(template: string): void {
    for (const f of ['SKILL.md', 'references/business-data-map.html', 'references/refresh.md']) {
      const full = join(template, '.agents/skills/business-data-context', f);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, 'x');
    }
  }

  test('an absent folder is delivered whole, as new-upstream bootstrap entries', () => {
    const template = temporaryRoot();
    const repo = temporaryRoot();
    seedTemplate(template);
    const entries = collectContextMapBootstrap(skills, template, repo);
    expect(entries.map(e => e.path).sort()).toEqual([
      '.agents/skills/business-data-context/SKILL.md',
      '.agents/skills/business-data-context/references/business-data-map.html',
      '.agents/skills/business-data-context/references/refresh.md',
    ]);
    expect(entries.every(e => e.classification === 'new-upstream' && e.component === 'skills')).toBe(true);
  });

  test('a present folder, even missing files, is the project\'s and gets nothing', () => {
    const template = temporaryRoot();
    const repo = temporaryRoot();
    seedTemplate(template);
    mkdirSync(join(repo, '.agents/skills/business-data-context'), { recursive: true });
    expect(collectContextMapBootstrap(skills, template, repo)).toEqual([]);
    // Still project-local for every overwrite / delete decision.
    expect(isProjectLocalSkillPath('.agents/skills/business-data-context/references/business-data-map.html')).toBe(true);
  });

  test('no component owning the skills dir, or a path already in the delta, delivers nothing twice', () => {
    const template = temporaryRoot();
    const repo = temporaryRoot();
    seedTemplate(template);
    expect(collectContextMapBootstrap([{ name: 'docs', type: 'directory', paths: ['docs'] }], template, repo)).toEqual([]);
    const narrowed: Component[] = [{ name: 'skills', type: 'directory', paths: ['.agents/skills/business-data-context'] }];
    const first = collectContextMapBootstrap(narrowed, template, repo);
    expect(first).toHaveLength(3);
    expect(collectContextMapBootstrap(narrowed, template, repo, first)).toEqual([]);
  });
});

describe('self-update guards (the updater refreshing itself)', () => {
  const cli: Component = { name: 'cli', type: 'directory', paths: ['cli'] };

  function pair(): { template: string, repo: string } {
    const template = temporaryRoot();
    const repo = temporaryRoot();
    write(template, 'cli/update-boilerplate.ts', 'export const v = 2;\n');
    write(template, 'cli/lib/tui.ts', 'export const tui = 2;\n');
    write(template, 'cli/lib/new-module.ts', 'export const fresh = 1;\n');
    write(template, 'cli/lib/tui.test.ts', 'test\n');
    write(repo, 'cli/update-boilerplate.ts', 'export const v = 1;\n');
    write(repo, 'cli/lib/tui.ts', 'export const tui = 1; // project merge\n');
    return { template, repo };
  }

  test('a protected cli path the project has is kept, never in stale; a repo-only one is never copied', () => {
    const { template, repo } = pair();
    const plan = selfUpdatePlan({ bootstrapOnlyPaths: ['cli/lib/tui.ts'], repoOnlyPatterns: [/\.test\.ts$/] }, cli, template, repo);
    expect(plan.keptProtected).toEqual(['cli/lib/tui.ts']);
    expect(plan.stale.sort()).toEqual(['cli/lib/new-module.ts', 'cli/update-boilerplate.ts']);
    expect(plan.selfFiles).not.toContain('cli/lib/tui.test.ts');
  });

  test('a protected path the project lacks is delivered: bootstrap-only means once when missing', () => {
    const { template, repo } = pair();
    rmSync(join(repo, 'cli/lib/tui.ts'));
    const plan = selfUpdatePlan({ bootstrapOnlyPaths: ['cli/lib/tui.ts'] }, cli, template, repo);
    expect(plan.keptProtected).toEqual([]);
    expect(plan.stale).toContain('cli/lib/tui.ts');
    expect(plan.stale).toContain('cli/lib/tui.test.ts');
  });

  test('restore puts overwritten files back and removes the ones the copy created', () => {
    const repo = temporaryRoot();
    const backup = temporaryRoot();
    write(repo, 'cli/update-boilerplate.ts', 'new\n');
    write(backup, 'cli/update-boilerplate.ts', 'old\n');
    write(repo, 'cli/lib/fresh/only.ts', 'created by the copy\n');
    restoreSelfUpdate(['cli/update-boilerplate.ts', 'cli/lib/fresh/only.ts'], backup, repo);
    expect(readFileSync(join(repo, 'cli/update-boilerplate.ts'), 'utf8')).toBe('old\n');
    expect(existsSync(join(repo, 'cli/lib/fresh'))).toBe(false);
  });

  test('the import check passes a loadable entry and names the failure of one that cannot load', () => {
    const repo = temporaryRoot();
    write(repo, 'cli/ok.ts', 'import { yes } from \'./dep.ts\';\nexport const ok = yes;\n');
    write(repo, 'cli/broken.ts', 'import { gone } from \'./dep.ts\';\nexport const ok = gone;\n');
    write(repo, 'cli/dep.ts', 'export const yes = 1;\n');
    expect(selfUpdateImportError(join(repo, 'cli/ok.ts'), repo)).toBeNull();
    expect(selfUpdateImportError(join(repo, 'cli/broken.ts'), repo)).toContain('gone');
  });
});

describe('cleanupBoilerplateCopies (upstream copies that stopped travelling)', () => {
  const comps: Component[] = [{ name: 'cli', type: 'directory', paths: ['cli'] }];
  const lists = { paths: ['cli/fixtures'], patterns: [/^cli\/.*\.test\.ts$/] };

  /** An upstream clone with a cursor commit and a newer HEAD, and a project holding a mix of copies. */
  function scene(): { template: string, repo: string, cursor: string } {
    const template = temporaryRoot();
    git(template, ['init', '-q']);
    write(template, 'cli/old.test.ts', 'v1\n');
    write(template, 'cli/edited.test.ts', 'upstream\n');
    write(template, 'cli/kept.test.ts', 'protected\n');
    write(template, 'cli/tool.ts', 'tool\n');
    write(template, 'cli/tool.test.ts', 'sibling\n');
    write(template, 'cli/fixtures/data.json', '{}\n');
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'cursor']);
    const cursor = git(template, ['rev-parse', 'HEAD']).trim();
    write(template, 'cli/old.test.ts', 'v2\n');
    write(template, 'cli/head.test.ts', 'head\n');
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'head']);

    const repo = temporaryRoot();
    write(repo, 'cli/old.test.ts', 'v1\n'); // the cursor's copy
    write(repo, 'cli/head.test.ts', 'head  \n'); // HEAD's copy, whitespace only
    write(repo, 'cli/edited.test.ts', 'the project changed it\n');
    write(repo, 'cli/own.test.ts', 'the project wrote it\n');
    write(repo, 'cli/kept.test.ts', 'protected\n');
    write(repo, 'cli/tool.ts', 'project merge\n');
    write(repo, 'cli/tool.test.ts', 'sibling\n');
    write(repo, 'cli/fixtures/data.json', '{}\n');
    write(repo, 'cli/lib.ts', 'not boilerplate-only\n');
    return { template, repo, cursor };
  }

  const cfg = { components: comps, bootstrapOnlyPaths: ['cli/kept.test.ts', 'cli/tool.ts'], cleanupRepoOnly: lists };

  test('only unedited upstream copies go, with a backup; edited and protected stay with a reason; the project\'s own is silent', () => {
    const { template, repo, cursor } = scene();
    const r = cleanupBoilerplateCopies(cfg, repo, template, { cli: cursor }, false);
    expect(r.removed).toEqual(['cli/fixtures/data.json', 'cli/head.test.ts', 'cli/old.test.ts']);
    expect(r.kept).toEqual([
      { path: 'cli/edited.test.ts', reason: 'edited' },
      { path: 'cli/kept.test.ts', reason: 'protected' },
      { path: 'cli/tool.test.ts', reason: 'protected' },
    ]);
    for (const p of r.removed) {
      expect(existsSync(join(repo, p))).toBe(false);
      expect(existsSync(join(r.backupDir!, p))).toBe(true);
    }
    for (const p of ['cli/edited.test.ts', 'cli/own.test.ts', 'cli/kept.test.ts', 'cli/tool.test.ts', 'cli/lib.ts']) {
      expect(existsSync(join(repo, p))).toBe(true);
    }
    expect(existsSync(join(repo, 'cli/fixtures'))).toBe(false);
  });

  test('a dry-run lists the same removals and writes nothing', () => {
    const { template, repo, cursor } = scene();
    const r = cleanupBoilerplateCopies(cfg, repo, template, { cli: cursor }, true);
    expect(r.removed).toEqual(['cli/fixtures/data.json', 'cli/head.test.ts', 'cli/old.test.ts']);
    expect(r.backupDir).toBeNull();
    expect(existsSync(join(repo, 'cli/old.test.ts'))).toBe(true);
  });

  test('a boilerplate-only file a kept file imports stays with it, so no kept test loses its fixture', () => {
    const template = temporaryRoot();
    git(template, ['init', '-q']);
    write(template, 'cli/fixtures/helper.ts', 'export const h = 1;\n');
    write(template, 'cli/fixtures/unused.ts', 'export const u = 1;\n');
    write(template, 'cli/uses.test.ts', 'upstream\n');
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'cursor']);
    const cursor = git(template, ['rev-parse', 'HEAD']).trim();
    const repo = temporaryRoot();
    write(repo, 'cli/fixtures/helper.ts', 'export const h = 1;\n');
    write(repo, 'cli/fixtures/unused.ts', 'export const u = 1;\n');
    write(repo, 'cli/uses.test.ts', 'import { h } from \'./fixtures/helper.ts\';\nexport const probe = h;\n');
    const r = cleanupBoilerplateCopies({ components: comps, bootstrapOnlyPaths: [], cleanupRepoOnly: lists }, repo, template, { cli: cursor }, false);
    expect(r.removed).toEqual(['cli/fixtures/unused.ts']);
    expect(r.kept).toEqual([
      { path: 'cli/uses.test.ts', reason: 'edited' },
      { path: 'cli/fixtures/helper.ts', reason: 'imported', by: 'cli/uses.test.ts' },
    ]);
    expect(existsSync(join(repo, 'cli/fixtures/helper.ts'))).toBe(true);
  });

  test('fail closed: a cursor the clone lacks proves nothing, and no lists means no cleanup', () => {
    const { template: full, repo } = scene();
    const template = join(temporaryRoot(), 'shallow');
    git(full, ['clone', '-q', '--depth', '1', `file://${full}`, template]);
    const r = cleanupBoilerplateCopies(cfg, repo, template, { cli: 'deadbeefdeadbeef' }, false);
    expect(r.removed).toEqual(['cli/fixtures/data.json', 'cli/head.test.ts']);
    expect(r.kept).toContainEqual({ path: 'cli/old.test.ts', reason: 'unverified' });
    expect(r.kept).toContainEqual({ path: 'cli/own.test.ts', reason: 'unverified' });
    expect(cleanupBoilerplateCopies({ ...cfg, cleanupRepoOnly: undefined }, repo, template, {}, false)).toEqual({ removed: [], kept: [], backupDir: null });
  });

  test('a first run has no cursor: a copy byte-equal to any version in upstream history goes, anything else stays unverified', () => {
    const { template, repo } = scene();
    const r = cleanupBoilerplateCopies(cfg, repo, template, {}, false);
    expect(r.removed).toEqual(['cli/fixtures/data.json', 'cli/head.test.ts', 'cli/old.test.ts']);
    expect(r.kept).toContainEqual({ path: 'cli/edited.test.ts', reason: 'unverified' });
    expect(r.kept).toContainEqual({ path: 'cli/own.test.ts', reason: 'unverified' });
    expect(existsSync(join(repo, 'cli/edited.test.ts'))).toBe(true);
    expect(existsSync(join(repo, 'cli/own.test.ts'))).toBe(true);
    expect(existsSync(join(r.backupDir!, 'cli/old.test.ts'))).toBe(true);
  });

  test('a first run reads a name holding [ ] ? * literally: a project file is never matched to another path\'s history', () => {
    const { template, repo } = scene();
    const wild = ['cli/[o]ld.test.ts', 'cli/?ld.test.ts', 'cli/*.test.ts'];
    for (const name of wild) { write(repo, name, 'v1\n'); }
    const r = cleanupBoilerplateCopies(cfg, repo, template, {}, false);
    for (const name of wild) {
      expect(r.removed).not.toContain(name);
      expect(r.kept).toContainEqual({ path: name, reason: 'unverified' });
      expect(existsSync(join(repo, name))).toBe(true);
    }
    expect(r.removed).toContain('cli/old.test.ts');
  });

  test('upstream history is read per literal path: a wildcard name gets no blobs of the path it would glob', () => {
    const { template } = scene();
    expect([...(upstreamBlobHistory(template, 'HEAD', ['cli/[o]ld.test.ts', 'cli/?ld.test.ts'])?.keys() ?? [])]).toEqual([]);
    expect(upstreamBlobHistory(template, 'HEAD', ['cli/old.test.ts'])?.get('cli/old.test.ts')?.size).toBe(2);
  });

  test('an import spelled .js that names a .ts fixture keeps that fixture', () => {
    const template = temporaryRoot();
    git(template, ['init', '-q']);
    write(template, 'cli/fixtures/helper.ts', 'export const h = 1;\n');
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'cursor']);
    const cursor = git(template, ['rev-parse', 'HEAD']).trim();
    const repo = temporaryRoot();
    write(repo, 'cli/fixtures/helper.ts', 'export const h = 1;\n');
    write(repo, 'cli/uses.test.ts', 'import { h } from \'./fixtures/helper.js\';\nexport const probe = h;\n');
    const r = cleanupBoilerplateCopies({ components: comps, bootstrapOnlyPaths: [], cleanupRepoOnly: lists }, repo, template, { cli: cursor }, false);
    expect(r.removed).toEqual([]);
    expect(r.kept).toContainEqual({ path: 'cli/fixtures/helper.ts', reason: 'imported', by: 'cli/uses.test.ts' });
  });
});

describe('repairParentOverwrites (a self-update parent older than selfUpdatePlan)', () => {
  const cli: Component = { name: 'cli', type: 'directory', paths: ['cli'] };
  const cfg = { bootstrapOnlyPaths: ['cli/lib/manifest.ts'] };

  /** The state the re-exec child finds: the old parent copied upstream over a protected file, backup in .backups/. */
  function overwritten(projectCopy: string): { template: string, repo: string } {
    const template = temporaryRoot();
    const repo = temporaryRoot();
    write(template, 'cli/lib/manifest.ts', 'export const v = \'upstream\';\nexport const added = 1;\n');
    write(template, 'cli/lib/tui.ts', 'export const tui = 2;\n');
    write(repo, 'cli/lib/manifest.ts', 'export const v = \'upstream\';\nexport const added = 1;\n');
    write(repo, 'cli/lib/tui.ts', 'export const tui = 2;\n');
    write(repo, '.backups/update-2026-01-01T00-00-00-000Z-1/cli/lib/manifest.ts', 'stale\n');
    write(repo, '.backups/update-2026-01-02T00-00-00-000Z-2/cli/lib/manifest.ts', projectCopy);
    write(repo, '.backups/update-2026-01-02T00-00-00-000Z-2/cli/lib/tui.ts', 'export const tui = 1;\n');
    return { template, repo };
  }

  test('the protected copy comes back from the newest backup; an unprotected one stays refreshed', () => {
    const { template, repo } = overwritten('export const v = \'project\';\nexport const added = 1;\n');
    write(repo, 'cli/entry.ts', 'import { added } from \'./lib/manifest.ts\';\nexport const probe = added;\n');
    const r = repairParentOverwrites(cfg, cli, template, repo, ['cli/lib/manifest.ts', 'cli/lib/tui.ts', 'cli/missing.ts'], join(repo, 'cli/entry.ts'));
    expect(r.restored).toEqual(['cli/lib/manifest.ts']);
    expect(r.unloadable).toEqual([]);
    expect(readFileSync(join(repo, 'cli/lib/manifest.ts'), 'utf8')).toContain('project');
    expect(readFileSync(join(repo, 'cli/lib/tui.ts'), 'utf8')).toBe('export const tui = 2;\n');
  });

  test('a protected copy the new updater cannot load stays upstream\'s and is reported unloadable', () => {
    const { template, repo } = overwritten('export const v = \'project\';\n');
    write(repo, 'cli/entry.ts', 'import { added } from \'./lib/manifest.ts\';\nexport const probe = added;\n');
    const r = repairParentOverwrites(cfg, cli, template, repo, ['cli/lib/manifest.ts'], join(repo, 'cli/entry.ts'));
    expect(r).toMatchObject({ restored: [], unloadable: ['cli/lib/manifest.ts'] });
    expect(readFileSync(join(repo, 'cli/lib/manifest.ts'), 'utf8')).toContain('upstream');
  });

  test('nothing to repair: a path the parent did not write, a local copy that is not upstream\'s, or no backup', () => {
    const { template, repo } = overwritten('export const v = \'project\';\nexport const added = 1;\n');
    const entry = join(repo, 'cli/lib/tui.ts');
    expect(repairParentOverwrites(cfg, cli, template, repo, [], entry).restored).toEqual([]);
    write(repo, 'cli/lib/manifest.ts', 'export const v = \'merged by hand\';\nexport const added = 1;\n');
    expect(repairParentOverwrites(cfg, cli, template, repo, ['cli/lib/manifest.ts'], entry).restored).toEqual([]);
    rmSync(join(repo, '.backups'), { recursive: true });
    expect(repairParentOverwrites(cfg, cli, template, repo, ['cli/lib/manifest.ts'], entry)).toEqual({ restored: [], unloadable: [], backupDir: null });
  });
});

describe('restoreParentOverwrittenEdits (an older parent replaced a project-edited boilerplate-only file)', () => {
  const comps: Component[] = [{ name: 'cli', type: 'directory', paths: ['cli'] }];
  const cfg = { components: comps, cleanupRepoOnly: { paths: ['cli/fixtures'], patterns: [/^cli\/.*\.test\.ts$/] } };

  test('the project\'s edit comes back; upstream\'s copy at HEAD or at the cursor, or a file the parent created, stays for the cleanup', () => {
    const template = temporaryRoot();
    git(template, ['init', '-q']);
    write(template, 'cli/edited.test.ts', 'v1\n');
    write(template, 'cli/old.test.ts', 'v1\n');
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'cursor']);
    const cursor = git(template, ['rev-parse', 'HEAD']).trim();
    for (const f of ['cli/edited.test.ts', 'cli/old.test.ts', 'cli/created.test.ts', 'cli/tool.ts']) { write(template, f, 'v2\n'); }
    git(template, ['add', '-A']);
    git(template, ['-c', 'user.email=t@x.invalid', '-c', 'user.name=t', 'commit', '-qm', 'head']);

    const repo = temporaryRoot();
    for (const f of ['cli/edited.test.ts', 'cli/old.test.ts', 'cli/created.test.ts', 'cli/tool.ts']) { write(repo, f, 'v2\n'); }
    const backup = '.backups/update-2026-01-02T00-00-00-000Z-2';
    write(repo, `${backup}/cli/edited.test.ts`, 'v1 plus the project\'s edit\n');
    write(repo, `${backup}/cli/old.test.ts`, 'v1  \n');
    write(repo, `${backup}/cli/tool.ts`, 'the project tool\n');

    const owned = ['cli/edited.test.ts', 'cli/old.test.ts', 'cli/created.test.ts', 'cli/tool.ts'];
    expect(restoreParentOverwrittenEdits(cfg, template, repo, owned, { cli: cursor })).toEqual(['cli/edited.test.ts']);
    expect(readFileSync(join(repo, 'cli/edited.test.ts'), 'utf8')).toContain('the project\'s edit');
    expect(readFileSync(join(repo, 'cli/old.test.ts'), 'utf8')).toBe('v2\n');
    expect(readFileSync(join(repo, 'cli/tool.ts'), 'utf8')).toBe('v2\n');
    // Then the cleanup keeps the restored copy and removes the rest.
    const r = cleanupBoilerplateCopies({ ...cfg, bootstrapOnlyPaths: [] }, repo, template, { cli: cursor }, true);
    expect(r.kept).toContainEqual({ path: 'cli/edited.test.ts', reason: 'edited' });
    expect(r.removed).toEqual(['cli/created.test.ts', 'cli/old.test.ts']);
    expect(restoreParentOverwrittenEdits({ ...cfg, cleanupRepoOnly: undefined }, template, repo, owned, { cli: cursor })).toEqual([]);
  });
});
