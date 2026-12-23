#!/usr/bin/env bun
/**
 * @fileoverview UPEX QA Boilerplate Updater v8 — thin wrapper.
 *
 * Drives the 5-phase delta sync via `runUpdate` in `./lib/updater-core.ts`.
 * Repo-specific concerns (QA component registry, skills sub-command,
 * rollback flag, the KATA manifest hook) live here; everything else lives in core.
 */

import type { CompatibilityCheck } from './lib/agent-compatibility.ts';
import type { UpdaterUi } from './lib/ui/updater-run.ts';
import type { ProtectedWatchEntry } from './lib/updater-drift';
import type { HarnessMigrationResult } from './lib/updater-harness-migration.ts';
import type { GateResult, HeldBackComponent, InstructionRowInput, ParityFinding, ParityReport } from './lib/updater-parity';
import type { PbiCacheFact } from './lib/updater-pbi';
import type { Component, DeprecatedFile, ReportSink, RunSummary, UpdaterConfig } from './lib/updater-types';
import type { PreflightCheck, PreflightResult } from './preflight.ts';
import { execSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';

import * as os from 'node:os';
import * as path from 'node:path';
import pc from 'picocolors';
import { checkAgentCompatibility, repairAgentSurfaces, SHADOWING_COMMANDS_BACKUP_DIR, SKILLS_ALIAS_DEFERRED_MARKER } from './lib/agent-compatibility.ts';
import { applyInsertions, changedDefaults, describeChangedDefault, isMaintainerCopy, isSchemaOwner, planInsertions, projectDelta, SCHEMA_FILE, SCHEMA_SOURCE } from './lib/agents-schema.ts';
import { BOILERPLATE_TEST_PATHS, BOILERPLATE_TEST_PATTERNS } from './lib/boilerplate-only.ts';
import { unusedCapabilityPaths } from './lib/capability-selection.ts';
import { applyEddWorkflowPlan, EDD_WORKFLOW_FILES, eddWorkflowFindings, planEddWorkflowRefresh, readEddWorkflowVersions } from './lib/edd-workflow-versions.ts';
import { declaredHarnesses, isUnderAny, unusedHarnessPaths } from './lib/harness-selection.ts';
import * as tui from './lib/tui';
import { startUpdaterUi } from './lib/ui/updater-run.ts';
import {
  buildPairedDiff,
  cleanupTempDir,
  createBackupDir,
  isLocalTemplateSource,
  LAST_APPLY_FILE,
  readSyncState,
  runUpdate,
  shallowCloneTemplate,
  suggestCommitMessage,
  UPDATER_UPSTREAM_DIR_ENV,
} from './lib/updater-core';
import { DOCTRINE_FILE, runDoctrineLedger } from './lib/updater-doctrine';
import { detectProtectedDrift, mergeProtectedWatchlist, persistMarkers, readProjectProtectedPaths, splitFirstProjectAdvice } from './lib/updater-drift';
import {
  applyHarnessMigration,
  describeHarnessMigration,
  HARNESS_MIGRATION_RESULT_ENV,
  harnessMigrationTouchedPaths,
  MIGRATION_BACKUP_DIR,
  planHarnessMigration,
  readHarnessMigrationResultFromEnv,
} from './lib/updater-harness-migration.ts';
import { groupIgnoreLines } from './lib/updater-ignore';
import {
  deliverProjectInstructions,
  INSTRUCTIONS_COMPONENT,
  INSTRUCTIONS_DIR,
  LEGACY_PROJECT_INSTRUCTIONS,
  moveLegacyProjectInstructions,
  PROJECT_INSTRUCTIONS,
  PROJECT_INSTRUCTIONS_TEMPLATE,
  RETIRED_SECTION_FILES,
  runLegacyMigrationCheck,
} from './lib/updater-instructions';
import {
  ABORTED_OUTRO,
  archivedSkillsToReport,
  collectParityFindings,
  PARITY_PROMPT_PATH,
  persistArchivedSkillMarkers,
  prerequisiteArbiterPasses,
  prerequisiteFor,
  renderParityReport,
  RESOLVED_BY_APPLY_MARK,
  resolvedByApply,
  runVerdict,
  selfUpdateBlockedFindings,
} from './lib/updater-parity';
import { makePbiCacheMigrationHook } from './lib/updater-pbi';
import { CLAUDE_SETTINGS_FILE, formatHookCommand, mergeHookGroups, mergePermissionLists, readDeclinedDenies, readDeclinedHooks } from './lib/updater-settings';
import { runSkillsUpdate, SKILLS_UPDATE_OPT_OUT_ENV, SKILLS_UPDATE_OPT_OUT_FLAG } from './lib/user-skills-update.ts';
import { parseDotEnvExampleKeys, requiredNow, VAR_MANIFEST } from './lib/variables-manifest.ts';
import { checkoutRoots } from './lib/worktree.ts';
import { plainMsg, runUpPreflight } from './preflight.ts';

// --- CONFIGURATION ---
// Not tied to the lock schema (`schemaVersion: 7` stays): it stamps the lock's
// `cliVersion` and the ignore-file sentinel header, which is matched by prefix.
const CLI_VERSION = '8.5';
// `UPEX_TEMPLATE_REPO` points the updater at another source: a fork, or a LOCAL
// clone (absolute path / file:// URL, cloned with plain git, no gh session) to
// exercise an unpublished boilerplate branch against a consumer repo.
const TEMPLATE_REPO = process.env.UPEX_TEMPLATE_REPO || 'upex-galaxy/agentic-qa-boilerplate';
// One clone directory per process. A fixed name was shared by every `bun sync`
// on the machine, and each clone wipes its destination first, so two concurrent
// runs (two worktrees, two test processes) deleted each other's clone and one
// died with CLONE_FAILED. The pid is unique among live processes. The
// self-update children never rely on sharing it: the --dry-run preview gets the
// parent's clone through UPDATER_UPSTREAM_DIR_ENV, the real re-exec clones its
// own. A pid is practically never reused, so a run that ends without cleaning
// would leave its clone forever: the entry point removes TEMP_DIR on every
// process exit, and sweeps the dirs of dead runs at start (SIGKILL included).
export const TEMP_DIR = path.join(os.tmpdir(), `kata-boilerplate-update-${process.pid}`);

/** True while the process exists (EPERM: it exists and belongs to someone else). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  }
  catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Remove the clone dirs (`kata-boilerplate-update-<pid>`) whose run is gone:
 * what a killed or crashed `bun sync` leaves, since no exit handler survives a
 * SIGKILL. A live run's dir, this run's own and any other name are kept.
 * Never throws; returns the names removed.
 */
export function sweepStaleCloneDirs(tmp: string = os.tmpdir()): string[] {
  let names: string[];
  try { names = fs.readdirSync(tmp); }
  catch { return []; }
  const removed: string[] = [];
  for (const name of names) {
    const pid = Number(/^kata-boilerplate-update-(\d+)$/.exec(name)?.[1]);
    if (!pid || pid === process.pid || pidAlive(pid)) { continue; }
    try {
      fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
      removed.push(name);
    }
    catch { /* another sweep got there first, or no permission: leave it */ }
  }
  return removed;
}
// Where the upstream clone sits while the afterApply hooks read it: our own
// temp dir, or the clone a parent process handed down for the --dry-run
// preview of a pending self-update (see UPDATER_UPSTREAM_DIR_ENV).
const UPSTREAM_DIR = process.env[UPDATER_UPSTREAM_DIR_ENV] || TEMP_DIR;
const VERSION_FILE = '.template/boilerplate.lock.json';
/** Post-apply gates: each gets this long, then it is skipped with a note. */
const GATE_TIMEOUT_MS = 120_000;
/**
 * Scripts run as gates when `package.json` defines them (a missing one is
 * skipped). `skills:check` is here because a release can ship a skill and the
 * vocabulary hunk that makes it lintable in two different files: when the
 * second one is protected, only this gate sees the half-delivered pair (see
 * `PATH_PREREQUISITES` in `./lib/updater-parity.ts`).
 */
export const GATE_SCRIPTS = ['types:check', 'lint:check', 'kata:manifest:check', 'skills:check'] as const;

const TOOLING_FILES = ['.editorconfig', '.prettierrc', '.gitattributes', 'tsconfig.base.json', 'eslint.config.base.js', 'kata-eslint-plugin.js', '.oxlintrc.base.json', 'bunfig.toml'];
// The SYNCED half of the variables module. A file-list, not a directory:
// `config/variables.ts` (watchlisted) and `config/validateTestEnv.ts` are
// project-owned - the whole point of the split is that they are NOT synced.
const CONFIG_CORE_FILES = ['variables.core.ts'];
// `.agents/README.md` plus the GENERATED schema. The schema is plainly SYNCED
// — never bootstrapOnly — because it is upstream's template, not the project's
// identity: a project must receive each release's copy or the diff compares it
// against a template frozen at scaffold time and reports nothing to do.
const AGENTS_DOCS_FILES = ['README.md', 'project.schema.yaml'];
const ENV_TEMPLATE_FILES = ['.env.example'];
// The gitignored files a Claude Code or Codex-managed worktree copies in.
const WORKTREE_INCLUDE_FILES = ['.worktreeinclude'];
// Orca's committed repo hooks: provision a new worktree, audit it before removal.
const ORCA_CONFIG_FILES = ['orca.yaml'];
// Project-owned Oxlint overrides (`extends` the synced `.oxlintrc.base.json`): delivered once when
// missing, so a project that syncs into Oxlint receives a config that `agents:compat:check` accepts.
const OXLINT_CONFIG_FILES = ['.oxlintrc.json'];
// The playwright-cli launch defaults (in memory, headless; ADR-0008). Delivered
// ONCE when missing, then project-owned: a project may tune the viewport,
// timeouts or test-id attribute. A copy that still carries the old shared
// on-disk profile gets an informational parity row instead of an overwrite
// (`legacyPlaywrightProfileKeys` in cli/lib/updater-parity.ts).
const PLAYWRIGHT_CLI_CONFIG_FILES = ['cli.config.json'];
// The varlock env schema, in two halves like `config/variables{.core,}.ts`:
// `.env.core.schema` is GENERATED from cli/lib/variables-manifest.ts by
// `bun run vars:schema` and plainly synced; `.env.schema` imports it, carries
// the root decorators and the project's own variables, and is delivered ONCE
// (PROTECTED_WATCHLIST below folds it into bootstrapOnlyPaths). Neither file
// holds a value. `env-template` stays alongside until `.env.example` retires.
const ENV_SCHEMA_FILES = ['.env.schema', '.env.core.schema'];
// `.claude/settings.json` holds the project's permission allow/deny lists and
// the hook wiring. Component `agent-root-config` delivers it ONCE (bootstrapOnly:
// a project without the file gets upstream's copy, exactly like `.codex/`); once
// present it sits on PROTECTED_WATCHLIST (never overwritten; the parity report
// shows its section diff, and the compatibility check still catches a stale
// hook command).
// `.codex/` is bootstrapOnly: `config.toml` is the Codex MCP registry (the pair of
// `.mcp.json` / `opencode.jsonc`, both on the protected watchlist) and ships ONCE.
// The hook adapter carries no project state and keeps flowing.
const CODEX_FRAMEWORK_FILES = ['hooks.json'];
const PI_ADAPTER_FILES = ['agentic-qa.js'];
const PI_CONFIG_FILES = ['mcp.json'];
const ANTIGRAVITY_ADAPTER_FILES = ['hooks.json'];
const ANTIGRAVITY_CONFIG_FILES = ['mcp_config.json'];
const COPILOT_ADAPTER_FILES = ['agentic-qa.json'];
const COPILOT_CONFIG_FILES = ['mcp.json'];
export { EDD_WORKFLOW_FILES };
const CLAUDE_ROOT_CONFIG_FILES = ['settings.json'];
// The framework helpers under `tests/utils/`: pure logic every project runs as
// is (outcome classes, the known-defect marker, the Xray JSON body) plus their
// tests. A file-list, not the directory: `decorators.ts` and `jiraSync.ts` sit
// beside them on PROTECTED_WATCHLIST, and every other helper there is the
// project's own. Without this component a synced skill cites files that never
// arrive, and `skills:check` refuses the sync's own commit.
const TESTS_UTILS_FILES = ['testOutcomes.ts', 'testOutcomes.test.ts', 'knownDefect.ts', 'xrayResults.ts', 'xrayResults.test.ts'];

// `docs/` is the human documentation site. The boilerplate owns ONLY its
// shipped half: `docs/core/**` (the pages), `docs/assets/**` (shared css/js and
// diagrams), the portal `docs/index.html`, `docs/README.md` and the
// `docs/.gitignore` that keeps the generated `manifest.json` out of git. Every
// other path under `docs/` is project-owned: the sync never writes it, and an
// uncommitted page there never trips the dirty-tree guard.
//
// DOCS_LEGACY_PATHS are the Markdown pages and folders the relaunch retired.
// They stay in the component's paths only so their upstream DELETION still
// reaches a project that synced them earlier (classified `deleted-upstream`,
// offered, never forced). Nothing upstream lives there any more.
const DOCS_SHIPPED_PATHS = ['docs/core', 'docs/assets', 'docs/index.html', 'docs/README.md', 'docs/.gitignore'];
const DOCS_LEGACY_PATHS = [
  'docs/onboarding.html',
  'docs/agentic-quality-engineering.md',
  'docs/ai-personality.md',
  'docs/architectures',
  'docs/methodology',
  'docs/mcp',
  'docs/setup',
  'docs/testing',
  'docs/workflows',
];

/** Canonical cross-harness skill source. Claude consumes it through an alias. */
const SKILLS_CANONICAL_DIR = '.agents/skills';

// Generated surfaces: the sync never delivers, overwrites, or reports these, and
// the afterApply hooks rebuild them from their sources on every run.
//  - CLAUDE.md: upstream ships none, because Claude Code reads AGENTS.md
//    natively. A project's own CLAUDE.md is never delivered, overwritten or
//    reported; the retired one-line `@AGENTS.md` shim is deleted by the compat
//    repair (`removeRetiredClaudeShim`) after every sync.
//  - .agents/skills/REGISTRY.md: built by `bun run skills:registry` from the
//    repo's own installed skill set, including local community skills.
// `.claude/skills` (alias) is gitignored and never in upstream, so it needs no
// entry. Upstream ships no command files: the retired alias wrappers are
// removed through `deprecatedFiles` (RETIRED_COMMAND_WRAPPERS).
const GENERATED_PATHS = ['CLAUDE.md', `${SKILLS_CANONICAL_DIR}/REGISTRY.md`];

// The command-alias layer is retired: a skill is invoked by its own name plus a
// mode (`/project-context data` on Claude Code, `/skill:project-context data` on Pi, in prose on OpenCode and Codex).
// These are the files upstream generated for it. `cleanupDeprecated` removes
// them without a backup, which is right for wrappers that carried no workflow
// (the compat contract rejected any body). A command the PROJECT
// declared is not here and stays; one that carries a skill's name is moved
// aside by the compat hook instead (`removeShadowingCommands`).
const RETIRED_ALIAS_NAMES = [
  'adapt-framework',
  'break-down-tests',
  'business-api-map',
  'business-data-map',
  'business-feature-map',
  'fix-traceability',
  'jira-components',
  'jira-instance-migration',
  'master-test-plan',
  'sync-ai-memory',
];
const RETIRED_ALIAS_REASON = 'command aliases retired: invoke the skill by name plus its mode (AGENTS.md, section 5)';
export const RETIRED_COMMAND_WRAPPERS: DeprecatedFile[] = [
  { path: '.agents/compatibility/command-aliases.json', component: 'agent-compatibility', reason: RETIRED_ALIAS_REASON, deprecatedSince: '8.5' },
  ...['.claude/commands', '.opencode/commands'].flatMap(dir => RETIRED_ALIAS_NAMES.map(name => ({
    path: `${dir}/${name}.md`,
    component: 'commands',
    reason: RETIRED_ALIAS_REASON,
    deprecatedSince: '8.5',
  }))),
];

// Skills renamed or retired upstream: a renamed skill's new folder arrives
// through the `skills` component, the old one leaves here. `cleanupDeprecated`
// also removes the folders it empties, because a skill folder with no SKILL.md
// fails skills:check.
const RENAMED_SKILL_REASON = 'skill renamed to test-framework-adaptation (same workflow, new name)';
const RETIRED_ORCHESTRATION_REASON = 'skill renamed to the user-level agent-orchestration (bun setup installs it); orca-orchestration keeps only its SKILL.md stub, and the repo parts live in agentic-qa-core/references/fleet-*.md';
const RETIRED_SYNC_REASON = 'skill retired: bun run docs:check gates the skill router and quoted scripts; framework-development and test-framework-adaptation close the docs';
export const RETIRED_SKILL_FILES: DeprecatedFile[] = [
  ...[
    '.agents/skills/adapt-framework/SKILL.md',
    '.agents/skills/adapt-framework/references/adaptation-workflow.md',
  ].map(path => ({ path, component: 'skills', reason: RENAMED_SKILL_REASON, deprecatedSince: '8.5' })),
  ...[
    '.agents/skills/sync-ai-context/SKILL.md',
    '.agents/skills/sync-ai-context/references/sync.md',
  ].map(path => ({ path, component: 'skills', reason: RETIRED_SYNC_REASON, deprecatedSince: '8.5' })),
];

// Backed up first: `cleanupDeprecated` deletes a retired file even when the project edited it.
export const RETIRED_ORCHESTRATION_FILES: DeprecatedFile[] = [
  'evals/evals.json',
  'references/automations.md',
  'references/brief-template.md',
  'references/channel-discipline.md',
  'references/claims-protocol.md',
  'references/coordinator-playbook.md',
  'references/gotchas.md',
  'references/html-surfaces.md',
  'references/launch-seam.md',
  'references/orca-machine-setup.md',
  'references/provisioning.md',
  'references/session-identity.md',
  'references/standby-report-contract.md',
  'references/topologies.md',
  'references/worker-contract.md',
  'templates/COMMON.md',
  'templates/launch.txt',
  'templates/roster.md',
  'templates/run.md',
  'templates/W-brief.md',
].map(rel => ({ path: `.agents/skills/orca-orchestration/${rel}`, component: 'skills', reason: RETIRED_ORCHESTRATION_REASON, deprecatedSince: '2026-11-18', backup: true }));

// The instruction sections once carried a number (`80-git.md`): the renamed
// files arrive through the `instructions` component, the numbered copies leave
// here, each saved to `.backups/` first because a project may have kept a merge
// in one (`updater.protected_paths`).
export const DEPRECATED_FILES: DeprecatedFile[] = [...RETIRED_COMMAND_WRAPPERS, ...RETIRED_SKILL_FILES, ...RETIRED_ORCHESTRATION_FILES, ...RETIRED_SECTION_FILES];

export const COMPONENTS: Component[] = [
  // `skills` stays its own component (not folded into `agent-compatibility` as
  // upstream dev does): `bun sync skills --skill a,b` narrows it by subdirectory.
  { name: 'skills', type: 'directory', paths: [SKILLS_CANONICAL_DIR] },
  // The progressive-disclosure sections behind the AGENTS.md ROUTER. Synced
  // like a skill (overwrite, `.backups/` copy, an "overwritten edit" row,
  // `updater.protected_paths` to keep a merge), EXCEPT `agent-project.md`: that one
  // is the project's own (excludePaths below) and arrives once, written from
  // the generic `agent-project.md.template` this component ships
  // (`deliverProjectInstructions`, afterApply).
  { name: INSTRUCTIONS_COMPONENT, type: 'directory', paths: [INSTRUCTIONS_DIR] },
  // One source, every harness: the hook emitter and the OpenCode hook
  // adapter. `.claude/skills` is NOT here: it is the generated alias, rebuilt
  // by the afterApply compatibility hook. The `commands` component (the alias
  // wrappers) is retired; a lock that still carries its cursor is harmless,
  // because every walk iterates this list, never the lock's keys.
  { name: 'agent-compatibility', type: 'directory', paths: ['.agents/hooks', '.opencode/plugins'] },
  // The Pi adapter alone, never `.pi/extensions`: a project's own extensions
  // and Pi's runtime state live beside it.
  { name: 'pi-adapter', type: 'file-list', paths: ['.pi/extensions'], files: PI_ADAPTER_FILES },
  // Delivered once when missing, then project-owned (watchlist): a project that
  // declares Pi later has no other way to receive its registry.
  { name: 'pi-config', type: 'file-list', paths: ['.pi'], files: PI_CONFIG_FILES, bootstrapOnly: true },
  // The Antigravity adapter alone, never `.agents` as a directory: skills,
  // project.yaml and the rest of the folder are other components'. Its MCP
  // registry follows the Pi one: delivered once when missing, then project-owned.
  { name: 'antigravity-adapter', type: 'file-list', paths: ['.agents'], files: ANTIGRAVITY_ADAPTER_FILES },
  { name: 'antigravity-config', type: 'file-list', paths: ['.agents'], files: ANTIGRAVITY_CONFIG_FILES, bootstrapOnly: true },
  // The Copilot adapter alone, never `.github/hooks` as a directory: a project's
  // own hook files and its workflows live beside it. The MCP registry follows
  // the Pi one: delivered once when missing, then project-owned.
  { name: 'copilot-adapter', type: 'file-list', paths: ['.github/hooks'], files: COPILOT_ADAPTER_FILES },
  { name: 'copilot-config', type: 'file-list', paths: ['.github'], files: COPILOT_CONFIG_FILES, bootstrapOnly: true },
  { name: 'codex-config', type: 'directory', paths: ['.codex'], bootstrapOnly: true, frameworkFiles: CODEX_FRAMEWORK_FILES },
  // Delivered once when missing, then project-owned (watchlist). A file-list on
  // the `.claude` root: `.claude/commands` is the project's own (never synced),
  // `.claude/skills` is the generated alias. `.mcp.json` and `opencode.jsonc` left this component
  // in 8.2: they are project MCP registries, watchlisted and never synced.
  { name: 'agent-root-config', type: 'file-list', paths: ['.claude'], files: CLAUDE_ROOT_CONFIG_FILES, bootstrapOnly: true },
  { name: 'scripts', type: 'directory', paths: ['scripts'] },
  { name: 'docs', type: 'directory', paths: [...DOCS_SHIPPED_PATHS, ...DOCS_LEGACY_PATHS] },
  { name: 'cli', type: 'directory', paths: ['cli'] },
  // Opt-in testing capabilities (`capabilities:` in `.agents/project.yaml`): one folder each plus the
  // shared `_contract`. Nothing undeclared is delivered, watched or reported (repoOnlyPaths below).
  { name: 'capabilities', type: 'directory', paths: ['capabilities'] },
  { name: 'vscode', type: 'directory', paths: ['.vscode'] },
  // `.husky/pre-commit`, `.husky/pre-push` and `.husky/commit-msg` are on
  // PROTECTED_WATCHLIST (the project's gates and their ordering live there): delivered once when missing,
  // never overwritten. Everything else under `.husky/` keeps syncing — which is
  // exactly how `framework-gates.sh` reaches a project scaffolded earlier: the
  // gates upstream owns sit in that synced file, and each hook sources it.
  { name: 'husky', type: 'directory', paths: ['.husky'] },
  { name: 'agents-docs', type: 'file-list', paths: ['.agents'], files: AGENTS_DOCS_FILES },
  { name: 'tooling', type: 'file-list', paths: ['.'], files: TOOLING_FILES },
  { name: 'config-core', type: 'file-list', paths: ['config'], files: CONFIG_CORE_FILES },
  { name: 'tests-utils', type: 'file-list', paths: ['tests/utils'], files: TESTS_UTILS_FILES },
  // `.env.example` carries NO secrets (placeholder values only) and fast-forwards
  // safely. Shipping it is the prerequisite for env-var drift detection — the
  // afterApply hook can only diff against an `.env.example` we have shipped.
  { name: 'env-template', type: 'file-list', paths: ['.'], files: ENV_TEMPLATE_FILES },
  { name: 'env-schema', type: 'file-list', paths: ['.'], files: ENV_SCHEMA_FILES },
  // Delivered once when missing, then project-owned: a project appends its own
  // gitignored inputs, and a later sync must not drop them. Without it a
  // Codex-managed worktree starts with no `.env`, and every MCP loader in
  // `.codex/config.toml` with it.
  { name: 'worktree-include', type: 'file-list', paths: ['.'], files: WORKTREE_INCLUDE_FILES, bootstrapOnly: true },
  { name: 'orca-config', type: 'file-list', paths: ['.'], files: ORCA_CONFIG_FILES, bootstrapOnly: true },
  { name: 'oxlint-config', type: 'file-list', paths: ['.'], files: OXLINT_CONFIG_FILES, bootstrapOnly: true },
  { name: 'playwright-cli-config', type: 'file-list', paths: ['.playwright'], files: PLAYWRIGHT_CLI_CONFIG_FILES, bootstrapOnly: true },
  { name: 'edd-workflows', type: 'file-list', paths: ['.github/workflows'], files: EDD_WORKFLOW_FILES, bootstrapOnly: true },
];

// --- BOILERPLATE-ONLY FILES (cli/lib/boilerplate-only.ts) ---

export { BOILERPLATE_TEST_PATHS, BOILERPLATE_TEST_PATTERNS };

/**
 * The boilerplate's own checkout: the package name AND the maintainer sentinel
 * (the test `contractsEnforced` makes in scripts/lib/doc-contracts.ts; cli/ may
 * not import from scripts/).
 */
export function isBoilerplateCheckout(root: string): boolean {
  const pkg = path.join(root, 'package.json');
  const yaml = path.join(root, '.agents', 'project.yaml');
  return fs.existsSync(pkg) && isSchemaOwner(fs.readFileSync(pkg, 'utf8'))
    && fs.existsSync(yaml) && isMaintainerCopy(fs.readFileSync(yaml, 'utf8'));
}

// --- ARG PARSE ---
interface ParsedArgs {
  commands: string[]
  skills: string[] | null
  listSkills: boolean
  help: boolean
  dryRun: boolean
  rollback: boolean
  auto: boolean
  force: boolean
  /** Exit 1 on a blocking parity finding (failed compatibility contract). Default: warn, exit 0. */
  strict: boolean
  /** Skip the post-apply quality gates (`types:check`, `lint:check`, `kata:manifest:check`). */
  noGates: boolean
  /** Skip the closing `bunx skills update` of the installer's community skills. */
  noSkillsUpdate: boolean
  /** Keep the prompts even when stdin is not a TTY (the default there is `--auto`). */
  interactive: boolean
}

export function parseArgs(args: string[]): ParsedArgs {
  const out: ParsedArgs = {
    commands: [],
    skills: null,
    listSkills: false,
    help: false,
    dryRun: false,
    rollback: false,
    auto: false,
    force: false,
    strict: false,
    noGates: false,
    noSkillsUpdate: false,
    interactive: false,
  };
  const valid = new Set(COMPONENTS.map(c => c.name).concat(['all', 'help', 'rollback']));
  // Pre-8.2 component names still typed from muscle memory.
  const aliases: Record<string, string> = {
    'claude-config': 'agent-root-config',
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === 'help' || a === '--help' || a === '-h') { out.help = true; }
    else if (a === '--interactive' || a === '-i') { out.interactive = true; }
    else if (a === '--auto') { out.auto = true; }
    else if (a === '--dry-run') { out.dryRun = true; }
    else if (a === '--rollback' || a === 'rollback') { out.rollback = true; }
    else if (a === '--force') { out.force = true; }
    else if (a === '--strict') { out.strict = true; }
    else if (a === '--no-gates') { out.noGates = true; }
    else if (a === SKILLS_UPDATE_OPT_OUT_FLAG) { out.noSkillsUpdate = true; }
    else if (a === '--list') { out.listSkills = true; }
    else if (a === '--skill' || a === '--skills') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        tui.log.error('--skill requiere lista: --skill nombre1,nombre2');
        process.exit(1);
      }
      out.skills = next.split(',').map(s => s.trim()).filter(Boolean);
      if (out.skills.length === 0) {
        tui.log.error('--skill requiere al menos un nombre de skill.');
        process.exit(1);
      }
      i++;
    }
    else if (aliases[a]) { out.commands.push(aliases[a]); }
    else if (valid.has(a)) { out.commands.push(a); }
    // The page flags are read by cli/lib/ui/env-detect.ts.
    else if (a === '--headless' || a === '--ui') { /* known */ }
    else if (!a.startsWith('-')) { tui.log.error(`Comando/componente desconocido: ${a}. Usa --help para ver los validos.`); process.exit(1); }
    // An unknown flag used to be ignored, so `--dryrun` ran a REAL sync (analysis §8 #28).
    else { tui.log.error(`Opción desconocida: ${a}. Usa --help para ver las válidas.`); process.exit(1); }
  }
  return out;
}

// --- HELP ---
const HELP_TEXT = `
UPEX QA Boilerplate Updater v${CLI_VERSION} — Ayuda

USO:
  bun sync [comando] [flags]

COMPONENTES: ${COMPONENTS.map(c => c.name).join(', ')}
ATAJOS:      all, rollback, help

PREFLIGHT CROSS-HARNESS (automatico, una sola vez, ANTES de sincronizar):
  Si el proyecto todavia guarda sus instrucciones en CLAUDE.md, sus skills en
  .claude/skills/ y el hook en .claude/hooks/, la migracion los mueve a
  AGENTS.md, .agents/skills/ y ${MIGRATION_BACKUP_DIR}/ antes de tocar
  ningun componente. Corre con cualquier subcomando, porque sin ella el sync
  dejaria al proyecto sin instrucciones. No borra nada: lo que no se mueve queda
  en ${MIGRATION_BACKUP_DIR}/ (gitignored). Es idempotente y con
  --dry-run solo muestra el plan. En la corrida que migra, el alias
  .claude/skills NO se crea (git no puede quitar del indice lo que queda detras
  de un symlink y el pre-commit fallaria): commitea la migracion y luego corre
  \`bun run agents:compat\`.

SUPERFICIES GENERADAS (nunca se sincronizan ni se reportan como drift):
 .claude/skills (alias a .agents/skills), .agents/skills/REGISTRY.md y
  kata-manifest.json. Tras cada sync se regeneran con la misma logica de
  \`bun run agents:compat\`, \`skills:registry\` y \`kata:manifest\`. CLAUDE.md
  ya no se genera: Claude Code lee AGENTS.md de forma nativa, y el sync borra
  el shim \`@AGENTS.md\` sin cambios (un CLAUDE.md propio no se toca).

REPORTE DE PARIDAD (al final de cada corrida, incluido --dry-run):
  Una tabla "Estado por superficie" (una fila por superficie: instrucciones y
  config, skills, hooks, MCP, env, componentes, package.json, git,
  verificacion) y UN
  prompt para tu IA con cada diferencia frente a upstream (archivo + evidencia:
  secciones, claves, servidores, hunks) para que decidas fila por fila: keep
  project | take upstream | merge. Se guarda en ${PARITY_PROMPT_PATH}
  (gitignored, un solo uso; con --dry-run no se guarda). "take upstream" solo
  se sugiere cuando al proyecto le falta ese contenido por completo: una fila
  con servidores, claves, secciones o ediciones que solo tiene el proyecto
  sugiere "merge", nunca un reemplazo, y una fila "merge" siempre dice que
  portar (lo que upstream agrego) y que conservar (lo que solo tiene el
  proyecto). Los archivos protegidos (AGENTS.md, .agents/project.yaml,
  .mcp.json, opencode.jsonc, .codex/config.toml, .pi/mcp.json, .agents/mcp_config.json, .github/mcp.json, .claude/settings.json,
  .husky/pre-commit, .husky/pre-push, .husky/commit-msg, allurerc.mjs, playwright.config.ts, las
  bases KATA de tests/components/, los workflows de CI, …) nunca se
  sobrescriben: solo aparecen en ese reporte. .claude/settings.json, .codex/ y
  los hooks de .husky/ se entregan UNA vez si faltan. De .claude/settings.json
  solo crecen permissions.allow, permissions.deny y hooks (se agrega lo que
  upstream tiene y falta, nunca se quita; un hook que falta llega como grupo
  nuevo, antes del chequeo de compatibilidad); una regla deny que el proyecto
  no quiere va en updater.declined_denies, un comando de hook en
  updater.declined_hooks. A opencode.jsonc nunca se le escribe: las reglas
  deny que le faltan salen como bloque para pegar en el reporte. El proyecto
  suma sus propias rutas protegidas en .agents/project.yaml -> updater.protected_paths
  (archivos sincronizados que fusiono a mano): mismo trato que la lista de
  upstream. Un archivo sincronizado que el proyecto habia editado y la corrida
  sobrescribio gana una fila (backup en .backups/) que dice como protegerlo.
  .agents/project.yaml y .agents/jira-required.yaml se comparan solo por
  estructura: fila "informational" cuando upstream agrego claves, ninguna fila
  por valores distintos. Las claves de package.json que se mantienen locales
  ganan una fila cada una.
  Los workflows de EDD (.github/workflows: ${EDD_WORKFLOW_FILES.join(', ')})
  se actualizan solos cuando la copia del proyecto es una version upstream sin
  editar (lista en cli/lib/edd-workflow-versions.json); uno que falta se
  entrega; uno editado se conserva con una fila que dice como tomar upstream;
  una ruta en updater.protected_paths nunca se toca. El environment
  edd-judge, las variables y el secreto de la GitHub App del juez son del
  proyecto: bun sync no toca la configuracion de GitHub (ver INSTALLER.md).
  Una corrida que no aplica nada deja el arbol byte-identico (el lock no se
  reescribe solo para cambiar la fecha). Un abort (arbol sucio, lock corrupto,
  clone fallido, migracion o self-update rechazados) termina en "Abortado." y
  exit 1, nunca en "Sincronizacion completada".

VERIFICACION POST-SYNC (gates):
  Tras aplicar archivos, corre \`types:check\`, \`lint:check\`,
  \`kata:manifest:check\` y \`skills:check\` de tu package.json (120 s cada uno; un gate que no
  termina se omite; uno que no existe se salta). Un gate roto NO bloquea:
  aparece como fila "Verificacion" (codigo de salida, primeras lineas de error,
  que archivos aplicados esta corrida nombra) y como linea "Gates:" en el
  resumen. --no-gates lo desactiva.

SKILLS DE LA COMUNIDAD (al final):
  Corre \`bunx skills update <nombres> -g -y\` para las skills de usuario que
  instala \`bun setup\` (USER_LEVEL_SKILLS) y \`-p\` para las de proyecto
  (PROJECT_LEVEL_SKILLS), solo las que el CLI de skills tiene instaladas desde
  esa misma fuente. Una skill de proyecto declarada que falta se instala con
  \`bunx skills add\` (las de usuario solo se avisan: pudiste rechazarlas).
  Omite una skill instalada como symlink fuera del store del
  CLI (un link de desarrollo) y copia antes cada skill de proyecto a
  .backups/. Nunca bloquea: un fallo es un aviso. --no-skills-update o
  ${SKILLS_UPDATE_OPT_OUT_ENV}=1 lo desactivan.

RE-EJECUCION SEGURA:
  El sync deja sus archivos sin commitear a proposito (primero se revisa el
  prompt). La corrida registra lo que escribio en ${LAST_APPLY_FILE}
  (gitignored, con hash), y el guard del arbol sucio reconoce esas rutas
  mientras conserven el hash: volver a correr sin commitear NO aborta. Una
  ruta sincronizada que editaste despues sigue abortando (con el commit
  sugerido y la ruta del prompt). Cambios sin commitear FUERA de las rutas que
  este updater escribe (tests/, tu codigo, archivos protegidos) nunca bloquean:
  se listan y la corrida sigue.

--dry-run CON SELF-UPDATE PENDIENTE:
  Si upstream trae un updater mas nuevo, --dry-run no escribe cli/: ejecuta el
  updater nuevo directamente desde el clon upstream contra este proyecto, asi
  el preview muestra lo que hara la corrida real (plan de migracion,
  componentes, tabla de paridad) y no la opinion del codigo viejo.

SIN TTY:
  Si stdin no es una terminal y no pasaste --auto ni --interactive, la corrida
  asume --auto y lo avisa en una linea, en vez de quedarse esperando en el
  multi-select de la Fase 3.

PAGINA LOCAL (en una terminal con pantalla):
  La corrida se ve en una pagina local (127.0.0.1, con token) que abre sola:
  chequeo previo, fases, cada pregunta como tarjeta con sus diffs, y el
  reporte final. La terminal sigue mostrando el log; si ninguna pagina se
  conecta en 10 s, las preguntas siguen en la terminal. Con --auto la pagina
  es de solo lectura. Nunca se abre en CI, sin TTY, desde un agente ni por SSH
  sin pantalla. Al terminar guarda una copia en .session/runs/up-*.html.
  --headless             Sin pagina: el flujo de terminal de siempre
  --ui                   Abre la pagina aunque las reglas digan que no (SSH con
                         tunel, una terminal manejada por un agente)

FLAGS:
  --auto                 Modo no-interactivo: sincroniza TODO el boilerplate
                         (copia archivos nuevos + sobreescribe divergencias con
                         la version upstream). NO borra archivos que upstream
                         elimino. El boilerplate es canonico (match 1:1).
  --force                Como --auto pero TAMBIEN borra archivos que el
                         upstream elimino. Hay backup + --rollback de respaldo.
  --interactive, -i      Modo con preguntas (5 fases): revisar componente por
                         componente, resolver divergencias y confirmar
                         borrados uno a uno. Tambien mantiene los prompts
                         aunque stdin no sea TTY.
  --dry-run              Preview, sin escribir (tabla de paridad incluida; el
                         prompt no se guarda)
  --strict               Sale con codigo 1 si el sync termina con un hallazgo
                         BLOQUEANTE de paridad (contrato de compatibilidad
                         roto: alias, comandos, hooks, MCP). Por defecto solo
                         avisa y sale 0. El drift de archivos protegidos nunca
                         bloquea, salvo cuando su hunk upstream es requisito de
                         otro archivo de la misma release (la fila lo dice y
                         nombra el gate que lo prueba).
  --no-gates             No corre types:check / lint:check / kata:manifest:check /
                         skills:check tras aplicar
  --no-skills-update     No corre \`bunx skills update\` al final (las skills de la
                         comunidad quedan como estan). La primera corrida con un
                         updater viejo no conoce el flag: usa la variable de
                         entorno de abajo
  --rollback             Restaura backup mas reciente
  --skill a,b,c          Sincroniza solo los skills indicados (subcomando skills)
  --list                 Lista los skills disponibles en el template
  --help, -h             Esta ayuda

ENV:
  UPEX_TEMPLATE_REPO     Fuente alternativa del boilerplate: OWNER/REPO (via gh)
                         o un clon LOCAL (ruta absoluta o file://, via git, sin
                         sesion gh). Para probar una rama no publicada contra
                         un consumidor.
  ${SKILLS_UPDATE_OPT_OUT_ENV}=1
                         Igual que --no-skills-update, y sirve tambien cuando
                         el updater instalado todavia no conoce el flag.

EJEMPLOS:
  bun sync                               # Flujo interactivo (5 fases)
  bun sync skills                        # Solo agent skills
  bun sync skills --skill a,b,c          # Skills especificos
  bun sync --list                        # Listar skills disponibles
  bun sync scripts docs                  # Multiples componentes
  bun sync codex-config                  # Solo el adaptador de Codex
  bun sync --auto                        # CI mode (seguro, preserva lo tuyo)
  bun sync --force                       # Forzar todo del upstream (sin preguntar)
  bun sync --dry-run                     # Preview (con el updater nuevo si hay self-update)
  bun sync --auto --strict               # CI: falla si queda un contrato roto
  bun sync --auto --no-gates             # Sin gates al final
  bun sync --rollback                    # Restaurar backup
`;

// --- RENAMED COMMAND ---
// The updater was `bun up` until 2026-10 and is `bun sync` now. `up` stays a
// hidden alias: a project whose package.json only has `up` runs it once, and
// the `scripts` key sync adds `sync`. The env flag keeps the self-update
// re-exec child, which inherits npm_lifecycle_event, from repeating the line.
const RENAMED_NOTICE_ENV = 'UPEX_SYNC_RENAME_NOTICED';
function noticeRenamedCommand(): void {
  if (process.env.npm_lifecycle_event !== 'up' || process.env[RENAMED_NOTICE_ENV] === '1') { return; }
  process.env[RENAMED_NOTICE_ENV] = '1';
  tui.log.info('Este comando ahora se llama `bun sync`; `bun up` sigue funcionando como alias.');
}

// --- PREREQ ---
// The git version, gh session and network checks of a run live in the preflight
// (`cli/preflight.ts`); `--list` still needs the gh check on its own.
async function validatePrerequisites(): Promise<void> {
  if (isLocalTemplateSource(TEMPLATE_REPO)) { return; } // plain `git clone`, no gh session involved
  try { execSync('gh --version', { stdio: 'ignore' }); }
  catch { tui.log.error('GitHub CLI (gh) no instalado.'); process.exit(1); }
  try { execSync('gh auth status', { stdio: 'ignore' }); }
  catch { tui.log.error('GitHub CLI no autenticado. Ejecuta: gh auth login'); process.exit(1); }
}

// --- ROLLBACK ---
function rollbackFromBackup(): void {
  const backupsDir = '.backups';
  if (!fs.existsSync(backupsDir)) { tui.log.error('No hay backups (.backups/ ausente).'); process.exit(1); }
  const backups = fs.readdirSync(backupsDir, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith('update-'))
    .map(d => d.name)
    .sort()
    .reverse();
  if (backups.length === 0) { tui.log.error('No hay backups en .backups/'); process.exit(1); }
  const latest = backups[0];
  tui.log.info(`Restaurando desde: ${latest}`);
  let restored = 0;
  const walk = (src: string, dst: string): void => {
    for (const it of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, it.name);
      const d = path.join(dst, it.name);
      if (it.isDirectory()) { fs.mkdirSync(d, { recursive: true }); walk(s, d); }
      else { fs.cpSync(s, d); restored++; }
    }
  };
  try {
    walk(path.join(backupsDir, latest), process.cwd());
    tui.log.success(`Restaurados ${restored} archivos desde ${latest}`);
  }
  catch (err) {
    tui.log.error(`Rollback fallido: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// --- RUN FACTS (collected by the hooks, consumed by the end-of-run report) ---
//
// The afterApply hooks each learn one thing the parity report needs (the
// compatibility check, the env keys upstream added, what the preflight
// migration archived, the gates). They record it here instead of printing
// their own block, so the run ends with ONE table and ONE prompt (see
// makeParityHook).
interface RunFacts {
  compat: CompatibilityCheck | null
  envNewKeys: string[]
  /** Applied this invocation: by this process, or by the parent that re-exec'd us. */
  migration: HarnessMigrationResult | null
  /** --dry-run only: the preflight would migrate (so the compat check is not meaningful yet). */
  migrationPlanned: boolean
  /** The compat hook left `.claude/skills` for `bun run agents:compat` after the migration commit. */
  aliasDeferred: boolean
  /** Project commands that shadowed a skill, moved aside by the compat hook this run. */
  shadowingCommandsMoved: string[]
  /** Post-apply quality gates; empty when skipped. */
  gates: GateResult[]
  /** Why `gates` stayed empty this run: nothing to say when gates actually ran (even a fail leaves at least one `GateResult`). */
  gatesSkippedReason: 'no-gates' | 'no-changes' | null
  /** A no-op run left the previous run's prompt file untouched. */
  promptKept: boolean
  /** `.context/PBI/` paths still tracked in git, and where the migration recipe was saved. */
  pbiCache: PbiCacheFact | null
  /** Permission allow-list entries the additive merge added to `.claude/settings.json` (on --dry-run: would add). */
  allowListAdded: string[]
  /** `permissions.deny` entries the same merge appended (on --dry-run: would append). */
  denyListAdded: string[]
  /** Upstream deny entries left out because the project lists them in `updater.declined_denies`. */
  denyListDeclined: string[]
  /** Hook commands the additive hook merge appended to `.claude/settings.json`, formatted (on --dry-run: would append). */
  hooksAdded: string[]
  /** Upstream hook commands left out because the project lists them in `updater.declined_hooks`. */
  hooksDeclined: string[]
  /** Upstream hook commands left out because the script they run is missing in the project. */
  hooksSkipped: string[]
  /** Keys `.claude/settings.json` repeated (a git auto-merge), folded into one list (on --dry-run: would fold). */
  settingsDuplicatesFolded: string[]
  /** One-line evidence for the unresolved-doctrine ledger row, when AGENTS.md carries debt. */
  doctrineDebt: string | null
  /** Rows about the instruction sections: the `agent-project.md` stub delivery and a pre-split AGENTS.md. */
  instructionRows: InstructionRowInput[]
  parity: { findings: ParityFinding[], report: ParityReport } | null
  eddWorkflows: Omit<ParityFinding, 'id'>[]
}
const runFacts: RunFacts = { compat: null, envNewKeys: [], migration: null, migrationPlanned: false, aliasDeferred: false, shadowingCommandsMoved: [], gates: [], gatesSkippedReason: null, promptKept: false, pbiCache: null, allowListAdded: [], denyListAdded: [], denyListDeclined: [], hooksAdded: [], hooksDeclined: [], hooksSkipped: [], settingsDuplicatesFolded: [], doctrineDebt: null, instructionRows: [], parity: null, eddWorkflows: [] };

// --- ENV-VAR DRIFT DETECTION (afterApply hook) ---
//
// After a sync, the upstream clone still sits in the template dir (the updater
// cleans it up AFTER afterApply runs). We diff the keys the upstream
// `.env.example` declares against what the target already has locally (`.env` +
// local `.env.example`) and surface any upstream-added keys the target is missing.
//
// D3: this only PRINTS and OFFERS to run `bun setup --variables` — it NEVER
// auto-runs the remote push, and in non-interactive / CI mode it just prints
// the warning (no prompt, no action).

/** Read the `KEY=` keys a local env file declares (missing file → []). */
function localEnvKeys(filePath: string): string[] {
  if (!fs.existsSync(filePath)) { return []; }
  try {
    return parseDotEnvExampleKeys(filePath);
  }
  catch {
    return [];
  }
}

/**
 * Keys upstream `.env.example` documents that the target's `.env` and
 * `.env.example` both lack. Read-only; the dry-run parity table uses it too.
 */
function computeEnvNewKeys(templateDir: string): string[] {
  const upstreamExample = path.join(templateDir, '.env.example');
  if (!fs.existsSync(upstreamExample)) { return []; }
  let upstreamKeys: string[];
  try { upstreamKeys = parseDotEnvExampleKeys(upstreamExample); }
  catch { return []; }
  const localKeys = new Set<string>([
    ...localEnvKeys(path.join(process.cwd(), '.env')),
    ...localEnvKeys(path.join(process.cwd(), '.env.example')),
  ]);
  return upstreamKeys.filter(k => !localKeys.has(k));
}

async function detectEnvVarDrift(
  templateDir: string,
  sink: ReportSink,
  nonInteractive: boolean,
): Promise<void> {
  const newKeys = computeEnvNewKeys(templateDir);
  runFacts.envNewKeys = newKeys; // the parity report lists them as an `env` finding
  if (newKeys.length === 0) { return; }

  // Tag each new key by SCOPE (ADR-0005): only a CORE var the manifest marks
  // required right now earns `(requerida)`; a tooling or project var is
  // `(opcional, <scope>)`, because the framework never requires those and the
  // code that reads one fails by name at its point of use.
  const envSnapshot = process.env as Record<string, string>;
  const tag = (k: string): string => {
    const spec = VAR_MANIFEST.find(s => s.name === k);
    if (!spec) { return ''; }
    if (spec.scope === 'core' && requiredNow(spec, envSnapshot)) { return pc.yellow(' (requerida)'); }
    return pc.dim(` (opcional, ${spec.scope})`);
  };

  sink.warn(`El upstream agregó ${newKeys.length} variable(s) de entorno que tu .env no tiene:`);
  for (const k of newKeys) {
    sink.warn(`  - ${k}${tag(k)}`);
  }

  // CI / non-interactive: print only — never prompt, never touch remote (D3).
  if (nonInteractive) {
    sink.step('Modo --auto: ejecuta `bun setup --variables` manualmente para poblarlas.');
    return;
  }

  const proceed = await sink.confirm(
    'Ejecutar `bun setup --variables` ahora para poblar las variables faltantes?',
    false,
  );
  if (!proceed) {
    sink.step('Omitido. Puedes ejecutar `bun setup --variables` cuando quieras.');
    return;
  }

  sink.step('Lanzando `bun setup --variables`…');
  const res = spawnSync('bun', ['run', 'setup', '--variables'], { stdio: 'inherit' });
  if (res.status !== 0) {
    sink.warn('`bun setup --variables` terminó con error o fue cancelado.');
  }
}

// --- CLAUDE PERMISSION ALLOW + DENY LISTS (afterApply hook) ---
//
// `.claude/settings.json` is bootstrap-only AND watched, so a skill shipped
// upstream used to arrive without the `Skill(<name>)` entry that authorizes it,
// and a project scaffolded before the secret deny rules never received them.
// This merges TWO arrays additively, `permissions.allow` and
// `permissions.deny`, and leaves `ask`, `hooks`, `env` and every other key
// exactly as the project wrote them. A deny the project does not want is
// declined by name in `.agents/project.yaml` -> `updater.declined_denies`.
// See `updater-settings.ts` for why removals are deliberately not remembered.
//
// Backup before write, like every other mutation the run makes: the file is on
// the watchlist, so a consumer who dislikes an addition restores it from
// `.backups/` and expresses the removal (`deny` for an allow entry,
// `updater.declined_denies` for a deny entry).
function makePermissionListHook(
  templateDir: string,
  sink: ReportSink,
  dryRun: boolean,
): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    // No Claude Code here: its settings file is not this project's (ADR-0012).
    if (!declaredHarnesses(process.cwd()).harnesses.includes('claude')) { return; }
    const declined = readDeclinedDenies(process.cwd());
    if (declined.error) { sink.warn(`${declined.error}; se ignora y se agregan todas las reglas deny de upstream.`); }
    const { allowAdded, denyAdded, denyDeclined, merged } = mergePermissionLists(process.cwd(), templateDir, { declinedDenies: declined.entries });
    runFacts.denyListDeclined = denyDeclined;
    if (dryRun) {
      runFacts.allowListAdded = allowAdded;
      runFacts.denyListAdded = denyAdded;
      return;
    }
    if (merged === null) { return; }
    const localPath = path.join(process.cwd(), CLAUDE_SETTINGS_FILE);
    try {
      backupSettingsOnce(summary);
      fs.writeFileSync(localPath, merged, 'utf-8');
    }
    catch (err) {
      sink.warn(`No se pudieron fusionar los permisos de ${CLAUDE_SETTINGS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    runFacts.allowListAdded = allowAdded;
    runFacts.denyListAdded = denyAdded;
    sink.step(`Permisos agregados a ${CLAUDE_SETTINGS_FILE}: ${allowAdded.length} allow, ${denyAdded.length} deny`);
  };
}

// The pre-write backup of `.claude/settings.json`, taken ONCE per run: the
// hook merge and the permission merge both write the file, and a second copy
// over the first would make `--rollback` restore the half-merged file.
let settingsBackupTaken = false;

function backupSettingsOnce(summary: RunSummary): void {
  if (settingsBackupTaken) { return; }
  // This run's backup dir when it made one; otherwise its own, so the
  // pre-write backup contract holds even on a run that wrote nothing else.
  const dir = summary.backupDir ?? createBackupDir(process.cwd());
  const backupPath = path.join(dir, CLAUDE_SETTINGS_FILE);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.copyFileSync(path.join(process.cwd(), CLAUDE_SETTINGS_FILE), backupPath);
  settingsBackupTaken = true;
}

// --- CLAUDE HOOK GROUPS (afterApply hook, BEFORE the compatibility hook) ---
//
// The same additive merge for `hooks` (`mergeHookGroups`): an upstream hook
// command the project lacks under the same event and matcher is appended as a
// new group, and the project's own groups are never touched. It runs before
// `makeAgentCompatibilityHook` because `agents:compat:check` REQUIRES some of
// these groups (the route re-surface `PostToolUse` group, the `SessionStart`
// re-arm groups): run after it, the check would judge the old file and a
// project would leave the sync failing its own pre-commit. A command the
// project does not want is declined by exact text in
// `.agents/project.yaml` -> `updater.declined_hooks`. Only Claude: Codex's
// `hooks.json` and the OpenCode plugin are framework files the sync rewrites.
function makeHookMergeHook(
  templateDir: string,
  sink: ReportSink,
  dryRun: boolean,
): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    if (!declaredHarnesses(process.cwd()).harnesses.includes('claude')) { return; }
    const declined = readDeclinedHooks(process.cwd());
    if (declined.error) { sink.warn(`${declined.error}; se ignora y se agregan todos los hooks de upstream.`); }
    const { added, declined: left, skipped, duplicatesFolded, merged } = mergeHookGroups(process.cwd(), templateDir, { declinedHooks: declined.entries });
    runFacts.hooksDeclined = left.map(formatHookCommand);
    runFacts.hooksSkipped = skipped.map(formatHookCommand);
    if (dryRun) {
      runFacts.hooksAdded = added.map(formatHookCommand);
      runFacts.settingsDuplicatesFolded = duplicatesFolded;
      return;
    }
    if (merged === null) { return; }
    try {
      backupSettingsOnce(summary);
      fs.writeFileSync(path.join(process.cwd(), CLAUDE_SETTINGS_FILE), merged, 'utf-8');
    }
    catch (err) {
      sink.warn(`No se pudieron fusionar los hooks de ${CLAUDE_SETTINGS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    runFacts.hooksAdded = added.map(formatHookCommand);
    runFacts.settingsDuplicatesFolded = duplicatesFolded;
    if (added.length > 0) { sink.step(`Hooks agregados a ${CLAUDE_SETTINGS_FILE}: ${added.length}`); }
    if (duplicatesFolded.length > 0) { sink.step(`${CLAUDE_SETTINGS_FILE}: clave(s) repetida(s) unificada(s) en una lista: ${duplicatesFolded.join(', ')}`); }
  };
}

// --- SKILLS REGISTRY REGEN (afterApply hook) ---
//
// REGISTRY.md is excluded from the sync (it is a generated, per-repo file). When
// the `skills` component changed this run, regenerate it locally so it reflects
// the repo's ACTUAL skill set — newly synced framework skills PLUS any local
// community skills (resend, playwright-*) the boilerplate never ships. Without
// this, the next `skills:registry:check` (pre-push) would flag the registry as
// stale after a sync that added or changed skills.
function makeSkillsRegistryHook(sink: ReportSink): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    if (!summary.applied.some(a => a.entry.path.startsWith(`${SKILLS_CANONICAL_DIR}/`))) { return; }
    sink.step(`Regenerando \`${SKILLS_CANONICAL_DIR}/REGISTRY.md\` (skills cambiaron)…`);
    const res = spawnSync('bun', ['run', 'skills:registry'], { stdio: 'inherit' });
    if (res.status !== 0) {
      sink.warn('No se pudo regenerar REGISTRY.md. Ejecuta `bun run skills:registry` manualmente.');
    }
  };
}

// --- AGENT COMPATIBILITY (afterApply hook) ---
//
// Same engine as `bun run agents:compat`, imported from `cli/lib` so it travels
// with the self-updating `cli` component. Runs after EVERY apply, not only when
// skills changed: the alias is gitignored (a fresh clone has none), a project
// command that shadows a skill is moved to SHADOWING_COMMANDS_BACKUP_DIR, and
// the check reports anything
// the sync could not fix (a protected `.claude/settings.json` still pointing at
// the old hook, an MCP server added to one host only). Reports, never throws:
// the sync already landed, and a failed contract is something the user fixes
// with `bun run agents:compat`, not something to hide behind a generic "hook
// failed". The errors themselves are NOT listed here: they become BLOCKING rows
// of the parity report (see makeParityHook), one table for everything.
//
// In the invocation that ran the cross-harness migration the alias is NOT
// created: the migration just unindexed a committed `.claude/skills/` tree, and
// git refuses to rewrite index entries behind a symlink, so the alias would
// break lint-staged on the migration commit itself. The next step is printed
// here and in the closing box; `bun run agents:compat` creates it afterwards.
const ALIAS_DEFERRED_NEXT_STEP = 'Siguiente: commit de la migración, luego bun run agents:compat (crea el alias .claude/skills)';

/**
 * True while the cross-harness migration commit is still pending: the deferral
 * marker is there and the index still carries the unindexed `.claude/skills/*`
 * entries. A re-run over that tree (allowed since 8.1) must keep deferring the
 * alias, or the migration commit hits `is beyond a symbolic link`.
 */
function migrationCommitPending(cwd: string): boolean {
  if (!fs.existsSync(path.join(cwd, SKILLS_ALIAS_DEFERRED_MARKER))) { return false; }
  try {
    return execSync(`git -C "${cwd}" status --porcelain -- .claude/skills`, { encoding: 'utf8' }).trim() !== '';
  }
  catch {
    return false;
  }
}

export function makeAgentCompatibilityHook(
  sink: ReportSink,
  root = process.cwd(),
): (summary: RunSummary) => Promise<void> {
  return async (): Promise<void> => {
    const deferSkillsAlias = runFacts.migration?.applied === true || migrationCommitPending(root);
    sink.step(deferSkillsAlias
      ? 'Revisando superficies de los harnesses (el alias .claude/skills espera al commit de la migración)…'
      : 'Regenerando superficies de los harnesses (alias .claude/skills)…');
    let repair: ReturnType<typeof repairAgentSurfaces>;
    try { repair = repairAgentSurfaces(root, { deferSkillsAlias }); }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const check = checkAgentCompatibility(root);
      runFacts.compat = { ...check, ok: false, errors: [message, ...check.errors] };
      sink.step(`El alias .claude/skills no se pudo reparar: ${message.split('\n')[0]}`);
      return;
    }
    runFacts.compat = repair.check;
    runFacts.aliasDeferred = repair.aliasDeferred;
    runFacts.shadowingCommandsMoved = repair.shadowingCommandsMoved;
    if (repair.removedClaudeShim) {
      sink.step('CLAUDE.md (el shim `@AGENTS.md`) borrado: Claude Code lee AGENTS.md de forma nativa desde la v2.1.277.');
    }
    for (const moved of repair.shadowingCommandsMoved) {
      sink.warn(`${moved} tenía el nombre de una skill y la ocultaba: movido a ${SHADOWING_COMMANDS_BACKUP_DIR}/${moved}.`);
    }
    if (repair.aliasDeferred) {
      sink.step(ALIAS_DEFERRED_NEXT_STEP);
    }
    if (repair.check.ok) {
      sink.step(`Compatibilidad lista: alias ${repair.alias?.status ?? 'pendiente'}.`);
      return;
    }
    sink.warn(`La compatibilidad agéntica quedó incompleta: ${repair.check.errors.length} contrato(s) roto(s). Detalle en la tabla de paridad al final (filas BLOCKING).`);
  };
}

// --- KATA MANIFEST REGEN (afterApply hook) ---
//
// `kata-manifest.json` is generated, per-repo (see the deliberately-not-watched
// list below): upstream's copy never syncs. But the GENERATOR
// (`scripts/kata-manifest.ts`) and the test tree it scans (`tests/`) do travel
// through the sync. When either changed this run, regenerate the manifest in
// the consumer repo so the `kata:manifest:check` gate (and the pre-commit
// staleness check) does not flag it after a routine `bun sync`. Best-effort:
// a failure warns (e.g. bun missing from PATH), never aborts.
function makeKataManifestHook(sink: ReportSink): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    const manifestInputsTouched = summary.applied.some(a =>
      a.entry.path === 'scripts/kata-manifest.ts' || a.entry.path.startsWith('tests/'));
    if (!manifestInputsTouched) { return; }
    sink.step('Regenerando `kata-manifest.json` (generador o tests/ cambiaron)…');
    const res = spawnSync('bun', ['run', 'kata:manifest'], { stdio: 'inherit' });
    if (res.status !== 0) {
      sink.warn('No se pudo regenerar kata-manifest.json. Ejecuta `bun run kata:manifest` manualmente.');
    }
  };
}

// --- SCHEMA-DRIVEN BACK-FILL for .agents/project.yaml (afterApply hook) ---
//
// This ONE hook replaces the two hand-written ones that targeted
// `.agents/project.yaml` (`upsertGitStrategyBlock` and the `qa_epics`
// back-fill). They are gone, and the treadmill with them: a key added upstream
// used to need a new hook written by hand, and `orchestration:` is the proof
// that mechanism does not scale — it is the newest block and nobody wrote its
// hook, so today NOTHING gives it to a project scaffolded before it existed.
//
// What arrives instead is derived from `.agents/project.schema.yaml`, which is
// generated from upstream's own yaml and gated against it, so a key cannot
// exist upstream and be missing from what this hook offers.
//
// Everything the old hooks promised is kept verbatim, because those promises
// are what make writing to a project's identity file acceptable at all:
// INSERT-ONLY, never an edit to an existing line, idempotent, interactive
// confirm. `--auto` inserts only a WHOLE missing block (nothing of the
// project's can live in a block it lacks) and warns about the leaves missing
// from a block the project has. One prompt per BLOCK: per-key
// prompting on a project 46 paths behind is abusive, and a single
// all-or-nothing prompt hides what is being accepted.
//
// The two `jira-required.yaml` back-fills below are NOT replaced. That file has
// the same drift problem and a much richer shape, and giving it this treatment
// is a follow-up with its own wildcards, not a freebie.

/**
 * The methodology values this project changed from upstream's default, listed
 * and never written (owner decision 2026-11-02). Identity and `GENERIC_RULES`
 * leaves are excluded by `changedDefaults`; the insert-only promise holds.
 */
function reportChangedDefaults(consumer: string, schema: string, sink: ReportSink): void {
  const { changed, error } = changedDefaults(consumer, schema);
  if (error !== null || changed.length === 0) { return; }
  sink.warn(`Tu \`${SCHEMA_SOURCE}\` tiene ${changed.length} valor(es) de metodología distinto(s) del default de upstream. No se modifica nada:`);
  for (const change of changed) { sink.step(`  ${describeChangedDefault(change)}`); }
  sink.step(`Si alguno no fue deliberado, copia el valor de \`${SCHEMA_FILE}\`, donde cada clave está documentada.`);
}

export async function backfillProjectYamlFromSchema(
  templateDir: string,
  sink: ReportSink,
  nonInteractive: boolean,
  cwd: string = process.cwd(),
): Promise<void> {
  const consumerPath = path.join(cwd, SCHEMA_SOURCE);
  const schemaPath = path.join(templateDir, SCHEMA_FILE);
  if (!fs.existsSync(consumerPath) || !fs.existsSync(schemaPath)) { return; }

  let consumer: string;
  let schema: string;
  try {
    consumer = fs.readFileSync(consumerPath, 'utf8');
    schema = fs.readFileSync(schemaPath, 'utf8');
  }
  catch { return; }

  const delta = projectDelta(consumer, schema);
  if (delta.error) {
    // Invariant 2: say so. A silently skipped comparison that reports success
    // is worse than no comparison, because it certifies its own emptiness.
    sink.warn(`No se pudo comparar \`${SCHEMA_SOURCE}\` contra el schema: ${delta.error}`);
    return;
  }
  reportChangedDefaults(consumer, schema, sink);
  if (delta.gaps.length === 0) { return; }

  // Non-interactive (`--auto`, headless, an agent run): a WHOLE missing block is
  // inserted, copied from the schema with its values (blank or default), because nothing of
  // the project's can be in a block it does not have, and a shipped skill that
  // reads the block (`CONFIG_BLOCK_READERS`) would otherwise fail at runtime.
  // A block the project HAS stays untouched: its missing leaves are only listed.
  if (nonInteractive) {
    const partial = delta.gaps.filter(g => !g.wholeBlock);
    if (partial.length > 0) {
      const missing = partial.reduce((n, g) => n + g.paths.length, 0);
      sink.warn(`Tu \`${SCHEMA_SOURCE}\` no tiene ${missing} clave(s) que el schema de upstream declara dentro de bloques que ya tienes.`);
      for (const gap of partial) { sink.step(`  ${gap.block}: ${gap.paths.join(', ')}`); }
      sink.step('Modo --auto: un bloque existente no se modifica. Para insertar sus claves (insert-only, ningún valor tuyo cambia):');
      for (const gap of partial) { sink.step(`  bun run agents:schema --project --insert ${gap.block}`); }
    }
    if (partial.length === delta.gaps.length) { return; }
  }

  let current = consumer;
  const applied: string[] = [];
  for (const gap of delta.gaps) {
    if (nonInteractive && !gap.wholeBlock) { continue; }
    const what = gap.wholeBlock
      ? `el bloque \`${gap.block}\` completo (${gap.paths.length} clave(s))`
      : `${gap.paths.length} clave(s) nueva(s) en \`${gap.block}\`: ${gap.paths.join(', ')}`;
    const proceed = nonInteractive || await sink.confirm(
      `Tu \`${SCHEMA_SOURCE}\` no tiene ${what}. Insertarlas ahora? (insert-only — ningún valor tuyo se modifica)`,
      false,
    );
    if (!proceed) { continue; }
    if (nonInteractive) { sink.step(`Modo --auto: insertando ${what} (valores del schema de upstream, insert-only).`); }

    // A whole missing block is inserted as ONE unit, not leaf by leaf: its
    // children come with it, and asking for each would be the per-key
    // prompting this design rejected.
    const targets = gap.wholeBlock ? [gap.block] : gap.paths;
    const plan = planInsertions(current, schema, targets);
    const result = applyInsertions(current, plan);
    if (result.error) {
      sink.warn(`No se insertó \`${gap.block}\`: ${result.error}`);
      continue;
    }
    for (const skip of plan.skipped) { sink.warn(`  \`${skip.path}\` no se pudo ubicar: ${skip.reason}`); }
    current = result.text;
    applied.push(...plan.inserted);
  }

  if (applied.length === 0) {
    sink.step('Omitido. `bun run agents:schema --project` lista lo que falta y `bun run agents:schema --project --insert <bloque>` lo inserta.');
    return;
  }
  try { fs.writeFileSync(consumerPath, current); }
  catch (err) {
    sink.warn(`No se pudo escribir \`${SCHEMA_SOURCE}\`: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  sink.step(`Insertadas ${applied.length} clave(s) en \`${SCHEMA_SOURCE}\`: ${applied.join(', ')}.`);
  sink.step(`Solo valores, sin comentarios: cada clave está documentada en \`${SCHEMA_FILE}\`. Revísalas con \`git diff ${SCHEMA_SOURCE}\`.`);
}

// --- METHODOLOGY YAML BLOCK BACK-FILL (qa_assignee, subtask — afterApply hooks) ---
//
// Two defect-management blocks live in bootstrapOnly files (the sync NEVER
// overwrites them): the `qa_epics` block under `qa:` in `.agents/project.yaml`,
// and the `qa_assignee` required-field entry in `.agents/jira-required.yaml`. A
// pre-existing downstream project would silently miss both — and because the
// synced skills + doctrine reference `{{jira.qa_assignee}}` and `qa.qa_epics.*`,
// a missing entry BREAKS that project's `vars:check` / `jira:check`. These hooks
// back-fill the blocks INSERT-ONLY (never editing an existing line), idempotent
// (skip when the key is already present), `--auto` only warns. Declaring
// `qa_assignee` early is safe even before the field exists in the consumer's
// Jira: it carries a comment fallback, so the slug resolves regardless.

/**
 * Extract a NESTED block (`<indent><key>:` + its deeper-indented body) from a
 * YAML string, INCLUDING the contiguous comment header at the SAME indent that
 * immediately precedes the key. Returns the block verbatim (original indentation
 * preserved) or null when the key is absent at that indent.
 */
export function extractIndentedYamlBlock(yaml: string, key: string, indent: string): string | null {
  const lines = yaml.split('\n');
  const keyIdx = lines.findIndex(l => l.startsWith(`${indent}${key}:`));
  if (keyIdx === -1) { return null; }
  // Walk backwards over the contiguous comment header at the same indent.
  let start = keyIdx;
  while (start - 1 >= 0 && lines[start - 1].startsWith(`${indent}#`)) { start -= 1; }
  // Walk forwards over body lines MORE indented than the key (blanks tolerated).
  let end = keyIdx;
  for (let i = keyIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') { continue; }
    const leading = line.match(/^[ \t]*/)![0];
    if (leading.length > indent.length) { end = i; continue; }
    break; // same-or-shallower indent → sibling/parent → block ended
  }
  return lines.slice(start, end + 1).join('\n').replace(/[ \t\n]+$/, '');
}

/**
 * Insert `block` at the END of a TOP-LEVEL `<sectionKey>:` section's body (after
 * its last non-blank indented line, before the next top-level key). Returns the
 * new YAML, or null when the section is absent. `block` must already carry the
 * indentation of a child of that section.
 */
export function insertBlockAtEndOfSection(yaml: string, sectionKey: string, block: string): string | null {
  const lines = yaml.split('\n');
  const secIdx = lines.findIndex(l => l.startsWith(`${sectionKey}:`));
  if (secIdx === -1) { return null; }
  let lastContent = secIdx;
  for (let i = secIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') { continue; }
    if (/^[ \t]/.test(line)) { lastContent = i; continue; } // indented → still in section
    break; // top-level key/comment → section ended
  }
  return [...lines.slice(0, lastContent + 1), block, ...lines.slice(lastContent + 1)].join('\n');
}

interface YamlBackfillSpec {
  consumerRel: string
  presence: RegExp
  extract: (upstreamYaml: string) => string | null
  insert: (consumerYaml: string, block: string) => string | null
  label: string
}

const QA_ASSIGNEE_BACKFILL: YamlBackfillSpec = {
  consumerRel: path.join('.agents', 'jira-required.yaml'),
  presence: /^[ \t]*qa_assignee:/m,
  extract: y => extractIndentedYamlBlock(y, 'qa_assignee', '  '),
  insert: (y, b) => insertBlockAtEndOfSection(y, 'required', b),
  label: 'qa_assignee',
};

// The `subtask` work_type feeds /shift-left-testing's per-Story "[QA]
// Shift-Left Review" tracking subtask. Like qa_assignee, it landed in
// `jira-required.yaml` AFTER some projects were scaffolded — and since the file
// is bootstrapOnly AND is the input `jira:sync-workflows` catalogs from, a
// consumer without the block silently regenerates a jira-workflows.json that
// does not know subtasks exist.
const SUBTASK_WORKTYPE_BACKFILL: YamlBackfillSpec = {
  consumerRel: path.join('.agents', 'jira-required.yaml'),
  presence: /^[ \t]*subtask:/m,
  extract: y => extractIndentedYamlBlock(y, 'subtask', '  '),
  insert: (y, b) => insertBlockAtEndOfSection(y, 'work_types', b),
  label: 'subtask',
};

/**
 * Build an afterApply hook that back-fills one missing methodology YAML block
 * into a bootstrapOnly consumer file. Mirrors upsertGitStrategyBlock: the
 * upstream clone still sits in the template dir; `--auto` only warns (never mutates).
 */
function makeYamlBackfillHook(
  spec: YamlBackfillSpec,
  templateDir: string,
  sink: ReportSink,
  nonInteractive: boolean,
): (summary: RunSummary) => Promise<void> {
  return async (_summary: RunSummary): Promise<void> => {
    const consumerPath = path.join(process.cwd(), spec.consumerRel);
    if (!fs.existsSync(consumerPath)) { return; }

    let consumerContent: string;
    try { consumerContent = fs.readFileSync(consumerPath, 'utf8'); }
    catch { return; }

    // Already present → NO-OP. Never touch it.
    if (spec.presence.test(consumerContent)) { return; }

    const upstreamPath = path.join(templateDir, spec.consumerRel);
    if (!fs.existsSync(upstreamPath)) { return; }

    let block: string | null;
    try { block = spec.extract(fs.readFileSync(upstreamPath, 'utf8')); }
    catch { return; }
    if (!block) { return; }

    const next = spec.insert(consumerContent, block);
    if (next === null) { return; } // target section absent in consumer — skip silently

    // CI / non-interactive: never modify the file — just flag it.
    if (nonInteractive) {
      sink.warn(`Tu \`${spec.consumerRel}\` no tiene el bloque \`${spec.label}\` (estándar de defect-management).`);
      sink.step('Modo --auto: ejecuta el updater de forma interactiva para agregarlo (o añádelo manualmente).');
      return;
    }

    const proceed = await sink.confirm(
      `Tu \`${spec.consumerRel}\` no tiene el bloque \`${spec.label}\` (estándar de defect-management). Agregarlo ahora? (insert-only — tus valores existentes nunca se modifican)`,
      false,
    );
    if (!proceed) {
      sink.step(`Omitido. Puedes agregar el bloque \`${spec.label}\` más tarde.`);
      return;
    }

    try { fs.writeFileSync(consumerPath, next.endsWith('\n') ? next : `${next}\n`); }
    catch (err) {
      sink.warn(`No se pudo agregar \`${spec.label}\`: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    sink.step(`Bloque \`${spec.label}\` agregado a \`${spec.consumerRel}\` (insert-only).`);
  };
}

// --- HOOK COMPOSITION ---

export function eddWorkflowsDelivered(summary: Pick<RunSummary, 'applied'>): string[] {
  const wanted = new Set(EDD_WORKFLOW_FILES.map(f => `.github/workflows/${f}`));
  return summary.applied.map(a => a.entry.path).filter(p => wanted.has(p));
}

function makeEddWorkflowsHook(sink: ReportSink, dryRun: boolean, watchlist: readonly ProtectedWatchEntry[]): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    const root = process.cwd();
    const plan = planEddWorkflowRefresh({
      root,
      upstreamDir: UPSTREAM_DIR,
      files: EDD_WORKFLOW_FILES,
      protectedPaths: watchlist.map(e => e.path),
      versions: readEddWorkflowVersions(UPSTREAM_DIR),
    });
    if (!dryRun) { applyEddWorkflowPlan(plan, root, UPSTREAM_DIR); }
    const prefix = dryRun ? '[dry-run] ' : '';
    const delivered = [...new Set([...eddWorkflowsDelivered(summary), ...plan.filter(e => e.action === 'missing').map(e => e.path)])];
    for (const p of delivered) {
      sink.step(`${prefix}EDD: ${p} ${dryRun ? 'would be delivered' : 'delivered'} because it was missing.`);
    }
    for (const e of plan.filter(entry => entry.action === 'refresh')) {
      sink.step(`${prefix}EDD: ${e.path} ${dryRun ? 'would be refreshed' : 'refreshed'} to upstream (the copy was an unedited upstream version).`);
    }
    for (const e of plan.filter(entry => entry.action === 'edited')) {
      sink.warn(`EDD: ${e.path} has local edits: kept; see its row in the parity report.`);
    }
    runFacts.eddWorkflows = eddWorkflowFindings(plan, delivered, root, UPSTREAM_DIR);
  };
}

export interface EddContractRun { status: number | null, output: string, error?: string }

export function runEddContract(cwd: string): EddContractRun {
  const res = spawnSync('bun', ['scripts/edd.ts', 'contract'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    return { status: res.status, output, error: code === 'ETIMEDOUT' ? 'timed out after 60s' : res.error.message };
  }
  if (res.status === null) { return { status: null, output, error: `killed by ${res.signal ?? 'a signal'}` }; }
  return { status: res.status, output };
}

export function reportEddContract(cwd: string, sink: ReportSink, run: (cwd: string) => EddContractRun = runEddContract): void {
  if (!fs.existsSync(path.join(cwd, 'scripts', 'edd.ts')) || !fs.existsSync(path.join(cwd, SCHEMA_SOURCE))) { return; }
  const result = run(cwd);
  if (result.error !== undefined || result.status === null) {
    sink.warn(`Could not run the EDD contract check (${result.error ?? 'no exit status'}), so the synced EDD loader was not tried against your \`${SCHEMA_SOURCE}\`.`);
    sink.step('Run `bun run edd contract` yourself once the sync is done.');
    return;
  }
  if (result.status === 0) { return; }
  sink.warn(`The synced EDD loader rejects your \`${SCHEMA_SOURCE}\`: every \`bun run edd\` command, EDD Run and the CI judge, and the pre-push gate where the policy runs one, fail until you fix it.`);
  sink.step(`  ${result.output.split('\n')[0] || `bun scripts/edd.ts contract exited ${result.status}`}`);
  sink.step('Edit the project\'s own `evidence:` block (the updater never rewrites it), then run `bun run edd contract`. The loader reads origin/<production> in CI, so the fix counts once it is pushed.');
}

/** Run several afterApply hooks in sequence (each isolated; one failure warns, never aborts). */
function composeHooks(
  sink: ReportSink,
  ...hooks: Array<(summary: RunSummary) => Promise<void>>
): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    for (const hook of hooks) {
      try { await hook(summary); }
      catch (err) {
        sink.warn(`afterApply hook falló: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
}

// --- SKILLS RESOLVER (used by --list short-circuit and runtime hook) ---
function resolveTemplateSkills(templateDir: string): string[] {
  const skillsRoot = path.join(templateDir, SKILLS_CANONICAL_DIR);
  if (!fs.existsSync(skillsRoot)) { return []; }
  return fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();
}

/** Shallow clone of the template for the read-only sub-commands (`--list`, `--skill`). Local sources need no gh. */
async function cloneTemplateForReadOnly(): Promise<void> {
  try {
    await shallowCloneTemplate(TEMPLATE_REPO, TEMP_DIR);
  }
  catch (err) {
    tui.log.error(`Error clonando: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// --- LIST SKILLS (standalone --list flag) ---
async function listAvailableSkills(): Promise<void> {
  tui.log.step('Listando skills disponibles en el template…');
  await validatePrerequisites();
  await cloneTemplateForReadOnly();
  const skills = resolveTemplateSkills(TEMP_DIR);
  if (skills.length === 0) {
    tui.log.warn(`No se encontraron skills en ${SKILLS_CANONICAL_DIR}/ del template.`);
    cleanupTempDir(TEMP_DIR);
    return;
  }
  process.stdout.write(`\n${pc.bold('Skills disponibles:')}\n`);
  for (const skill of skills) { process.stdout.write(`  ${pc.cyan(skill)}\n`); }
  process.stdout.write(`\n${pc.dim(`Total: ${skills.length} skill${skills.length === 1 ? '' : 's'}`)}\n`);
  tui.log.info('Uso: bun sync skills --skill <nombre[,nombre,...]>');
  cleanupTempDir(TEMP_DIR);
}

// --- SKILL FILTER (validates --skill list against template) ---
async function resolveSkillFilter(skills: string[]): Promise<Component[]> {
  await cloneTemplateForReadOnly();
  const available = resolveTemplateSkills(TEMP_DIR);
  const availableSet = new Set(available);
  const missing = skills.filter(s => !availableSet.has(s));
  if (missing.length > 0) {
    cleanupTempDir(TEMP_DIR);
    tui.log.error(`Skill(s) no encontrados en el template: ${missing.join(', ')}`);
    tui.log.info(`Disponibles: ${available.join(', ')}`);
    process.exit(1);
  }
  cleanupTempDir(TEMP_DIR);
  const selectedPaths = skills.map(s => `${SKILLS_CANONICAL_DIR}/${s}`);
  return [{ name: 'skills', type: 'directory', paths: selectedPaths }];
}

// --- PROTECTED-FILE WATCHLIST (feeds the parity report) ---
//
// Files the updater NEVER syncs because every downstream project adapts them.
// When the boilerplate evolves one of them, `detectProtectedDrift` (in
// `./lib/updater-drift.ts`) flags it and the parity hook renders the
// section-level evidence + full diff into the single end-of-run prompt saved
// under `.agents/prompts/` (gitignored). Nothing ever edits a watched file.
//
// Noise control: a local file ALWAYS differs from the generic upstream, so
// "they differ" alone would fire every run. An entry fires ONLY when the
// UPSTREAM content changed since the last advice, tracked per entry by a
// content hash under `.template/upstream-sha/`. One nudge per upstream change,
// never on dry-run (markers are not persisted there). The one exception is a
// BLOCKING entry (`PATH_PREREQUISITES`): it fires every run while its arbiter
// gate fails, because its marker says "seen", never "resolved".
//
// `AGENTS.md` (formerly `CLAUDE.md`, promoted by the cross-harness migration)
// keeps the legacy `claude-md.upstream.sha` marker path so repos that already
// received the old single-file advisory are not re-nudged on the first run
// after the rename. The marker file name is also listed in `.gitignore`, which
// is synced to consumers: renaming it would orphan every existing marker.

const PROTECTED_WATCHLIST: ProtectedWatchEntry[] = [
  { path: 'AGENTS.md', reason: 'per-project AI memory (identity, env URLs, custom rules), read natively by every harness, Claude Code included', markerPath: '.template/claude-md.upstream.sha' },
  { path: 'allurerc.mjs', reason: 'report name + dashboard layout adapted per project' },
  { path: 'playwright.config.ts', reason: 'projects, timeouts and reporters adapted per stack' },
  { path: 'config/variables.ts', reason: 'environment/variable map adapted per project. The instance resolver and the TMS/browser/reporting blocks moved to the synced `config/variables.core.ts`, because an adapted copy used to stop receiving resolver fixes for the host the Jira-Direct provider writes results onto.' },
  // Same split for the env schema: the framework half (`.env.core.schema`) is
  // generated and synced; this importer holds the project's own variables and
  // root decorators, so it is delivered once and then only reported on.
  { path: '.env.schema', reason: 'project-owned half of the varlock env schema (root decorators + the project\'s own variables). The framework half is the synced, generated `.env.core.schema` it imports.' },
  { path: 'tests/components/TestContext.ts', reason: 'KATA L1 base adapted to the target stack' },
  { path: 'tests/components/TestFixture.ts', reason: 'KATA L4 fixture registry adapted per project' },
  { path: 'tests/components/ApiFixture.ts', reason: 'API fixture wiring adapted per project' },
  { path: 'tests/components/UiFixture.ts', reason: 'UI fixture wiring adapted per project' },
  { path: 'tests/components/api/ApiBase.ts', reason: 'KATA L2 HTTP base adapted to the target API' },
  { path: 'tests/components/ui/UiBase.ts', reason: 'KATA L2 UI base adapted to the target app' },
  // The reporter and the two helpers that carry project wiring. Their pure
  // neighbours sync through `tests-utils`; these get a drift row with the hunks.
  { path: 'tests/KataReporter.ts', reason: 'the project\'s reporter: merge upstream\'s outcome records (reports/test-outcomes.json, the run id shared with atc_results.json), without which the board never shows an automated result' },
  { path: 'tests/utils/decorators.ts', reason: 'the @atc decorator adapted per project: merge upstream\'s credential masking of step arguments, AtcResult.playwrightTestId and the runtime test.skip() as SKIP' },
  { path: 'tests/utils/jiraSync.ts', reason: 'the project\'s TMS write-back: merge upstream\'s Xray body built through the synced tests/utils/xrayResults.ts and its key check before authenticating' },
  // Since the api-login split the generic CLI lives in `scripts/lib/api-login-core.ts`
  // (plainly synced) and the project's auth flow in `scripts/api-login.project.ts`
  // (bootstrapOnlyPaths below). The entry itself stays watched: a repo scaffolded
  // BEFORE the split still has its whole adapted CLI at this path, so overwriting it
  // with the 10-line entry would silently replace the project's auth flow with the
  // boilerplate default. Watched = never overwritten + one drift row when upstream
  // changes it, which is the nudge to adopt the split.
  { path: 'scripts/api-login.ts', reason: 'entry point of the project auth CLI; a pre-split repo still carries its whole adapted flow here (the split moves it to scripts/api-login.project.ts)' },
  // `structural`: project identity. Only keys upstream ADDED make a row
  // (informational); a value that differs from upstream's own scaffold never does.
  { path: '.agents/jira-required.yaml', reason: 'methodology manifest: upstream owns the baseline work_types + field slugs, the project owns its fallbacks and omissions. It is the INPUT to jira:sync-workflows, which catalogs only the work_types declared in it — a stale manifest silently regenerates a truncated jira-workflows.json and still exits 0.', structural: true },
  { path: '.github/workflows/regression.yml', reason: 'CI suite adapted (secrets, envs, jobs)' },
  { path: '.github/workflows/smoke.yml', reason: 'CI suite adapted (secrets, envs, jobs)' },
  { path: '.github/workflows/sanity.yml', reason: 'CI suite adapted (secrets, envs, jobs)' },
  { path: '.agents/project.yaml', reason: 'per-project identity + env map, but upstream keeps ADDING structural blocks (e.g. git_strategy). A project scaffolded before a block existed never learns it should have one.', structural: true },
  { path: 'tsconfig.json', reason: 'project-owned `include` / `exclude`: which directories this repo type-checks. The path aliases every synced file imports through moved to the synced `tsconfig.base.json` this file extends, so a new upstream alias now arrives on its own.' },
  { path: 'eslint.config.js', reason: 'project-owned overrides; .husky/pre-commit runs eslint against this local config. The shared rules and the cli/ import-closure block that guards the updater live in the synced `eslint.config.base.js` this file spreads.' },
  { path: '.oxlintrc.json', reason: 'project-owned Oxlint overrides; lint-staged runs oxlint against this local config. The shared rules (KATA plugin, import blocks, Playwright rules) live in the synced `.oxlintrc.base.json` it extends.' },
  // The MCP registries are project-owned since 8.2 (they used to sync
  // through `agent-root-config`): a consumer adds its own servers there.
  { path: '.mcp.json', reason: 'MCP registry with project-specific servers/vars' },
  { path: 'opencode.jsonc', reason: 'OpenCode MCP registry (paired with .mcp.json)' },
  { path: '.codex/config.toml', reason: 'Codex MCP registry (paired with .mcp.json / opencode.jsonc; `agents:compat:check` enforces parity across the hosts)' },
  { path: '.pi/mcp.json', reason: 'Pi MCP registry (paired with .mcp.json; `agents:compat:check` enforces parity across the hosts)' },
  { path: '.agents/mcp_config.json', reason: 'Antigravity MCP registry (paired with .mcp.json; `agents:compat:check` enforces parity across the hosts)' },
  { path: '.github/mcp.json', reason: 'Copilot CLI MCP registry (paired with .mcp.json; `agents:compat:check` enforces parity across the hosts)' },
  { path: '.claude/settings.json', reason: 'project permissions and hook wiring; never overwritten' },
  // Synced component (`husky`) files that carry the project's own gates. Before
  // 8.2 every run force-applied upstream's copy over a committed merge and
  // re-raised the same row forever. Same delivery as `.claude/settings.json`:
  // once when missing (bootstrapOnlyPaths below), then project-owned.
  //
  // The gates UPSTREAM owns no longer live here: they moved to the plainly
  // synced `.husky/framework-gates.sh`, which each hook sources and calls in one
  // function. That is the only way a gate added upstream reaches a project
  // scaffolded earlier — a never-overwritten hook cannot grow one. The hooks
  // stay watched for what is genuinely theirs: ordering, and their own gates.
  { path: '.husky/pre-commit', reason: 'project gates and their ordering live here; the gates upstream owns come from the synced .husky/framework-gates.sh, so a hook that does not source it never sees another one' },
  { path: '.husky/pre-push', reason: 'project gates and their ordering live here; the gates upstream owns come from the synced .husky/framework-gates.sh, so a hook that does not source it never sees another one' },
  { path: '.husky/commit-msg', reason: 'project commit-message checks live here (commitlint, ...); the warn-only checks upstream owns (forensic trailers) come from the synced .husky/framework-gates.sh, so a hook that does not source it never sees another one' },
];

/**
 * The watchlist this run enforces: the upstream entries above plus every
 * valid path the project declared in `.agents/project.yaml` ->
 * `updater.protected_paths` (a synced file it merged by hand and wants kept).
 * Project entries get the same treatment as upstream ones: never overwritten,
 * delivered once when missing, drift row with hunk evidence, sparse checkout.
 * An invalid entry (outside the repo, under `.git`, a directory, not a
 * string) is reported and ignored, never fatal.
 */
export function resolveProtectedWatchlist(cwd: string, warn: (message: string) => void = () => {}): ProtectedWatchEntry[] {
  const declared = readProjectProtectedPaths(cwd);
  for (const r of declared.rejected) {
    warn(`updater.protected_paths (.agents/project.yaml): entrada ignorada "${r.value}": ${r.reason}.`);
  }
  // A harness the project does not use (ADR-0012): its registries are neither
  // delivered when missing nor reported when upstream changes them.
  const unused = unusedHarnessPaths(cwd);
  return mergeProtectedWatchlist(PROTECTED_WATCHLIST.filter(e => !isUnderAny(e.path, unused)), declared.paths);
}

// NOT on the watchlist, deliberately — do not "fix" this asymmetry:
//
//  - `.agents/jira-fields.json` / `jira-workflows.json` / `jira-link-types.json`
//    are pure per-INSTANCE data. The upstream copies describe the boilerplate
//    authors' own Jira workspace. Watching them would fire every time upstream
//    regenerates its catalogs and advise every downstream project to merge
//    field IDs that belong to a workspace they have no relation to — the exact
//    silent-wrong-field corruption the migration runbook exists to prevent.
//    Their correct source is the project's own `bun run jira:sync-*`.
//    (`jira-required.yaml` IS watched: it holds slugs and structure, not IDs.)
//  - `.agents/skills/REGISTRY.md`, `kata-manifest.json`, `bun.lock` are
//    generated artefacts; upstream's copy carries no information for a
//    downstream repo. Regenerate, never merge.
//  - `CLAUDE.md` is never synced (see GENERATED_PATHS): upstream has none, and
//    a project's own file is its business.
//  - `README.md` is rewritten wholesale per project; an advisory would be noise.

// --- INSTRUCTION SECTIONS (afterApply hook) ---
//
// `agent-project.md` is never synced (excludePaths): a project that still has
// it under its old name `project.md` gets it moved, content kept; a project
// without either gets the generic stub, once, behind the leak gate. A project still on the pre-split
// monolith AGENTS.md gets one row mapping its old headings to the sections;
// its AGENTS.md is never rewritten. Under --dry-run nothing is written.
function makeInstructionsHook(sink: ReportSink, dryRun: boolean): () => Promise<void> {
  return async () => {
    const cwd = process.cwd();
    runFacts.instructionRows = [];
    const legacy = moveLegacyProjectInstructions(cwd, { dryRun });
    if (legacy.kind === 'moved') {
      sink.step(`${dryRun ? '[dry-run] Se movería' : 'Movido'} \`${LEGACY_PROJECT_INSTRUCTIONS}\` a \`${PROJECT_INSTRUCTIONS}\` (mismo contenido; las secciones ahora se llaman agent-<tema>).`);
      runFacts.instructionRows.push({
        path: PROJECT_INSTRUCTIONS,
        evidence: `informational: ${dryRun ? 'would be' : 'was'} moved from ${LEGACY_PROJECT_INSTRUCTIONS} byte for byte (the instruction sections carry readable agent- names now); still this project's own and never synced`,
        suggested: 'keep project',
      });
    }
    else if (legacy.kind === 'both') {
      runFacts.instructionRows.push({
        path: LEGACY_PROJECT_INSTRUCTIONS,
        evidence: `both ${LEGACY_PROJECT_INSTRUCTIONS} (old name) and ${PROJECT_INSTRUCTIONS} exist; only the second is read: merge the old file's rules into it by hand, then delete the old one`,
        suggested: 'merge',
      });
    }
    // A dry-run move left the file under its old name: the stub would not be delivered.
    const outcome = legacy.kind === 'moved' ? { kind: 'present' as const } : deliverProjectInstructions(cwd, UPSTREAM_DIR, { dryRun });
    if (outcome.kind === 'delivered') {
      sink.step(`${dryRun ? '[dry-run] Se crearía' : 'Creado'} \`${PROJECT_INSTRUCTIONS}\` desde la plantilla generica (tus reglas propias van ahi).`);
      runFacts.instructionRows.push({
        path: PROJECT_INSTRUCTIONS,
        evidence: `informational: ${dryRun ? 'would be' : 'was'} delivered once from upstream's generic stub (${PROJECT_INSTRUCTIONS_TEMPLATE}); it is this project's own from now on and never synced`,
        suggested: 'keep project',
      });
    }
    else if (outcome.kind === 'refused') {
      sink.warn(`Plantilla de \`${PROJECT_INSTRUCTIONS}\` rechazada: ${outcome.reasons.join('; ')}.`);
      runFacts.instructionRows.push({
        path: PROJECT_INSTRUCTIONS_TEMPLATE,
        evidence: `upstream's stub was NOT delivered, it carries the boilerplate's identity: ${outcome.reasons.join('; ')}; create ${PROJECT_INSTRUCTIONS} by hand (frontmatter id: project) and report the stub upstream`,
        suggested: 'decide',
      });
    }
    const migration = runLegacyMigrationCheck(cwd, UPSTREAM_DIR);
    if (migration) {
      runFacts.instructionRows.push({ path: DOCTRINE_FILE, evidence: migration.evidence, suggested: 'merge', side: 'kept', note: migration.note });
    }
  };
}

/** The PBI cache migration recipe (gitignored, single-use); the parity table carries one row pointing here. */
const PBI_MIGRATION_PROMPT_PATH = path.join('.agents', 'prompts', 'pbi-cache-migration.md');

// --- PARITY REPORT (afterApply hook) ---
//
// Folds everything the run learned into ONE set of findings: watched files
// that drifted (with sha markers so each upstream change nudges once), compat
// errors (blocking), MCP set per host, skills the migration archived, the
// retired alias overlay and any command moved aside, components held back, env keys upstream added, the
// gates and the git_strategy provenance. Runs while the upstream clone is
// still on disk. The rendered table + prompt are printed by main() AFTER
// runUpdate returns, so they are the last thing on screen; the prompt (with
// full diffs) is saved to `.agents/prompts/parity-plan.md`. Not the last hook
// in the chain any more: `makeSkillsRegistryHook` runs after it, so
// REGISTRY.md reflects whatever `.agents/skills/` looks like once this hook
// (and every other one) is done.

function readLock(cwd: string): { templateCommit: string, perComponentCommit: Record<string, string> } {
  try {
    const state = readSyncState(cwd, VERSION_FILE);
    if (!state) { return { templateCommit: '', perComponentCommit: {} }; }
    return {
      templateCommit: state.templateCommit ?? '',
      perComponentCommit: 'perComponentCommit' in state ? state.perComponentCommit : {},
    };
  }
  catch {
    return { templateCommit: '', perComponentCommit: {} };
  }
}

// --- POST-APPLY GATES (afterApply hook) ---
//
// A synced file can land cleanly and still break the project's type-check, its
// lint, or the KATA manifest gate the pre-commit hook enforces. A diff-based
// parity row cannot see that; running the project's own gates right after the
// apply can. Informational only: a failed gate is a `gates` row in the parity
// table plus a `Gates:` line in the closing box, never an abort and never
// blocking. Each gate is timeboxed; one that does not finish is skipped with a
// note; one the project's package.json does not define is skipped silently.
// `--no-gates` turns the hook off.

function packageScripts(cwd: string): Record<string, string> {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    return pkg.scripts ?? {};
  }
  catch {
    return {};
  }
}

/** Lines that read as errors: `tsc` (`error TSxxxx`), eslint (`  12:3  error`), or a bare `error` prefix. */
function gateErrorLines(output: string): string[] {
  return output.split('\n').map(l => l.trimEnd()).filter(l => /(?:^|\s)error(?:\s|:|\b)/i.test(l) && !/\d+ problems? \(/.test(l));
}

/** Repo-relative paths named in the output that this run applied. */
function failingAppliedPaths(output: string, applied: readonly string[]): string[] {
  const set = new Set(applied);
  const hits = new Set<string>();
  for (const p of set) {
    if (output.includes(p)) { hits.add(p); }
  }
  return [...hits].sort();
}

export function runGate(script: string, cwd: string, applied: readonly string[], timeoutMs = GATE_TIMEOUT_MS): GateResult {
  const started = Date.now();
  const res = spawnSync('bun', ['run', '--silent', script], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
  const seconds = (Date.now() - started) / 1000;
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  const timedOut = res.error !== undefined && 'code' in res.error && (res.error as { code?: string }).code === 'ETIMEDOUT';
  if (timedOut) {
    return { script, status: 'timeout', exitCode: null, seconds, errorCount: 0, firstErrors: [], failingApplied: [], output };
  }
  if (res.error) {
    return { script, status: 'error', exitCode: res.status, seconds, errorCount: 0, firstErrors: [res.error.message], failingApplied: [], output };
  }
  if (res.status === 0) {
    return { script, status: 'pass', exitCode: 0, seconds, errorCount: 0, firstErrors: [], failingApplied: [], output };
  }
  const errors = gateErrorLines(output);
  return {
    script,
    status: 'fail',
    exitCode: res.status,
    seconds,
    errorCount: errors.length,
    firstErrors: errors.slice(0, 3).map(l => (l.length > 160 ? `${l.slice(0, 157)}...` : l)),
    failingApplied: failingAppliedPaths(output, applied),
    output,
  };
}

function makeGatesHook(sink: ReportSink, enabled: boolean): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    if (!enabled) { runFacts.gatesSkippedReason = 'no-gates'; return; }
    if (summary.applied.length === 0) { runFacts.gatesSkippedReason = 'no-changes'; return; }
    const cwd = process.cwd();
    const scripts = packageScripts(cwd);
    const applied = summary.applied.map(a => a.entry.path);
    for (const script of GATE_SCRIPTS) {
      if (!scripts[script]) { continue; }
      const spin = sink.spinner();
      spin.start(`Gate ${script} (máx. ${GATE_TIMEOUT_MS / 1000} s)…`);
      const result = runGate(script, cwd, applied);
      runFacts.gates.push(result);
      const took = `${Math.round(result.seconds)} s`;
      if (result.status === 'pass') { spin.stop(`Gate ${script}: OK (${took})`); }
      else if (result.status === 'timeout') { spin.stop(`Gate ${script}: omitido, sin veredicto en ${took}`); }
      else if (result.status === 'error') { spin.stop(`Gate ${script}: no se pudo ejecutar`); }
      else { spin.stop(`Gate ${script}: FAIL (${result.errorCount} error(es), ${took}); detalle en la fila "Verificación" de la tabla de paridad`); }
    }
  };
}

/** The one-line `Gates:` verdict for the closing box, or null when no gate ran. */
export function summarizeGates(gates: readonly GateResult[]): string | null {
  if (gates.length === 0) { return null; }
  return gates.map((g) => {
    if (g.status === 'pass') { return `${g.script} OK`; }
    if (g.status === 'timeout') { return `${g.script} omitido (>${Math.round(g.seconds)} s)`; }
    if (g.status === 'error') { return `${g.script} no ejecutado`; }
    return `${g.script} FAIL (${g.errorCount} error${g.errorCount === 1 ? '' : 'es'})`;
  }).join('; ');
}

/**
 * The `Gates:` line for the closing box, including the skip reason when no
 * gate ran at all: a bare missing line reads as "nothing to say" when it
 * actually means "nothing ran", `--no-gates` and "no-op run" alike. Real
 * gate results (even a single failed one) always win over a skip reason.
 */
export function gatesSummaryLine(gates: readonly GateResult[], skippedReason: RunFacts['gatesSkippedReason']): string | null {
  const summary = summarizeGates(gates);
  if (summary) { return summary; }
  if (skippedReason === 'no-gates') { return 'omitidas (--no-gates)'; }
  if (skippedReason === 'no-changes') { return 'omitidas (sin cambios)'; }
  return null;
}

function makeParityHook(sink: ReportSink, priorLockSha: string, dryRun: boolean, watchlist: readonly ProtectedWatchEntry[]): (summary: RunSummary) => Promise<void> {
  return async (summary: RunSummary): Promise<void> => {
    const cwd = process.cwd();
    // A freshly declared `updater.protected_paths` entry gets its marker
    // seeded and no row (the project just merged it by hand); the row comes
    // with the next upstream change. Same treatment, different reason, for
    // ANY first-advice entry whose upstream copy hasn't moved since the
    // project's own lock cursor, first-run noise on a migrated repo, not a
    // new upstream change to review.
    // A BLOCKING entry (a release prerequisite) is re-judged by its arbiter
    // gate on every run: while the gate fails, the row stays, whatever the
    // marker says, and it is never seeded silently.
    const arbiterFails = (entry: ProtectedWatchEntry): boolean => {
      const prerequisite = prerequisiteFor(entry.path);
      return prerequisite !== null && !prerequisiteArbiterPasses(prerequisite, cwd);
    };
    const { advised: drifted, seeded, seededNoUpstreamChange } = splitFirstProjectAdvice(
      detectProtectedDrift(watchlist, UPSTREAM_DIR, cwd, arbiterFails),
      { tempDir: UPSTREAM_DIR, lockCursor: priorLockSha || null },
    );
    // Markers FIRST: one nudge per upstream change even if the user ignores
    // it. A dry-run persists nothing: the real run will nudge.
    if (!dryRun) { persistMarkers([...drifted, ...seeded, ...seededNoUpstreamChange], cwd); }
    if (seeded.length > 0) {
      sink.step(`${seeded.length} ruta(s) recién protegidas en updater.protected_paths sin fila esta vez (${seeded.map(s => s.path).join(', ')}); la fila llega con el próximo cambio upstream.`);
    }
    if (seededNoUpstreamChange.length > 0) {
      sink.step(`${seededNoUpstreamChange.length} ruta(s) vigiladas sin cambio upstream desde el cursor; markers sembrados sin fila.`);
    }

    const lock = readLock(cwd);
    const heldBack: HeldBackComponent[] = summary.componentsHeldBack.map((component) => {
      const skippedHere = summary.skipped.filter(e => e.component === component);
      return {
        component,
        lockCommit: lock.perComponentCommit[component] ?? null,
        deletions: skippedHere.filter(e => e.classification === 'deleted-upstream').map(e => e.path),
        skipped: skippedHere.filter(e => e.classification !== 'deleted-upstream').map(e => e.path),
        failed: summary.failed.filter(f => f.entry.component === component).map(f => f.entry.path),
      };
    });
    // Archived skills nudge once too: this run's (the migration result, also
    // handed to the re-exec child) plus any archive entry never reported.
    const archivedSkillsDir = path.join(cwd, MIGRATION_BACKUP_DIR, 'skills');
    const archivedSkills = archivedSkillsToReport(cwd, archivedSkillsDir, runFacts.migration?.archivedSkills ?? []);
    if (!dryRun) { persistArchivedSkillMarkers(cwd, archivedSkills); }
    // Compat errors: the repair hook's check on a real run. On a dry-run the
    // read-only check stands in, unless the preflight would migrate first
    // (then every contract is expectedly broken and the check says nothing).
    let compatErrors = runFacts.compat?.errors ?? [];
    let compatWarnings = runFacts.compat?.warnings ?? [];
    if (dryRun && !runFacts.compat) {
      if (runFacts.migrationPlanned) {
        sink.step('[dry-run] Comprobación de compatibilidad omitida: la corrida real migra primero y la evalúa después.');
      }
      else {
        try {
          const check = checkAgentCompatibility(cwd);
          compatErrors = check.errors;
          compatWarnings = check.warnings;
        }
        catch (err) { compatErrors = [err instanceof Error ? err.message : String(err)]; }
        // The real run deletes the retired alias wrappers (deprecatedFiles)
        // BEFORE this check; the preview still has them on disk, and the one
        // named like a skill the project may still hold (`adapt-framework`,
        // renamed in the same release) would read as a command shadowing it.
        // It is not: it is already on the removal list.
        const retired = RETIRED_COMMAND_WRAPPERS.map(d => d.path);
        compatErrors = compatErrors.filter(error => !retired.some(p => error.includes(`: ${p};`)));
      }
    }
    const findings = collectParityFindings({
      root: cwd,
      upstreamDir: UPSTREAM_DIR,
      dryRun,
      drift: drifted.map(d => ({ path: d.path, reason: d.reason, structural: d.structural === true, source: d.source })),
      compatErrors,
      compatWarnings,
      archivedSkills,
      archivedSkillsDir,
      heldBack,
      envNewKeys: runFacts.envNewKeys,
      allowListAdded: runFacts.allowListAdded,
      denyListAdded: runFacts.denyListAdded,
      denyListDeclined: runFacts.denyListDeclined,
      hooksAdded: runFacts.hooksAdded,
      hooksDeclined: runFacts.hooksDeclined,
      hooksSkipped: runFacts.hooksSkipped,
      settingsDuplicatesFolded: runFacts.settingsDuplicatesFolded,
      doctrineDebt: runFacts.doctrineDebt,
      doctrineFile: DOCTRINE_FILE,
      instructionRows: runFacts.instructionRows,
      keptDeletions: (summary.keptDeletions ?? []).map(k => ({ path: k.path, reason: k.reason })),
      localEdits: (summary.localEditsOverwritten ?? []).map(edit => ({
        ...edit,
        backupPath: summary.backupDir ? path.join(summary.backupDir, edit.path) : null,
      })),
      packageJsonKept: summary.packageJsonKept ?? [],
      packageJsonAppended: summary.packageJsonAppended ?? [],
      testSiblingsHeldBack: summary.testSiblingsHeldBack ?? [],
      boilerplateCopiesRemoved: summary.boilerplateCopiesRemoved ?? [],
      boilerplateCopiesKept: summary.boilerplateCopiesKept ?? [],
      boilerplateCleanupBackup: summary.boilerplateCleanupBackup ?? null,
      selfUpdateRepair: summary.selfUpdateRepair ?? null,
      gates: runFacts.gates,
      pbiCache: runFacts.pbiCache,
      shadowingCommandsMoved: runFacts.shadowingCommandsMoved,
      eddWorkflows: runFacts.eddWorkflows,
    });
    const report = renderParityReport(findings, {
      templateRepo: TEMPLATE_REPO,
      upstreamSha: summary.newHeadSha,
      lockSha: priorLockSha,
      promptFile: PARITY_PROMPT_PATH,
      // A dry-run applies nothing, so the rows the apply step would resolve by
      // itself are still on the table: they get marked instead of read as work.
      dryRun,
    });
    runFacts.parity = { findings, report };
    if (findings.length === 0 || dryRun) { return; }

    const out = path.join(cwd, PARITY_PROMPT_PATH);
    // A run that applied nothing keeps the previous run's prompt: the watched
    // files nudged then are not nudged again (markers), so overwriting would
    // drop rows the user may not have read yet.
    if (summary.applied.length === 0 && fs.existsSync(out)) {
      runFacts.promptKept = true;
      summary.promptSaved = true;
      return;
    }
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, report.fileBody);
      summary.promptSaved = true;
    }
    catch (err) {
      sink.warn(`No se pudo guardar ${PARITY_PROMPT_PATH}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}

/**
 * A run the self-update aborted (the new updater does not load): no apply ran,
 * so no parity hook either. Its blocking rows still get the table, the saved
 * prompt and the copy block, naming the protected file to merge.
 */
function reportSelfUpdateBlocked(blocked: NonNullable<RunSummary['selfUpdateBlocked']>, upstreamSha: string, lockSha: string): void {
  const findings = selfUpdateBlockedFindings(blocked);
  const report = renderParityReport(findings, { templateRepo: TEMPLATE_REPO, upstreamSha, lockSha, promptFile: PARITY_PROMPT_PATH, dryRun: false });
  runFacts.parity = { findings, report };
  const glyph = (state: 'ok' | 'warn' | 'blocked'): string => tui.statusIcon(state === 'blocked' ? 'fail' : state);
  tui.section('Estado por superficie');
  process.stdout.write(`${tui.table(['', 'Superficie', 'Detalle'], report.surfaces.map(r => [glyph(r.state), r.label, r.cell]))}\n`);
  try {
    const out = path.join(process.cwd(), PARITY_PROMPT_PATH);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, report.fileBody);
    tui.log.info(`Prompt guardado en ${pc.cyan(PARITY_PROMPT_PATH)}.`);
  }
  catch (err) { tui.log.warn(`No se pudo guardar ${PARITY_PROMPT_PATH}: ${err instanceof Error ? err.message : String(err)}`); }
  process.stdout.write(`\n${pc.dim('────────  COPY PROMPT BELOW  ────────')}\n${report.prompt}\n${pc.dim('────────  COPY PROMPT ABOVE  ────────')}\n\n`);
}

/** End-of-run visual: per-surface table, the parity prompt, the summary box. */
function printEndOfRun(summary: RunSummary, dryRun: boolean): void {
  const parity = runFacts.parity;
  if (parity) {
    const glyph = (state: 'ok' | 'warn' | 'blocked'): string => tui.statusIcon(state === 'blocked' ? 'fail' : state);
    tui.section('Estado por superficie');
    process.stdout.write(`${tui.table(['', 'Superficie', 'Detalle'], parity.report.surfaces.map(r => [glyph(r.state), r.label, r.cell]))}\n`);
    if (parity.findings.length === 0) {
      tui.log.success('Paridad completa con upstream: nada que decidir.');
    }
    else {
      const blocking = parity.findings.filter(f => f.blocking).length;
      tui.log.info(`${parity.findings.length} hallazgo(s) de paridad${blocking > 0 ? ` (${blocking} bloqueante(s))` : ''}. Nada fue modificado en archivos protegidos.`);
      if (dryRun) {
        tui.log.info('[dry-run] prompt not saved (la corrida real lo escribe en '.concat(pc.cyan(PARITY_PROMPT_PATH), ' con los diffs completos).'));
        // The dry-run table always reads as MORE work than the real run: the
        // apply step rebuilds the generated surfaces by itself.
        const selfResolving = parity.findings.filter(resolvedByApply).length;
        if (selfResolving > 0) {
          tui.log.info(`[dry-run] ${selfResolving} fila(s) marcadas ${RESOLVED_BY_APPLY_MARK}: las resuelve la corrida real al aplicar, no son trabajo manual.`);
        }
      }
      else if (runFacts.promptKept) {
        tui.log.info(`Prompt de la corrida anterior conservado en ${pc.cyan(PARITY_PROMPT_PATH)} (esta corrida no aplicó nada; puede tener más filas que la tabla de arriba).`);
      }
      else {
        tui.log.info(`Prompt guardado en ${pc.cyan(PARITY_PROMPT_PATH)} (auto-generado, un solo uso; incluye los diffs completos).`);
      }
      // Plain stdout (no log-prefix bullets) so the block copy-pastes cleanly.
      process.stdout.write(`\n${pc.dim('────────  COPY PROMPT BELOW  ────────')}\n${parity.report.prompt}\n${pc.dim('────────  COPY PROMPT ABOVE  ────────')}\n\n`);
    }
  }

  const lines = [
    `Aplicados:    ${summary.applied.length}`,
    `Saltados:     ${summary.skipped.length}`,
    `Con error:    ${summary.failed.length}`,
    `Avanzados:    ${summary.componentsAdvanced.join(', ') || '(ninguno)'}`,
    `Retenidos:    ${summary.componentsHeldBack.join(', ') || '(ninguno)'}`,
  ];
  const gates = gatesSummaryLine(runFacts.gates, runFacts.gatesSkippedReason);
  if (gates) { lines.push(`Gates:        ${gates}`); }
  // A no-op run over a clean tree has nothing to commit; a no-op over the
  // previous sync's uncommitted output still does.
  if (!dryRun && summary.newHeadSha && (summary.applied.length > 0 || (summary.lastApplyPaths ?? 0) > 0)) {
    lines.push(`Commit sugerido: ${suggestCommitMessage(summary)}`);
  }
  if (runFacts.aliasDeferred) {
    lines.push(ALIAS_DEFERRED_NEXT_STEP);
  }
  process.stdout.write(`${tui.successBox(lines)}\n`);
}

// --- CROSS-HARNESS MIGRATION (preflight) ---

/**
 * Reports what the cross-harness migration did, or exits with an actionable
 * message when it refuses. Nothing is deleted either way: content moves to its
 * canonical home or is archived under `.template/pre-agents-migration/`.
 */
function runHarnessMigration(sink: ReportSink, dryRun: boolean): HarnessMigrationResult | null {
  const plan = planHarnessMigration();
  if (!plan.needed && plan.blockers.length === 0) { return null; }

  tui.log.info('Migración cross-harness (Claude → Claude + OpenCode + Codex):');
  for (const line of describeHarnessMigration(plan)) { tui.log.message(`  · ${line}`); }
  pageNote('info', ['Migración cross-harness (Claude → Claude + OpenCode + Codex):', ...describeHarnessMigration(plan).map(l => `· ${l}`)].join('\n'));

  // --dry-run must still SHOW this. Without it the preview would suggest the
  // project's memory is untouched while a real run promotes it to AGENTS.md
  // BEFORE syncing anything.
  if (dryRun) {
    if (plan.blockers.length > 0) {
      tui.log.warn(`Bloqueantes que detendrían la migración:\n  - ${plan.blockers.join('\n  - ')}`);
      pageNote('warn', `Bloqueantes que detendrían la migración: ${plan.blockers.join('; ')}`);
    }
    tui.log.message('  (--dry-run: nada de lo anterior se aplicó. La corrida real lo hace ANTES de sincronizar.)');
    runFacts.migrationPlanned = plan.needed;
    return null;
  }

  try {
    const result = applyHarnessMigration(process.cwd(), plan);
    runFacts.migration = result;
    if (!result.applied) { return result; }
    // The self-update re-exec child inherits the environment: it plans no
    // migration of its own (the repo is migrated by then) but still owns the
    // end-of-run report and the alias deferral, so it must know what happened.
    process.env[HARNESS_MIGRATION_RESULT_ENV] = JSON.stringify(result);
    if (result.promotedInstructions) {
      sink.step('AGENTS.md creado desde CLAUDE.md; CLAUDE.md borrado (Claude Code lee AGENTS.md de forma nativa).');
    }
    if (result.movedSkills.length > 0) {
      sink.step(`${result.movedSkills.length} skill(s) movidas a ${SKILLS_CANONICAL_DIR}/: ${result.movedSkills.join(', ')}`);
    }
    if (result.archivedSkills.length > 0) {
      sink.warn(`${result.archivedSkills.length} skill(s) archivadas en ${MIGRATION_BACKUP_DIR}/skills/ porque ${SKILLS_CANONICAL_DIR} ya tenía ese nombre: ${result.archivedSkills.join(', ')}`);
    }
    if (result.archivedLegacyHook) {
      sink.step(`Hook legacy .claude/hooks/personality-reinject.js archivado en ${MIGRATION_BACKUP_DIR}/hooks/.`);
    }
    if (result.repointedSettingsHook) {
      sink.step('.claude/settings.json: comando del hook apuntado a .agents/hooks/personality-reinject.mjs (solo esa ruta; permisos intactos).');
    }
    if (result.unindexedFiles > 0) {
      sink.step(`${result.unindexedFiles} entrada(s) de .claude/skills quitadas del índice de git (solo el índice; el contenido ya vive en ${SKILLS_CANONICAL_DIR}/).`);
    }
    if (result.ignoredEntriesAdded.length > 0) {
      sink.step(`.gitignore: añadido ${result.ignoredEntriesAdded.join(', ')}.`);
    }
    tui.log.message(`  Copia de seguridad: ${MIGRATION_BACKUP_DIR}/ (gitignored). Revísala antes de borrarla.`);
    pageNote('info', `Copia de seguridad: ${MIGRATION_BACKUP_DIR}/ (gitignored). Revísala antes de borrarla.`);
    return result;
  }
  catch (error) {
    tui.log.error(error instanceof Error ? error.message : String(error));
    tui.log.warn('El update se detuvo ANTES de tocar nada. Resuelve lo anterior y vuelve a correr `bun sync`.');
    pageNote('error', error instanceof Error ? error.message : String(error));
    throw Object.assign(new Error('El update se detuvo ANTES de tocar nada.'), { name: 'UpdaterAbort', exitCode: 1 });
  }
}

// --- PAGE (installer-ui delivery 2) ---
/** The page of this run, when it opened; the error handler closes it too. */
let activeUi: UpdaterUi | null = null;
/** A line of output that bypasses the sink (migration block), mirrored into the page. */
function pageNote(level: 'info' | 'warn' | 'error', text: string): void {
  activeUi?.notice(level, text);
}

/** Closes the page (summary saved, server stopped) once; safe to call with no page. */
async function closeUi(status: 'done' | 'done-with-pending' | 'failed' | 'aborted', exit: number): Promise<void> {
  const ui = activeUi;
  activeUi = null;
  if (!ui) { return; }
  try {
    const saved = await ui.finish(status, exit);
    if (saved) { tui.log.info(`Resumen guardado en ${pc.cyan(saved)}`); }
  }
  catch { /* closing the page never changes the run's exit */ }
}

// --- SINK ---
function abortOnCancel<T>(v: T | symbol): T {
  // A plain `typeof` narrowing: an adopted app resolves `@clack/prompts` to a
  // newer minor whose `isCancel` guard no longer narrows `T | symbol` to `T`.
  if (typeof v === 'symbol' || tui.isCancel(v)) {
    throw Object.assign(new Error('Aborted by user.'), { name: 'ExitPromptError' });
  }
  return v;
}

/**
 * Today's terminal sink. With the page open it keeps printing every log line
 * and asks a question only when no page has been connected for 10 s; `signal`
 * then cancels the prompt the moment the page answers first (owner answer Q6).
 */
function buildSink(signal: () => AbortSignal | undefined = () => undefined): ReportSink {
  return {
    phase: (n, label) => tui.phaseHeader(n, label),
    subphase: (label) => {
      const text = `── ${label} ──`;
      process.stdout.write(`\n${pc.dim(pc.cyan(text))}\n\n`);
    },
    step: msg => tui.log.info(msg),
    warn: msg => tui.log.warn(msg),
    error: msg => tui.log.error(msg),
    spinner: () => tui.spinner(),

    confirm: async (message, defaultValue = false) => {
      const r = await tui.confirm({ message, initialValue: defaultValue, signal: signal() });
      return abortOnCancel<boolean>(r);
    },

    pickScopes: async (scopes) => {
      if (scopes.length === 0) { return []; }
      const options = scopes.map(s => ({
        value: s.name,
        label: `${s.name} (${s.changedCount} cambiados${s.divergedCount > 0 ? `, ${s.divergedCount} divergente${s.divergedCount > 1 ? 's' : ''}` : ''})`,
      }));
      const r = await tui.multiselect({ message: 'Selecciona componentes a revisar:', options, required: false, signal: signal() });
      return abortOnCancel<string[]>(r);
    },

    pickScopeStrategy: async (scope, stats) => {
      const divergedSuffix = stats.divergedCount > 0
        ? `, ${stats.divergedCount} divergente${stats.divergedCount > 1 ? 's' : ''}`
        : '';
      const locSuffix = (stats.addedTotal || stats.removedTotal)
        ? `, +${stats.addedTotal}/-${stats.removedTotal} líneas`
        : '';
      const r = await tui.select({
        message: `${scope} (${stats.changedCount} archivo(s)${divergedSuffix}${locSuffix}) — cómo proceder?`,
        options: [
          { value: 'all', label: `aceptar todos (${stats.changedCount})` },
          { value: 'pick', label: 'elegir individualmente' },
          { value: 'skip', label: 'saltar scope completo' },
        ],
        initialValue: 'all',
        signal: signal(),
      });
      return abortOnCancel<string>(r) as 'all' | 'pick' | 'skip';
    },

    pickFiles: async (scope, files) => {
      if (files.length === 0) { return []; }
      const options = files.map(f => ({ value: f.entry.path, label: f.label, hint: f.entry.classification }));
      const r = await tui.multiselect({ message: `Selecciona archivos en ${scope}:`, options, required: false, signal: signal() });
      const selected = new Set(abortOnCancel<string[]>(r));
      return files.filter(f => selected.has(f.entry.path)).map(f => f.entry);
    },

    pickIgnoreLines: async (file, options) => {
      if (options.length === 0) { return []; }
      // Collapse pattern+negation ladders (e.g. the `.context/PBI/` gitignore
      // ladder) into ONE all-or-nothing option: applying the exclusion without
      // its `!` re-inclusions (or vice versa) would corrupt what git tracks.
      const byValue = new Map(options.map(o => [o.value, o]));
      const groups = groupIgnoreLines(options.map(o => o.value));
      const opts = groups.map((g) => {
        if (!g.atomic) {
          const o = byValue.get(g.lines[0])!;
          return { value: o.value, label: o.label };
        }
        return {
          value: g.lines.join('\n'),
          label: `${g.lines[0]}  (+${g.lines.length - 1} línea(s) ligadas — todo o nada)`,
        };
      });
      const initialValues = groups
        .filter(g => g.lines.every(l => byValue.get(l)?.checked))
        .map(g => (g.atomic ? g.lines.join('\n') : g.lines[0]));
      const r = await tui.multiselect({
        message: `${file} — líneas nuevas en upstream (no en tu archivo):`,
        options: opts,
        initialValues,
        required: false,
        signal: signal(),
      });
      // Expand atomic groups back into their individual lines for the core.
      return abortOnCancel<string[]>(r).flatMap(v => v.split('\n'));
    },

    pickPackageJsonKeys: async (file, section, keys) => {
      if (keys.length === 0) { return []; }
      const r = await tui.multiselect({
        message: `${file} → ${section}: claves nuevas en upstream (se agregan sin tocar las tuyas):`,
        options: keys.map(k => ({ value: k.value, label: k.label })),
        initialValues: keys.filter(k => k.checked).map(k => k.value),
        required: false,
        signal: signal(),
      });
      return abortOnCancel<string[]>(r);
    },

    resolvePackageJsonKey: async (file, section, key, drift) => {
      const body = `=== Tu versión (local) ===\n${drift.localValue}\n\n=== Versión del boilerplate (upstream) ===\n${drift.upstreamValue}`;
      tui.note(body, `${file} → ${section}.${key}`);
      const r = await tui.select({
        message: `${section}.${key} difiere — qué hacemos?`,
        options: [
          { value: 'mine', label: 'Mantener la mía (predeterminado)' },
          { value: 'theirs', label: 'Actualizar a la del boilerplate' },
          { value: 'skip', label: 'Decidir después (preguntar de nuevo)' },
        ],
        initialValue: 'mine',
        signal: signal(),
      });
      return abortOnCancel<string>(r) as 'theirs' | 'mine' | 'skip';
    },

    resolveDiverged: async (entry, diff) => {
      const body = `=== Cambios upstream ===\n${diff.templateDiff.trim() || '(sin diff)'}\n\n=== Tus cambios locales ===\n${diff.localDiff.trim() || '(sin diff)'}`;
      tui.note(body, `Divergencia en ${entry.path}`);
      const r = await tui.select({
        message: 'Cómo resolver?',
        options: [
          { value: 'skip', label: 'skip (predeterminado — preservar tu version)' },
          { value: 'theirs', label: 'theirs (descartar locales, usar upstream)' },
          { value: 'mine', label: 'mine (conservar tu version explicitamente)' },
        ],
        initialValue: 'skip',
        signal: signal(),
      });
      return abortOnCancel<string>(r) as 'skip' | 'theirs' | 'mine';
    },

    confirmDelete: async (entry) => {
      const r = await tui.confirm({ message: `Eliminar ${entry.path} localmente? (upstream lo borro)`, initialValue: false, signal: signal() });
      return abortOnCancel<boolean>(r);
    },

    showDiff: async (entry, diff) => {
      const isNew = entry.classification === 'new-upstream';
      const ask = await tui.confirm({
        message: isNew
          ? `Ver preview de contenido upstream para ${entry.path}?`
          : `Ver diff de ${entry.path} antes de aplicar?`,
        initialValue: false,
      });
      if (!abortOnCancel<boolean>(ask)) { return; }

      const PREVIEW_LIMIT = 40;
      const DIFF_LIMIT = 80;

      let body: string;
      let title: string;
      let limit: number;

      if (isNew) {
        title = `Nuevo archivo: ${entry.path}`;
        body = diff.templateDiff.trim() || '(contenido vacío)';
        limit = PREVIEW_LIMIT;
      }
      else {
        title = `Diff: ${entry.path}`;
        const t = diff.templateDiff.trim() || '(sin diff)';
        const l = diff.localDiff.trim() || '(sin diff)';
        body = `=== Upstream (template) ===\n${t}\n\n=== Local ===\n${l}`;
        limit = DIFF_LIMIT;
      }

      // Strip ANSI to render cleanly inside clack note box.
      // eslint-disable-next-line no-control-regex
      const plain = body.replace(/\x1B\[[0-9;]*m/g, '');
      const lines = plain.split('\n');
      const truncated = lines.length > limit;
      const shown = truncated
        ? `${lines.slice(0, limit).join('\n')}\n... ${lines.length - limit} línea(s) más`
        : plain;

      tui.note(shown, title);

      if (truncated) {
        const openExternal = await tui.confirm({
          message: 'Abrir contenido completo en editor externo?',
          initialValue: false,
        });
        if (abortOnCancel<boolean>(openExternal)) {
          const tmp = path.join(os.tmpdir(), `upex-diff-${process.pid}-${Date.now()}.txt`);
          fs.writeFileSync(tmp, plain);
          const editor = process.env.EDITOR || process.env.VISUAL || (process.platform === 'win32' ? 'notepad' : 'less');
          try { spawnSync(editor, [tmp], { stdio: 'inherit' }); }
          catch { tui.log.warn(`No se pudo abrir ${editor}. Contenido en: ${tmp}`); return; }
          finally {
            try { fs.rmSync(tmp, { force: true }); }
            catch { /* ignore */ }
          }
        }
      }
    },
  };
}

// --- MAIN ---
/**
 * Why the updater must not run from `cwd`, or null when it may.
 *
 * Everything the updater keeps between runs is gitignored and cwd-relative:
 * the `.backups/` that `--rollback` restores, the `.template/` markers and the
 * doctrine ledger, the single-use prompts under `.agents/prompts/`. Run from a
 * linked worktree, all of it lands in the worktree and dies with it, and the
 * next run in the primary sees none of it. So the updater runs in the primary
 * checkout only.
 */
export function worktreeRefusal(cwd = process.cwd()): string | null {
  const roots = checkoutRoots(cwd);
  if (roots === null || !roots.linked) { return null; }
  return 'Este checkout es un worktree. `bun sync` guarda backups (para --rollback), marcadores y prompts '
    + 'dentro del checkout, y en un worktree se pierden al borrarlo. Ejecuta `bun sync` en el checkout '
    + `principal: ${roots.primaryRoot}`;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  noticeRenamedCommand();

  if (parsed.help) { process.stdout.write(HELP_TEXT); process.exit(0); }
  const refusal = worktreeRefusal();
  if (refusal !== null) {
    tui.log.error(refusal);
    tui.outro(ABORTED_OUTRO);
    process.exit(1);
  }
  if (parsed.rollback) { rollbackFromBackup(); process.exit(0); }
  if (parsed.listSkills) { await listAvailableSkills(); process.exit(0); }

  // The page opens on a real terminal with a screen; CI, a pipe, an agent or
  // SSH keep today's terminal flow, and so does `--headless`. A self-update
  // re-exec child picks up the page its parent opened (installer-ui plan §5-§6).
  let terminalSignal: AbortSignal | undefined;
  const terminalSink = buildSink(() => terminalSignal);
  try {
    activeUi = await startUpdaterUi({
      argv: process.argv.slice(2),
      repoRoot: process.cwd(),
      repoName: path.basename(process.cwd()),
      version: CLI_VERSION,
      terminal: terminalSink,
      setTerminalSignal: (sig) => { terminalSignal = sig; },
      onTerminalCancel: () => {
        tui.cancel('Aborted by user.');
        void closeUi('aborted', 130).then(() => process.exit(130));
      },
      diffFor: entry => buildPairedDiff(entry, UPSTREAM_DIR, process.cwd()),
      groupIgnoreLines: lines => groupIgnoreLines(lines),
      print: line => tui.log.info(line),
    });
  }
  catch (err) {
    tui.log.warn(`No se pudo abrir la página (${err instanceof Error ? err.message : String(err)}); la corrida sigue en la terminal.`);
  }
  const ui = activeUi;

  // PREFLIGHT (installer-ui preflight.md §3): what would fail halfway, in seconds.
  const migrationRows = (): PreflightCheck[] => {
    const plan = planHarnessMigration();
    if (!plan.needed && plan.blockers.length === 0) { return []; }
    return [{ id: 'harness-migration', group: ui?.lang === 'en' ? 'This machine' : 'Esta máquina', label: ui?.lang === 'en' ? 'Cross-harness migration' : 'Migración cross-harness', value: ui?.lang === 'en' ? 'pending' : 'pendiente', state: 'info', msg: describeHarnessMigration(plan).join(' · '), neededBy: 'fetch' }];
  };
  const preflightOpts = { cwd: process.cwd(), templateRepo: TEMPLATE_REPO, lockFile: VERSION_FILE, lang: ui?.lang ?? 'es' as const, extra: migrationRows() };
  const pre = await runUpPreflight(preflightOpts);
  printPreflight(pre);
  if (ui) {
    if (await ui.preflight(pre, async () => runUpPreflight(preflightOpts)) === 'abort') {
      tui.outro(ABORTED_OUTRO);
      await closeUi('aborted', 1);
      process.exit(1);
    }
  }
  else if (pre.verdict === 'block') {
    tui.outro(ABORTED_OUTRO);
    process.exit(pre.checks.some(c => c.id === 'git-version' && c.state === 'block') ? 2 : 1);
  }

  // No terminal on stdin (CI, a pipe, an agent's shell) and no explicit mode:
  // the Phase 3 multi-select would hang forever. Default to --auto and say so.
  // A page opened with `--ui` answers the questions itself, so it keeps them.
  if (!ui && !parsed.auto && !parsed.force && !parsed.interactive && !process.stdin.isTTY) {
    parsed.auto = true;
    tui.log.info('stdin no es una terminal: se asume --auto (pasa --interactive para conservar los prompts).');
  }
  const nonInteractive = parsed.auto || parsed.force;

  // Filter components if sub-commands passed (e.g. `bun sync scripts`).
  let components = COMPONENTS;
  if (parsed.commands.length > 0 && !parsed.commands.includes('all')) {
    const requested = new Set(parsed.commands);
    components = COMPONENTS.filter(c => requested.has(c.name));
    if (components.length === 0) {
      tui.log.error('Ningun componente valido. Usa --help.');
      process.exit(1);
    }
  }

  // --skill a,b,c filter — narrow `skills` component to selected subdirs.
  if (parsed.skills !== null) {
    components = await resolveSkillFilter(parsed.skills);
  }

  const sink = ui?.sink ?? terminalSink;

  // Cross-harness migration: runs BEFORE any component is synced, on purpose.
  // A repo scaffolded when instructions lived in CLAUDE.md and skills in
  // .claude/skills/ must reach the canonical layout FIRST: AGENTS.md is on the
  // watchlist (never synced), so nothing downstream would ever create it, and
  // the compatibility hook refuses a real .claude/skills directory. Idempotent:
  // a migrated repo plans nothing. Under --dry-run it reports the plan only.
  // In the self-update re-exec child the plan is empty (already migrated), and
  // the parent's result arrives through the environment instead.
  const migration = runHarnessMigration(sink, parsed.dryRun) ?? readHarnessMigrationResultFromEnv();
  if (migration?.applied && runFacts.migration === null) { runFacts.migration = migration; }
  // What the preflight just wrote is the updater's own dirt: the dirty-tree
  // guard in runUpdate (and in the self-update re-exec child) must not refuse
  // a tree that was clean before `bun sync` started.
  const updaterOwnedPaths = migration ? harnessMigrationTouchedPaths(migration) : [];
  // Lock cursor BEFORE this run advances it: the parity prompt names both shas.
  const priorLockSha = readLock(process.cwd()).templateCommit;
  // Upstream watchlist + the project's own `updater.protected_paths`. Feeds the
  // never-overwrite rule (bootstrapOnlyPaths), the sparse checkout and the
  // drift rows below.
  const watchlist = resolveProtectedWatchlist(process.cwd(), msg => sink.warn(msg));

  const cfg: UpdaterConfig = {
    templateRepo: TEMPLATE_REPO,
    cliVersion: CLI_VERSION,
    tempDir: TEMP_DIR,
    versionFile: VERSION_FILE,
    components,
    ignoreFiles: ['.gitignore', '.prettierignore'].map(p => ({ path: p, sentinel: '# ===== Synced from boilerplate' })),
    // Append-only per section: upstream-only keys are added, same-key/
    // different-value follows the run mode (`--force` takes upstream, `--auto`
    // keeps the project value and the parity report gets a row per key,
    // `--interactive` prompts). `dependencies` is here because the `cli`
    // component is synced wholesale and imports picocolors / yaml / boxen /
    // cli-table3 / figures / @clack/prompts / @inquirer/prompts at RUNTIME,
    // all declared only there — syncing the code without the package leaves
    // `bun sync` crashing on import. `lint-staged` is here because
    // `.husky/pre-commit` shells out to `bunx lint-staged`, which reads its
    // config from this file.
    packageJsonSpecs: [
      { path: 'package.json', sections: ['scripts', 'devDependencies', 'dependencies', 'lint-staged'] },
    ],
    deprecatedFiles: DEPRECATED_FILES,
    // Every watched path is project-owned inside a synced component too:
    // delivered once when missing, never overwritten (`.husky/pre-push`, a
    // path from `updater.protected_paths`). Paths no component owns are
    // simply never walked.
    bootstrapOnlyPaths: [
      '.agents/project.yaml',
      '.agents/jira-fields.json',
      '.agents/jira-workflows.json',
      '.agents/jira-link-types.json',
      '.agents/jira-required.yaml',
      // The auth ADAPTER (buildAuthPayload / extractTokenFromResponse /
      // environments). Delivered when missing, then owned by the project. Its two synced neighbours —
      // scripts/lib/api-login-core.ts (the CLI) and scripts/api-login.ts (the
      // entry) — carry every upstream improvement, so nothing forces a project
      // to re-adapt to get them.
      'scripts/api-login.project.ts',
      // The project-owned overlay of the shipped `iql-context` skill: local
      // rules and exceptions to the methodology index. The skill body and its
      // other references keep syncing; this file is delivered once when
      // missing, then never touched (D6 of the context-skills deck). A
      // consumer's own `<aspect>-context/` skills need no entry: they are
      // project-local by construction (`isProjectLocalSkillPath`).
      '.agents/skills/iql-context/references/project-overrides.md',
      ...watchlist.map(e => e.path),
    ],
    // A kept protected file keeps its own test: upstream's `.test.*` sibling
    // asserts upstream's copy (testSiblingsToHoldBack in ./lib/updater-drift.ts).
    holdTestSiblingsOf: watchlist.map(e => e.path),
    // Files inside a synced component that must NEVER be delivered or
    // overwritten by the sync: the generated surfaces (see GENERATED_PATHS).
    // CLAUDE.md is the project's own when it has one, REGISTRY.md is rebuilt
    // by makeSkillsRegistryHook.
    //
    // `scripts/api-login.ts` left this list when the api-login split landed:
    // the project-specific half now lives in `scripts/api-login.project.ts`
    // (bootstrapOnlyPaths above) and the CLI in `scripts/lib/api-login-core.ts`
    // (plainly synced, so `--profile`-class improvements reach every project).
    // The entry stays on PROTECTED_WATCHLIST, which already means "delivered
    // when missing, never overwritten": a repo scaffolded before the split
    // keeps its adapted CLI at that path and gets a drift row instead of a
    // silent replacement.
    excludePaths: [
      ...GENERATED_PATHS,
      // Upstream's own overlay carries the boilerplate's own exceptions (its
      // Git Strategy): it never travels. A project gets the stub instead.
      PROJECT_INSTRUCTIONS,
      // Its name before the `agent-` prefix: the project's own copy is moved by
      // the instructions hook, never classified by the sync.
      LEGACY_PROJECT_INSTRUCTIONS,
    ],
    // The boilerplate's own design material. `docs` is a synced component, so
    // without this every consumer project inherits our proposals and backlogs as
    // if they were framework documentation. Mirrored in TEMPLATE_EXCLUDES
    // (packages/create-agentic-qa/src/prepare.ts) — the scaffold prunes them on
    // first install and this keeps `bun sync` from putting them back.
    //
    // `.context/ADR/` needs no entry here: `.context` is not a synced component,
    // so ADRs only ever travel through the scaffold tarball, which prunes the
    // recorded ones (`ADR-<digits>-*`) and keeps the template and the README. A
    // prefix entry would drop those two as well, and with `.context` unsynced no
    // pattern is needed either; the component-registry test holds the invariant. The synced
    // linters skip a cite of a pruned ADR outside the boilerplate.
    repoOnlyPaths: [
      'docs/reports',
      // The boilerplate's own tests, fixtures and maintainer-only scripts.
      ...BOILERPLATE_TEST_PATHS,
      // The files of a harness this project does not use (ADR-0012): it
      // deleted them on purpose, so no detection path re-delivers them.
      ...unusedHarnessPaths(process.cwd()),
      // The folders and skills of a capability the project did not declare (`capabilities:`),
      // and the shared contract while none is declared.
      ...unusedCapabilityPaths(process.cwd()),
    ],
    // The boilerplate's own unit tests and snapshots, wherever they sit under
    // cli/, scripts/ and the skills (BOILERPLATE_TEST_PATTERNS).
    repoOnlyPatterns: BOILERPLATE_TEST_PATTERNS,
    // A project that still holds upstream's unedited copies of them (they
    // travelled before) loses those copies, with a backup and a row; inert in
    // the boilerplate's own checkout, where they are the source.
    ...(isBoilerplateCheckout(process.cwd()) ? {} : { cleanupRepoOnly: { paths: BOILERPLATE_TEST_PATHS, patterns: BOILERPLATE_TEST_PATTERNS } }),
    // Watchlist files are NOT synced — included in the sparse clone only so
    // the protected-drift detection can read their upstream copies.
    sparseExtraPaths: watchlist.map(e => e.path),
    selfUpdateComponent: 'cli',
    promptFile: PARITY_PROMPT_PATH,
    hooks: {
      skillsResolver: resolveTemplateSkills,
      // The page survives the re-exec: the child binds the same port and token.
      ...(ui ? { beforeReexec: ui.beforeReexec } : {}),
      // afterApply runs while the upstream clone still sits in UPSTREAM_DIR
      // (cleanup happens after). On dry-run only the read-only pieces run (env
      // keys, the parity table), nothing is regenerated or saved. Each hook is
      // isolated by composeHooks: one failure warns, never aborts the rest.
      afterApply: parsed.dryRun
        ? composeHooks(
            sink,
            async () => { runFacts.envNewKeys = computeEnvNewKeys(UPSTREAM_DIR); },
            // Read-only: records what the real run would add, writes nothing.
            makeHookMergeHook(UPSTREAM_DIR, sink, true),
            makePermissionListHook(UPSTREAM_DIR, sink, true),
            async () => { runFacts.doctrineDebt = runDoctrineLedger(process.cwd(), UPSTREAM_DIR, { dryRun: true }); },
            makeInstructionsHook(sink, true),
            // Read-only detection so the preview's table matches the real run's.
            makePbiCacheMigrationHook({ promptOutPath: path.join(process.cwd(), PBI_MIGRATION_PROMPT_PATH), dryRun: true }, sink, (fact) => { runFacts.pbiCache = fact; }),
            makeEddWorkflowsHook(sink, true, watchlist),
            makeParityHook(sink, priorLockSha, true, watchlist),
          )
        : composeHooks(
            sink,
            // Hook groups before the compat check that requires them: a
            // sync must never leave the project failing its own gates.
            makeHookMergeHook(UPSTREAM_DIR, sink, false),
            // Alias next: a Claude Code session opened right after
            // the sync must already resolve skills through `.claude/skills`.
            makeAgentCompatibilityHook(sink),
            makeKataManifestHook(sink),
            makeEddWorkflowsHook(sink, false, watchlist),
            async () => reportEddContract(process.cwd(), sink),
            // Before the compat check reads settings.json? No: after. This merge
            // only ADDS allow and deny entries, which no compatibility contract
            // asserts on (the hook groups, which one does, merged first).
            makePermissionListHook(UPSTREAM_DIR, sink, false),
            // The unresolved-doctrine ledger. Content-tracked, so unlike every
            // other watched-file nudge it survives `keep project` and clears
            // only when the section is actually written. Runs before the parity
            // hook, which folds its one row in.
            async () => { runFacts.doctrineDebt = runDoctrineLedger(process.cwd(), UPSTREAM_DIR); },
            // After the sync delivered the sections: the project's own
            // `agent-project.md` from the stub (once), and the migration row for a
            // pre-split AGENTS.md. Before the parity hook, which folds them in.
            makeInstructionsHook(sink, false),
            async () => detectEnvVarDrift(UPSTREAM_DIR, sink, nonInteractive),
            // ONE schema-driven hook for `.agents/project.yaml`, replacing the
            // two hand-written ones (`git_strategy`, `qa_epics`). The two
            // below still target `.agents/jira-required.yaml`, which is a
            // follow-up.
            async () => backfillProjectYamlFromSchema(UPSTREAM_DIR, sink, nonInteractive),
            makeYamlBackfillHook(QA_ASSIGNEE_BACKFILL, UPSTREAM_DIR, sink, nonInteractive),
            makeYamlBackfillHook(SUBTASK_WORKTYPE_BACKFILL, UPSTREAM_DIR, sink, nonInteractive),
            // Legacy git-tracked PBI cache detection: the recipe goes to its
            // file, one parity row points at it; the hook NEVER mutates the
            // git index.
            makePbiCacheMigrationHook({ promptOutPath: path.join(process.cwd(), PBI_MIGRATION_PROMPT_PATH) }, sink, (fact) => { runFacts.pbiCache = fact; }),
            // Gates after the kata manifest regeneration above, so
            // `kata:manifest:check` judges the manifest this run rebuilt.
            makeGatesHook(sink, !parsed.noGates),
            // Folds the watchlist drift (one nudge per upstream change;
            // AGENTS.md keeps the legacy CLAUDE.md marker), the compat check,
            // the gates, the migration archive and the rest into the single
            // parity report main() prints after runUpdate returns.
            makeParityHook(sink, priorLockSha, false, watchlist),
            // VERY LAST: rebuilds REGISTRY.md from whatever `.agents/skills/`
            // looks like once every other hook (parity included) has run. A
            // skill the parity hook just reported as "project edit
            // overwritten" still regenerates from the upstream content the
            // sync applied; that row's evidence tells the user to rerun this
            // same script by hand after they restore their own edit.
            makeSkillsRegistryHook(sink),
          ),
    },
  };

  // A re-exec child continues the parent's run: its intro is already on screen.
  if (process.env.UPEX_UPDATER_REEXEC !== '1') { tui.intro(tui.headline(`UPEX QA Boilerplate Updater v${CLI_VERSION}`)); }

  const summary = await runUpdate(cfg, sink, {
    auto: parsed.auto,
    dryRun: parsed.dryRun,
    rollback: false,
    force: parsed.force,
    updaterOwnedPaths,
  });

  // An aborted run has nothing to report: no table, no box, no success line.
  const aborted = summary.aborted === true;
  if (!aborted) { printEndOfRun(summary, parsed.dryRun); }
  else if (summary.selfUpdateBlocked) { reportSelfUpdateBlocked(summary.selfUpdateBlocked, summary.newHeadSha, priorLockSha); }
  if (!aborted) { await updateCommunitySkills(sink, parsed, ui?.lang ?? 'es'); }

  const verdict = runVerdict({ aborted, dryRun: parsed.dryRun, strict: parsed.strict }, runFacts.parity?.findings ?? []);
  if (verdict.reason) { tui.log.error(verdict.reason); }
  tui.outro(verdict.outro);
  if (ui) {
    const findings = runFacts.parity?.findings ?? [];
    if (!aborted) {
      ui.report({
        dryRun: parsed.dryRun,
        auto: nonInteractive,
        aborted,
        applied: summary.applied.length,
        skipped: summary.skipped.length,
        failed: summary.failed.map(f => ({ path: f.entry.path, reason: f.reason })),
        upstreamSha: summary.newHeadSha,
        surfaces: runFacts.parity?.report.surfaces ?? [],
        findings,
        prompt: runFacts.parity?.report.prompt,
        promptPath: !parsed.dryRun && (summary.promptSaved || runFacts.promptKept) ? PARITY_PROMPT_PATH : null,
        commit: !parsed.dryRun && summary.newHeadSha && (summary.applied.length > 0 || (summary.lastApplyPaths ?? 0) > 0) ? suggestCommitMessage(summary) : null,
        extraNext: runFacts.aliasDeferred ? [{ title: 'Alias de skills pendiente', text: ALIAS_DEFERRED_NEXT_STEP }] : [],
      });
    }
    const pending = (nonInteractive && summary.skipped.length > 0) || findings.length > 0;
    await closeUi(aborted ? 'aborted' : verdict.exitCode !== 0 ? 'failed' : pending ? 'done-with-pending' : 'done', verdict.exitCode);
  }
  if (verdict.exitCode !== 0) { process.exit(verdict.exitCode); }
}

/**
 * The closing step: `bunx skills update` for the community skills
 * `cli/install.ts` declares, plus `bunx skills add` for a declared project
 * skill that is not installed yet (logic and measured CLI behaviour in
 * ./lib/user-skills-update.ts). Runs once, after the sync: in a self-update
 * the parent exits with the re-exec child's code, so only the child gets here.
 * Warnings only, so neither the exit code nor `--strict` ever depends on it.
 * The lists load lazily, the way `doctor.ts` loads them: `cli/install.ts`
 * pulls the installer's prompt dependencies, which a sync must not need
 * before this point.
 */
async function updateCommunitySkills(sink: ReportSink, parsed: ParsedArgs, lang: 'es' | 'en'): Promise<void> {
  if (parsed.noSkillsUpdate || process.env[SKILLS_UPDATE_OPT_OUT_ENV] === '1') { return; }
  try {
    const { buildCommunitySkillArgs, PROJECT_LEVEL_SKILLS, USER_LEVEL_SKILLS } = await import('./install.ts');
    sink.step(lang === 'en' ? 'Community skills: checking for updates' : 'Skills de la comunidad: buscando actualizaciones');
    let declined: string[] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.template', 'installer.state.json'), 'utf8')) as { skills?: Record<string, string> };
      declined = Object.entries(raw.skills ?? {}).filter(([, v]) => v === 'declined').map(([k]) => k.replace(/^community:global:/, ''));
    }
    catch {
      declined = [];
    }
    await runSkillsUpdate({
      cwd: process.cwd(),
      declined,
      global: USER_LEVEL_SKILLS,
      project: PROJECT_LEVEL_SKILLS,
      installMissingProject: item => buildCommunitySkillArgs(item, 'project', []),
      dryRun: parsed.dryRun,
      info: msg => sink.step(msg),
      warn: msg => sink.warn(msg),
      lang,
    });
  }
  catch (err) {
    sink.warn(`skills update: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Terminal rows of the preflight: nothing when all is clear (today's output), every warn and block otherwise. */
function printPreflight(pre: PreflightResult): void {
  for (const c of pre.checks) {
    if (c.state !== 'warn' && c.state !== 'block') { continue; }
    const text = `${c.label}${c.value && c.value !== '-' ? ` (${c.value})` : ''}: ${plainMsg(c.msg ?? '')}`;
    if (c.state === 'block') { tui.log.error(text); }
    else { tui.log.warn(text); }
  }
}

// Guarded so tests can import COMPONENTS and the pure helpers above
// (extractIndentedYamlBlock, insertBlockAtEndOfSection) without kicking off a sync.
if (import.meta.main) {
  sweepStaleCloneDirs();
  // Every process.exit passes here (Ctrl-C at a prompt, UpdaterAbort, a throw,
  // a terminal cancel, an empty selection), so none of them leaves the clone.
  // rmSync is synchronous, which an exit listener requires. SIGINT / SIGTERM
  // would kill the process without an exit event: turn them into one, with the
  // shell's exit codes. A SIGKILL is the startup sweep's job.
  process.on('exit', () => cleanupTempDir(TEMP_DIR));
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => process.exit(code));
  }
  main().catch(async (err: unknown) => {
    if (err instanceof Error && err.name === 'ExitPromptError') {
      tui.cancel('Aborted by user.');
      await closeUi('aborted', 130);
      process.exit(130);
    }
    if (err instanceof Error && err.name === 'UpdaterAbort') {
      await closeUi('aborted', 1);
      process.exit(1);
    }
    tui.log.error(err instanceof Error ? err.message : String(err));
    activeUi?.notice('error', err instanceof Error ? err.message : String(err));
    await closeUi('failed', 1);
    process.exit(1);
  });
}
