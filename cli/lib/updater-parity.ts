/**
 * @fileoverview Parity report after `bun sync`: ONE table of what still
 * differs from upstream per surface, with concrete evidence, and ONE prompt the
 * user hands to their AI so every row gets a decision (keep project | take
 * upstream | merge) BEFORE anything is edited.
 *
 * Inputs are collected by the wrapper at afterApply time, while the upstream
 * clone is still on disk:
 *
 *  - protected watchlist entries that drifted this run (`updater-drift.ts`);
 *  - the compatibility check (`checkAgentCompatibility`): its errors are the
 *    only BLOCKING findings, and the MCP set errors are folded per host. When a
 *    compat error and a watched-file drift name the SAME path, they fold into
 *    one row (compat evidence first, drift evidence appended);
 *  - skills the cross-harness migration archived because `.agents/skills/`
 *    already owned the name (this run's, plus any archive dir entry that has
 *    not been nudged yet; one marker per skill under `.template/upstream-sha/`);
 *  - the retired command-alias overlay when a project still has one (one
 *    informational row), and every project command the compat hook moved
 *    aside because it carried a skill's name (one informational row each);
 *  - components held back this run, with their lock commits;
 *  - `.env` keys upstream documents and the project lacks;
 *  - the `git_strategy` provenance stamp in `.agents/project.yaml`.
 *
 * Rules: no finding without evidence (a heading, a key, a server id, a count);
 * ids are sequential per run; the prompt speaks in headings and sections,
 * never in rule numbers. Full diffs go to the saved file, never to the terminal.
 * A `merge` on a watched file always says what to port and what to keep (the
 * upstream additions vs the project-only keys or sections); a structural
 * (identity) file compares keys only and fires, labelled `informational`, for
 * upstream additions alone. Every row also says which copy is on disk now
 * (`kept` / `overwritten`), a kept file whose upstream hunk is a PREREQUISITE
 * for another file of the same release blocks and says so
 * (`PATH_PREREQUISITES`), and a dry-run marks the rows the apply step resolves
 * by itself.
 */

import type { CompatibilityErrorGroup } from './agent-compatibility.ts';
import type { MapStatus } from './context-maps.ts';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { parse as parseYaml } from 'yaml';

import { stripJsonComments } from './agent-compatibility-contracts.ts';
import { compatibilityErrorGroup, HARNESS_COMMAND_DIRS, RETIRED_COMMAND_ALIAS_OVERLAY, SHADOWING_COMMANDS_BACKUP_DIR } from './agent-compatibility.ts';
import { hasDeepWalk, SCHEMA_SOURCE, schemaExemptions, walkGovernedFile } from './agents-schema.ts';
import { contextMapAdvice, contextMapStatuses, mapRelPath } from './context-maps.ts';
import { HARNESS_LEVEL_MCPS } from './harness-level-mcps.ts';
import { declaredHarnesses } from './harness-selection.ts';
import { harvestSecretValues, holdsEnvValues, readSecretValues, redactAll, redactSecretText } from './ui/redaction.ts';
import { CLAUDE_SETTINGS_FILE, DECLINED_DENIES_KEY, DECLINED_HOOKS_KEY, OPENCODE_SETTINGS_FILE, opencodeDenyGap } from './updater-settings';

// ============================================================================
// TYPES
// ============================================================================

export type ParitySurface = 'instructions' | 'skills' | 'hooks' | 'mcp' | 'env' | 'components' | 'package' | 'git' | 'gates';

/**
 * `take upstream` is reserved for content the project lacks entirely. A row
 * whose evidence names something only the project has (a server, a key, a
 * heading, an edit) suggests `merge`: following `take upstream` literally
 * there would delete it.
 */
export type ParitySuggestion
  = 'keep project' | 'take upstream' | 'merge' | 'run agents:compat' | 'decide';

export interface ParityFinding {
  id: number
  surface: ParitySurface
  path: string
  /** Concrete, scannable: headings, keys, server ids, counts. Never a diff. */
  evidence: string
  suggested: ParitySuggestion
  /**
   * Blocking = a failed compatibility contract, or a kept file whose upstream
   * hunk is a prerequisite for another file of the same release
   * (`PATH_PREREQUISITES`). Ordinary watched-file drift never blocks.
   */
  blocking: boolean
  /**
   * Which copy is on disk right now: `kept` = the project's (a protected or
   * project-declared path, never overwritten), `overwritten` = upstream's (the
   * project's version is in the named backup). Absent when the row is not a
   * contest between two copies of the same file (env keys, gates, held-back
   * components, a retired overlay).
   */
  side?: 'kept' | 'overwritten'
  /** Full paired diff, written to the saved file under the finding's heading. */
  diff?: string
  /** Plain-text detail (gate output, the two package.json values), written to the saved file when there is no diff. */
  detail?: string
  /** A follow-up the saved file repeats under the row (how to keep a merge on the next sync). */
  note?: string
}

/** A row about the instruction sections (`makeInstructionsHook`): the `agent-project.md` stub, a pre-split AGENTS.md. Never blocking. */
export interface InstructionRowInput {
  path: string
  evidence: string
  suggested: ParitySuggestion
  /** Set when the row is a contest between two copies (`ParityFinding.side`). */
  side?: 'kept' | 'overwritten'
  /** Repeated under the row in the saved file (the old-heading map). */
  note?: string
}

/** A synced file the project had edited that this run overwrote (`RunSummary.localEditsOverwritten`). */
export interface LocalEditInput {
  path: string
  component: string
  /** Absolute path of the pre-write backup copy, or null when none was written. */
  backupPath: string | null
}

export interface PackageJsonKeptInput {
  file: string
  section: string
  key: string
  localValue: string
  upstreamValue: string
}

/** Outcome of one quality gate the wrapper ran after the apply (`types:check`, `lint:check`). */
export interface GateResult {
  script: string
  status: 'pass' | 'fail' | 'timeout' | 'error'
  exitCode: number | null
  /** Seconds the gate took. */
  seconds: number
  errorCount: number
  /** The first error lines of the output, already trimmed. */
  firstErrors: string[]
  /** Repo-relative paths named by the errors that THIS run applied. */
  failingApplied: string[]
  /** Complete combined output, for the saved file. */
  output: string
}

export interface ParityDriftInput {
  path: string
  reason: string
  /** Compare keys only (project identity file): a row for upstream additions, none for value differences. */
  structural?: boolean
  /** `project` = declared in `updater.protected_paths`: a synced component file, so its row sits on Skills or Componentes. */
  source?: 'upstream' | 'project'
}

export interface HeldBackComponent {
  component: string
  lockCommit: string | null
  /** Upstream deletions of unedited copies left unconfirmed (`--auto`, a skipped scope or an unselected file). */
  deletions?: string[]
  /** Other entries skipped this run (an unselected file, a declined two-sided change). */
  skipped?: string[]
  /** Entries whose write failed. */
  failed?: string[]
}

/** An upstream deletion settled by keeping the file (`RunSummary.keptDeletions`). */
export interface KeptDeletionInput {
  path: string
  reason: 'answered' | 'edited'
}

function listPaths(label: string, paths: readonly string[] | undefined): string | null {
  if (!paths || paths.length === 0) { return null; }
  const shown = paths.slice(0, 3).join(', ');
  return `${paths.length} ${label}: ${shown}${paths.length > 3 ? ` +${paths.length - 3} more` : ''}`;
}

/** `agent-compatibility@d6da55a (1 upstream deletion awaiting confirmation: <path>)`. */
function describeHeldBack(h: HeldBackComponent): string {
  const at = `${h.component}@${h.lockCommit ? h.lockCommit.slice(0, 7) : 'no lock'}`;
  const why = [
    listPaths('upstream deletion(s) awaiting confirmation', h.deletions),
    listPaths('skipped', h.skipped),
    listPaths('failed', h.failed),
  ].filter((p): p is string => p !== null);
  return why.length > 0 ? `${at} (${why.join('; ')})` : at;
}

export interface ParityInput {
  /** Project root (the consumer repo). */
  root: string
  /** Upstream clone directory, still on disk during afterApply. */
  upstreamDir: string
  /** Watchlist entries that drifted this run (already filtered by the sha markers). */
  drift: ParityDriftInput[]
  /** `checkAgentCompatibility().errors`. */
  compatErrors: string[]
  /** `checkAgentCompatibility().warnings`: one informational row each, never blocking. */
  compatWarnings?: string[]
  /** Skills to report as archived (names only); see `archivedSkillsToReport`. */
  archivedSkills: string[]
  /** Directory holding the archived skills (`<MIGRATION_BACKUP_DIR>/skills`). */
  archivedSkillsDir: string
  heldBack: HeldBackComponent[]
  /** Keys upstream `.env.example` documents that the project's `.env` / `.env.example` lack. */
  envNewKeys: string[]
  /** Permission allow-list entries the additive merge added to `.claude/settings.json`. */
  allowListAdded?: string[]
  /** `permissions.deny` entries the same merge appended this run. */
  denyListAdded?: string[]
  /** Upstream deny entries the project lacks and declined through `updater.declined_denies`. */
  denyListDeclined?: string[]
  /** Hook commands the additive hook merge appended to `.claude/settings.json` (`formatHookCommand`). */
  hooksAdded?: string[]
  /** Upstream hook commands the project lacks and declined through `updater.declined_hooks`. */
  hooksDeclined?: string[]
  /** Upstream hook commands not appended because the script they run is missing in the project. */
  hooksSkipped?: string[]
  /** Keys `.claude/settings.json` repeated, folded into one list by the hook merge. */
  settingsDuplicatesFolded?: string[]
  /** Evidence for the unresolved-doctrine ledger row (`runDoctrineLedger`), when there is debt. */
  doctrineDebt?: string | null
  /** The file that row is about. Defaults to `AGENTS.md` (`DOCTRINE_FILE`). */
  doctrineFile?: string
  /** Critical-rule lines the kept `AGENTS.md` must take from upstream (`ruleLinesFinding`), folded onto the same row. */
  ruleLines?: { evidence: string, note: string } | null
  /** Rows from the instruction-sections hook (`InstructionRowInput`). */
  instructionRows?: InstructionRowInput[]
  /** Project-edited synced files this run overwrote. */
  localEdits?: LocalEditInput[]
  /** Upstream deletions settled this run by keeping the file. */
  keptDeletions?: KeptDeletionInput[]
  /** `package.json` keys kept at the project's value while upstream differs. */
  packageJsonKept?: PackageJsonKeptInput[]
  /** `package.json` keys appended this run (planned, on a dry-run): a script whose target file is absent becomes a row. */
  packageJsonAppended?: { file: string, section: string, key: string, value: string }[]
  /** Test siblings of kept protected files the run held back (`testSiblingsToHoldBack`). */
  testSiblingsHeldBack?: { path: string, protectedPath: string }[]
  /** Upstream's unedited copies of boilerplate-only files the run removed (`cleanupBoilerplateCopies`). */
  boilerplateCopiesRemoved?: string[]
  /** Boilerplate-only paths the project holds that the cleanup kept, with why. */
  boilerplateCopiesKept?: { path: string, reason: 'edited' | 'protected' | 'unverified' | 'imported', by?: string }[]
  /** Absolute backup directory of the removed copies. */
  boilerplateCleanupBackup?: string | null
  /** Protected updater files an older parent overwrote during the self-update (`repairParentOverwrites`). */
  selfUpdateRepair?: { restored: string[], unloadable: string[], backupDir: string | null } | null
  /** The run applied nothing: a target the upstream clone holds is one the real run delivers. */
  dryRun?: boolean
  /** Quality gates run after the apply; only failed / timed-out ones become rows. */
  gates?: GateResult[]
  /** Project commands the compat hook moved to `SHADOWING_COMMANDS_BACKUP_DIR` this run. */
  shadowingCommandsMoved?: string[]
  /** A legacy git-tracked `.context/PBI/` cache (see `updater-pbi.ts`): one row, the recipe in its file. */
  pbiCache?: PbiCacheInput | null
  /** Context map states; defaults to reading them from `root` (`contextMapStatuses`). */
  contextMaps?: MapStatus[]
  /** Shared-profile keys in the project's playwright-cli config; defaults to reading `root` (`legacyPlaywrightProfileKeys`). */
  playwrightProfileKeys?: string[]
  /** Disk-profile lines in the project's skills and instructions; defaults to scanning `root` (`browserProfileDrift`). */
  browserProfileSites?: BrowserProfileSite[]
  /** Prerequisite declarations, keyed by repo-relative path. Defaults to `PATH_PREREQUISITES`. */
  prerequisites?: Record<string, PathPrerequisite>
  /** Which shipped skill reads which top-level config block. Defaults to `CONFIG_BLOCK_READERS`. */
  configBlockReaders?: Record<string, Record<string, ConfigBlockReader>>
}

export interface PbiCacheInput {
  /** Tracked paths outside the committed allowlist. */
  tracked: number
  /** Repo-relative path of the saved migration recipe. */
  recipePath: string
  /** Of those, how many sit under a `test-specs/` directory (`[COMMIT]` tier everywhere else). */
  testSpecs?: number
}

export interface ParityMeta {
  templateRepo: string
  upstreamSha: string
  lockSha: string
  /** Repo-relative path of the saved prompt file (named inside the prompt). */
  promptFile: string
  /** `--dry-run`: mark the rows the apply step is expected to resolve by itself. */
  dryRun?: boolean
}

export type SurfaceState = 'ok' | 'warn' | 'blocked';

export interface SurfaceRow {
  surface: ParitySurface
  label: string
  state: SurfaceState
  cell: string
}

export interface ParityReport {
  /** One row per surface, in `SURFACE_ORDER`; the wrapper renders them with `tui.table`. */
  surfaces: SurfaceRow[]
  prompt: string
  fileBody: string
}

// ============================================================================
// CONSTANTS
// ============================================================================

export const PARITY_PROMPT_PATH = path.join('.agents', 'prompts', 'parity-plan.md');
/** One marker per archived skill, next to the watchlist sha markers (gitignored). */
const ARCHIVED_SKILL_MARKER_DIR = path.join('.template', 'upstream-sha');

const MCP_HOST_FILE: Record<string, string> = {
  claude: '.mcp.json',
  opencode: 'opencode.jsonc',
  codex: '.codex/config.toml',
  pi: '.pi/mcp.json',
};

/** Order of the surfaces in every table. */
/** Every task command under the project's `lint-staged` key, or none when absent or unreadable. */
function readLintStagedCommands(root: string): string[] {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { 'lint-staged'?: Record<string, unknown> };
    return Object.values(pkg['lint-staged'] ?? {}).flatMap(v => (Array.isArray(v) ? v : [v])).filter((c): c is string => typeof c === 'string');
  }
  catch { return []; }
}

export const SURFACE_ORDER: ParitySurface[] = ['instructions', 'skills', 'hooks', 'mcp', 'env', 'components', 'package', 'git', 'gates'];

/** English labels for the prompt (the AI reads it). */
const SURFACE_LABEL_EN: Record<ParitySurface, string> = {
  instructions: 'Instructions',
  skills: 'Skills',
  hooks: 'Hooks',
  mcp: 'MCP',
  env: 'Env',
  components: 'Components',
  package: 'package.json',
  git: 'Git',
  gates: 'Gates',
};

/** Spanish labels for the terminal table (the human reads it). */
const SURFACE_LABEL_ES: Record<ParitySurface, string> = {
  instructions: 'Instrucciones y config',
  skills: 'Skills',
  hooks: 'Hooks',
  mcp: 'MCP',
  env: 'Env',
  components: 'Componentes',
  package: 'package.json',
  git: 'Git',
  gates: 'Verificación',
};

/** The other MCP registries in use where a host's project-only server must be declared. */
function otherMcpHostFiles(host: string, root: string): string {
  const inUse: readonly string[] = declaredHarnesses(root).harnesses;
  return Object.entries(MCP_HOST_FILE).filter(([id]) => id !== host && inUse.includes(id)).map(([, file]) => file).join(' and ');
}

const MAX_NAMES = 3;

/** Appended to every overwritten-edit row: the one-line fix that makes the next sync keep the merge. */
export const PROTECT_HINT = 'add the path to updater.protected_paths in .agents/project.yaml so the next sync keeps your merge';

/** The same fix, spelled out as the YAML to paste, repeated under the row in the saved file. */
export function protectNote(filePath: string): string {
  return [
    `Keep this merge on the next sync: ${PROTECT_HINT}:`,
    '',
    '    updater:',
    '      protected_paths:',
    `        - ${filePath}`,
  ].join('\n');
}

/** The hook whose `lint-staged` invocation the symlinked skills alias breaks. */
export const HUSKY_PRE_COMMIT = '.husky/pre-commit';

/** Its pre-push sibling. Same delivery: once when missing, then project-owned. */
export const HUSKY_PRE_PUSH = '.husky/pre-push';

/** The commit-message sibling. Same delivery; its gates are warn-only. */
export const HUSKY_COMMIT_MSG = '.husky/commit-msg';

/** The SYNCED file every hook sources to get the gates upstream owns. */
export const HUSKY_GATES_FILE = '.husky/framework-gates.sh';

export interface PathPrerequisite {
  /** What the upstream hunk is needed FOR, in one scannable phrase. */
  requiredBy: string
  /** The project's own gate that proves it, named in the row. */
  gate: string
}

/**
 * Files whose upstream hunk is a PREREQUISITE for something else the same
 * release ships. A kept copy of one of these is not cosmetic drift: the release
 * is half-delivered until the hunk lands, and the row has to say so.
 *
 * Live finding (Bunkai): upstream shipped a skill declaring the new category
 * `orchestration` AND the one-line `scripts/lint-skills.ts` change that admits
 * it. The project had that script in `updater.protected_paths` for a documented
 * reason, so only the skill arrived and `bun run skills:check` failed on a
 * freshly synced repo. The row's whole evidence was `2 hunks (+1/-5)`, which is
 * indistinguishable from a cosmetic diff, and `keep project` was chosen off it.
 */
export const PATH_PREREQUISITES: Record<string, PathPrerequisite> = {
  'scripts/lint-skills.ts': {
    requiredBy: 'the skill-category vocabulary every .agents/skills/**/SKILL.md is linted against; a skill shipped in the same release that declares a new category stays unlintable until this file carries it',
    gate: 'bun run skills:check',
  },
  'cli/lib/agents-schema.ts': {
    requiredBy: 'the generator and the rule table behind `.agents/project.schema.yaml`, which ships in the same release; a kept older copy compares a project against a template whose key set and safety reversals it does not implement, and reports a clean bill of health while doing it',
    gate: 'bun test cli/lib/agents-schema.test.ts',
  },
  '.github/workflows/regression.yml': {
    requiredBy: 'the CI write-back to Xray: the synced `bun xray import` guard refuses every JUnit testcase without a `test_key`, so a kept workflow that still runs `bun xray import junit` stops writing results on every run with the write-back on, while CI stays green (the step is `continue-on-error`). Port upstream\'s XrayImport job: upload each test job\'s `reports/atc_results.json` and `reports/test-outcomes.json` as `*-atc-results` artifacts, build the body with `bun run xray:payload`, import it as Xray JSON, and make sure every `@atc` id is an existing Test key before the first run',
    gate: 'grep -q \'xray:payload\' .github/workflows/regression.yml',
  },
  'scripts/api-login.ts': {
    requiredBy: 'the 10-line entry that wires `scripts/lib/api-login-core.ts` (synced generic CLI) to `scripts/api-login.project.ts` (the project auth adapter); a kept pre-split copy never imports either, so agentic CLI improvements land inert until the project ports its own auth flow into the adapter and takes upstream\'s entry',
    gate: 'bun test scripts/api-login.test.ts',
  },
};

export interface ConfigBlockReader {
  /** The skill that reads the block, spelled as it is invoked. */
  skill: string
  /** What the skill needs the block FOR, in one scannable phrase. */
  requiredBy: string
}

/**
 * Top-level blocks of a structural config file that a SHIPPED SKILL reads,
 * per file. A block upstream added and the project does not have is otherwise
 * reported as `structural`: informational, never blocking. That is right for
 * project identity — a value upstream chose is none of the project's business —
 * but wrong the moment a skill in the same release reads the block: the release
 * ships a skill that fails at RUNTIME, in the middle of somebody's session,
 * rather than at sync time when there is a prompt and an operator.
 *
 * So the rule is narrow on purpose: the block must be MISSING (a block that is
 * present with different values stays informational, always), top-level, and
 * DECLARED here. Nothing is inferred. Declaring a block is the deliberate act
 * of saying "a skill breaks without this", and the cost of that act is one
 * blocking row for every project that lacks it.
 *
 * WHERE THIS LIVES, and why here: beside `PATH_PREREQUISITES`, which is the
 * same statement about a different unit — that one says a kept FILE leaves the
 * release half-delivered, this one says a missing BLOCK does. Same authors,
 * same review surface, same rendering. A per-skill frontmatter declaration was
 * the alternative and is worse: the skill that needs the block ships from
 * UPSTREAM, so the scanner would have to read the upstream clone's skills to
 * judge the project's config, and a project that deleted the skill would lose
 * the row that explains its own broken config.
 */
export const CONFIG_BLOCK_READERS: Record<string, Record<string, ConfigBlockReader>> = {
  '.agents/project.yaml': {
    git_strategy: {
      skill: '/git-flow-master',
      requiredBy: 'the branching strategy, the protected-branch list and `policy.direct_push_to_protected`, which Critical Rule #5 resolves before every push. Without the block the skill cannot tell an authorized direct push from a forbidden one, and `bun run git:policy verify` has no declared side to compare the host ruleset against',
    },
    orchestration: {
      skill: '/sprint-conductor',
      requiredBy: 'the fleet defaults (worker cap, agent, model and effort per tier, permission modes) the sprint conductor and the user-level /agent-orchestration read before launching a single worker (agentic-qa-core/references/fleet-project-profile.md)',
    },
    board: {
      skill: '/sprint-conductor',
      requiredBy: 'the sprint source, its ticket query and the status buckets every Sprint Board snapshot, the Merge Line and the evidence links are built from; without the block the board has no sprint to show and `bun run board:check` has nothing to validate',
    },
  },
};

/**
 * Top-level blocks the project is MISSING that a shipped skill reads. Empty for
 * a file with no declaration, for one that does not parse, and for every block
 * whose only difference is its values.
 */
export function missingConfigBlocks(
  filePath: string,
  project: string,
  upstream: string,
  readers: Record<string, Record<string, ConfigBlockReader>> = CONFIG_BLOCK_READERS,
): { block: string, reader: ConfigBlockReader }[] {
  const normalized = filePath.replace(/\\/g, '/');
  const declared = readers[normalized];
  if (declared === undefined) { return []; }
  const mine = configEntries(project, filePath);
  const theirs = configEntries(upstream, filePath);
  if (!mine || !theirs) { return []; }
  // A block the project removed on purpose (`updater.schema_exempt`) is its
  // decision, not a half-delivered release: the back-fill skips it, so must this.
  const exempt = new Set(normalized === SCHEMA_SOURCE ? schemaExemptions(project) : []);
  return Object.entries(declared)
    // Top-level only: `configEntries` also carries `top.child` rows, and a
    // missing CHILD of a block the project has is a value-shaped difference,
    // not the absent-block failure this escalates.
    .filter(([block]) => theirs.has(block) && !mine.has(block) && !exempt.has(block))
    .map(([block, reader]) => ({ block, reader }));
}

/**
 * The clause that turns a missing declared block into a blocking row. It names
 * the skill, because the operator's real question is "what breaks if I skip
 * this", and the answer is a skill they already have installed.
 */
export function configBlockClause(missing: { block: string, reader: ConfigBlockReader }[]): string {
  const each = missing.map(m => `\`${m.block}:\` — read by \`${m.reader.skill}\` for ${m.reader.requiredBy}`);
  return `BLOCKING: ${missing.length} block(s) upstream added are MISSING here and a shipped skill reads them, so it fails at runtime instead of at sync time: ${each.join(' | ')}. Take upstream's block and adapt its VALUES to this project; the values are yours, the block's existence is not`;
}

/** The declaration for a path, or null when its content gates nothing else. */
export function prerequisiteFor(
  filePath: string,
  manifest: Record<string, PathPrerequisite> = PATH_PREREQUISITES,
): PathPrerequisite | null {
  return manifest[filePath.replace(/\\/g, '/')] ?? null;
}

/**
 * The clause appended to a kept row whose hunk gates another file of the same
 * release. It names the gate as the arbiter on purpose: the declaration is
 * per-path, not per-hunk, so a project that already merged the hunk by hand
 * proves it in one command instead of arguing with the row.
 */
export function prerequisiteClause(prerequisite: PathPrerequisite): string {
  return `PREREQUISITE for this release: ${prerequisite.requiredBy}; keeping the project copy as-is fails \`${prerequisite.gate}\` (run it: it is the arbiter, and it passes if your copy already carries the hunk)`;
}

/** Ceiling for one arbiter run; a gate that hangs counts as failing, so the row stays. */
const ARBITER_TIMEOUT_MS = 120_000;

/**
 * Run a prerequisite's gate in `cwd` and report whether it passes (exit 0).
 * The gates are the fixed commands of `PATH_PREREQUISITES`, never user input.
 * Fail-closed: a gate that cannot start, times out or exits non-zero is a
 * failing arbiter, so the BLOCKING row is kept rather than dropped.
 *
 * Why it runs every sync: the upstream-sha marker records "upstream seen", not
 * "project resolved". Live finding: run 1 printed the BLOCKING row for a kept
 * `.github/workflows/regression.yml` and stamped its marker; run 2, with the
 * same failing `grep -q 'xray:payload'`, printed no row at all, and the only
 * pointer to a release prerequisite was gone (see `detectProtectedDrift`).
 */
export function prerequisiteArbiterPasses(prerequisite: PathPrerequisite, cwd: string): boolean {
  const res = spawnSync(prerequisite.gate, { cwd, shell: true, stdio: 'ignore', timeout: ARBITER_TIMEOUT_MS });
  return res.error === undefined && res.status === 0;
}

/** Runners whose next non-flag argument is a file they execute. */
const SCRIPT_RUNNERS = new Set(['bun', 'node', 'tsx']);

/**
 * The repo-relative source files a `package.json` script executes: the first
 * non-flag argument of each `bun` / `node` / `tsx` in the command (after an
 * optional `run`), when it names a `.ts` / `.js` / `.mjs` / `.cjs` file. A
 * script name (`bun run lint`), a built-in (`bun test`) and a package binary
 * (`bunx tsc`) are not files. `scripts/launch.ts --warn bun tests/x.ts` names
 * both files.
 */
export function scriptFileTargets(command: string): string[] {
  const words = command.split(/\s+|&&|\|\||;/).filter(w => w !== '');
  const targets: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    if (!SCRIPT_RUNNERS.has(words[i])) { continue; }
    let j = i + 1;
    while (j < words.length && words[j].startsWith('-')) { j += 1; }
    if (words[j] === 'run') { j += 1; }
    const candidate = words[j];
    if (candidate !== undefined && /^[\w./@-]+\.(?:ts|js|mjs|cjs)$/.test(candidate) && !candidate.startsWith('-')) {
      targets.push(candidate.replace(/^\.\//, ''));
    }
  }
  return [...new Set(targets)];
}

/** Marker for a dry-run row the apply step is expected to resolve by itself. */
export const RESOLVED_BY_APPLY_MARK = '(resolved by apply)';

/**
 * Surfaces a real run repairs on its own: the sync DELIVERS these files (the
 * hook emitter, the OpenCode plugin adapter, the instructions shim), so a
 * contract broken against an old copy is
 * fixed by applying the new one. Matched against the row's path AND its
 * evidence, because a contract message names the file it is about even when the
 * row's own path could not be extracted from it (`(compat)`).
 */
const SELF_HEALING_COMPAT_PATHS = ['.agents/hooks/', '.opencode/plugins/', '.pi/extensions/agentic-qa.js', 'CLAUDE.md'];

/** Project-owned registries the apply step never overwrites: their contract needs a human. */
const APPLY_CANNOT_FIX_PATHS = ['.claude/settings.json', '.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json'];

/**
 * True when the real run fixes this row without the user: the afterApply
 * compatibility hook rebuilds the generated surfaces (`run agents:compat`), or
 * the apply itself delivers the file whose contract failed
 * (`SELF_HEALING_COMPAT_PATHS`). Measured on a live sync: 22 rows / 12 blocking
 * on the dry-run, 16 / 6 on the run that applied, and the delta was exactly the
 * six hook-emitter contract rows the 90 applied files resolved by themselves.
 * A project-owned registry is never self-healing: it needs a decision. A
 * command that shadows a skill is (`run agents:compat`): the hook moves it.
 */
export function resolvedByApply(finding: Pick<ParityFinding, 'suggested' | 'path' | 'evidence' | 'blocking'>): boolean {
  if (finding.suggested === 'run agents:compat') { return true; }
  // Only a failed contract self-heals; watched-file drift is a decision by design.
  if (!finding.blocking) { return false; }
  if (APPLY_CANNOT_FIX_PATHS.includes(finding.path)) { return false; }
  const text = `${finding.path} ${finding.evidence}`;
  return SELF_HEALING_COMPAT_PATHS.some(p => text.includes(p));
}

/**
 * `.husky/pre-commit` runs `bunx lint-staged`, and lint-staged's backup stash
 * cannot traverse the `.claude/skills` symlink the cross-harness migration
 * creates: `error: '.claude/skills/REGISTRY.md' is beyond a symbolic link` ->
 * `Cannot save the current worktree state` -> the hook fails, on that commit and
 * every one after it. Upstream ships `--no-stash`, but the hook is bootstrap-only
 * (the project's own gates live there), so a repo that already has the file keeps
 * its own copy and has to apply the flag by hand. Issue #28, bug 2.
 *
 * Returns the note when the project's hook still invokes lint-staged without the
 * flag; null when it already has it, or when no live invocation is there to fix.
 */
export function lintStagedNoStashNote(projectHook: string): string | null {
  const invocation = projectHook
    .split('\n')
    .find(line => !line.trimStart().startsWith('#') && /\blint-staged\b/.test(line));
  if (invocation === undefined || /--no-stash\b/.test(invocation)) { return null; }
  return [
    `Apply upstream's one-line fix to ${HUSKY_PRE_COMMIT} — without it every commit that stages a path under the`,
    '`.claude/skills` alias dies on `Cannot save the current worktree state`:',
    '',
    `    -${invocation.trimEnd()}`,
    `    +${invocation.trimEnd()} --no-stash`,
    '',
    '`--no-stash` only drops lint-staged\'s protection for unstaged hunks that collide with its own auto-fix.',
    'What gets committed is unchanged.',
  ].join('\n');
}

/**
 * Every husky hook is bootstrap-only: delivered once when missing, then
 * project-owned, because a project's own gates live in them. The cost was that
 * a gate added upstream never reached a project scaffolded earlier — four of
 * them had already failed to land anywhere downstream.
 *
 * Upstream's fix is the gates split: the gates upstream owns moved into the
 * SYNCED `.husky/framework-gates.sh`, and each hook sources it and calls one
 * function. A hook that predates the split keeps every gate inlined and will
 * never see another one, and nothing but this row can tell it so — which is the
 * same shape as the `--no-stash` note, and the same reason it exists. The same
 * holds for a project that already had its own `.husky/commit-msg` (commitlint,
 * say) when upstream added one: ours is never delivered over it, so this row is
 * the only way the warn-only trailer check reaches it.
 *
 * Returns the adoption note while the hook does not source the gates file; null
 * once it does.
 */
export function frameworkGatesNote(projectHook: string, hookPath: string): string | null {
  const sourced = projectHook
    .split('\n')
    .some(line => !line.trimStart().startsWith('#') && line.includes('framework-gates.sh'));
  if (sourced) { return null; }
  const fn = hookPath === HUSKY_PRE_PUSH
    ? 'framework_gates_pre_push'
    : hookPath === HUSKY_COMMIT_MSG ? 'framework_gates_commit_msg "$1"' : 'framework_gates_pre_commit';
  return [
    `Adopt the gates split in ${hookPath}. Your gates and their ordering stay yours; replace only the block`,
    'that runs upstream\'s gates with the call below, and every gate a future release adds arrives with',
    `${HUSKY_GATES_FILE} instead of needing this file rewritten:`,
    '',
    '    GATES="$(dirname -- "$0")/framework-gates.sh"',
    '    if [ -f "$GATES" ]; then',
    '      . "$GATES"',
    `      ${fn}`,
    '    fi',
    '',
    'The `-f` guard is not decoration: `.husky/_/h` runs the hook under `sh -e`, so sourcing a file that is',
    'not there kills the hook. Read the synced file for what each gate covers.',
  ].join('\n');
}

// ============================================================================
// DIFF HELPERS
// ============================================================================

export interface DiffStats {
  hunks: number
  added: number
  removed: number
}

/** Hunk / line counts of a unified diff. */
export function diffStats(diff: string): DiffStats {
  let hunks = 0;
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) { hunks += 1; }
    else if (line.startsWith('+') && !line.startsWith('+++')) { added += 1; }
    else if (line.startsWith('-') && !line.startsWith('---')) { removed += 1; }
  }
  return { hunks, added, removed };
}

/**
 * `git diff --no-index` between two paths (files or directories), uncolored,
 * `+` = what `b` has. Absolute paths in the headers are replaced by the labels
 * so the saved file reads `project/AGENTS.md` -> `upstream/AGENTS.md`, not two
 * temp-dir paths. Git prints header paths with forward slashes on every
 * platform, so a Windows `a` / `b` is normalized the same way before the
 * relabel, or the temp-dir paths would survive there. Returns '' when the
 * paths are identical or git is unavailable.
 */
export function diffNoIndex(a: string, b: string, labels: { a: string, b: string } = { a: 'project', b: 'upstream' }): string {
  const res = spawnSync('git', ['diff', '--no-index', '--no-color', '--', a, b], { encoding: 'utf8' });
  let out = res.stdout ?? '';
  const relabel = (raw: string, label: string): void => {
    const needle = raw.replace(/\\/g, '/');
    const replacement = `/${label}/${path.basename(needle)}`;
    for (const form of new Set([needle, raw])) { out = out.split(form).join(replacement); }
  };
  relabel(a, labels.a);
  relabel(b, labels.b);
  const envFile = holdsEnvValues(a) || holdsEnvValues(b);
  const values = envFile ? [a, b].flatMap(file => (fs.existsSync(file) && fs.statSync(file).isFile() ? harvestSecretValues(fs.readFileSync(file, 'utf8'), file) : [])) : [];
  return redactAll(out, values.sort((x, y) => y.length - x.length), { envKeys: envFile });
}

function redactFindings<T extends Omit<ParityFinding, 'id'>>(findings: T[], root: string): T[] {
  const values = readSecretValues(root);
  const clean = (text: string | undefined): string | undefined => (text === undefined ? undefined : redactAll(text, values));
  return findings.map(f => ({
    ...f,
    evidence: clean(f.evidence) ?? '',
    ...(f.note === undefined ? {} : { note: clean(f.note) }),
    ...(f.detail === undefined ? {} : { detail: clean(f.detail) }),
    ...(f.diff === undefined ? {} : { diff: clean(f.diff) }),
  }));
}

function formatStats(stats: DiffStats): string {
  return `${stats.hunks} hunk${stats.hunks === 1 ? '' : 's'} (+${stats.added}/-${stats.removed})`;
}

function listNames(names: string[]): string {
  const shown = names.slice(0, MAX_NAMES).map(n => `"${n}"`).join(', ');
  return names.length > MAX_NAMES ? `${shown} +${names.length - MAX_NAMES} more` : shown;
}

/**
 * The upstream additions. When the list is short enough to be named in full,
 * that is the whole answer. When it has to be truncated, every NEW top-level
 * object is named FIRST and marked, because a container folded into "+N more"
 * hides its whole body: on a live sync a row read `port upstream additions
 * only: "concurrency", "concurrency.group", "concurrency.cancel-in-progress"
 * +3 more` while one of those three was a 99-line CI job, so a 180-line change
 * looked like six lines. The remaining scalars keep the usual truncation.
 */
function listAdded(added: string[], containers: readonly string[] = []): string {
  if (added.length <= MAX_NAMES) { return listNames(added); }
  const isContainer = new Set(containers);
  const objects = added.filter(n => isContainer.has(n));
  if (objects.length === 0) { return listNames(added); }
  const rest = added.filter(n => !isContainer.has(n));
  const parts = [`${objects.map(n => `"${n}"`).join(', ')} (new object${objects.length === 1 ? '' : 's'})`];
  if (rest.length > 0) { parts.push(listNames(rest)); }
  return parts.join(', ');
}

// ============================================================================
// SECTION-LEVEL EVIDENCE
// ============================================================================

const HEADING_RE = /^#{1,3}\s+/;

/** Markdown sections keyed by heading (levels 1-3). Body is whitespace-normalized. */
export function markdownSections(text: string): Map<string, string> {
  const sections = new Map<string, string[]>();
  let current = '';
  sections.set(current, []);
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (HEADING_RE.test(line)) {
      current = line.replace(HEADING_RE, '').trim();
      // A repeated heading gets a suffix so both bodies survive the comparison.
      let key = current;
      for (let n = 2; sections.has(key); n += 1) { key = `${current} (${n})`; }
      current = key;
      sections.set(current, []);
      continue;
    }
    sections.get(current)!.push(line.trimEnd());
  }
  return new Map([...sections].map(([k, v]) => [k, v.join('\n').trim()]));
}

export interface SectionDelta {
  added: string[]
  removed: string[]
  changed: string[]
}

// A separator swap alone (`## A — B` vs `## A: B`) is not a heading change:
// collapse the four interchangeable forms to one canonical token before
// comparing. Whitespace is trimmed and collapsed too, so stray double spaces
// never cause a false added/removed pair. Case-sensitive otherwise — this is
// a comparison key, never shown to the user.
const HEADING_SEPARATOR_RE = / — | – | - |:\s*/g;
/** Canonical stand-in for any of the four separator forms above. */
const HEADING_SEPARATOR_CANONICAL = ' :: ';

function normalizeHeadingKey(heading: string): string {
  return heading
    .trim()
    .replace(/\s+/g, ' ')
    .replace(HEADING_SEPARATOR_RE, HEADING_SEPARATOR_CANONICAL)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Headings upstream added / project-only / present in both with a different body. */
export function markdownSectionDelta(project: string, upstream: string): SectionDelta {
  const mine = markdownSections(project);
  const theirs = markdownSections(upstream);
  // Normalized key -> the project's own heading text, for matching across a
  // punctuation-only rename.
  const mineByKey = new Map<string, string>();
  for (const heading of mine.keys()) {
    if (heading === '') { continue; }
    mineByKey.set(normalizeHeadingKey(heading), heading);
  }

  const added: string[] = [];
  const changed: string[] = [];
  for (const [heading, body] of theirs) {
    if (heading === '') { continue; }
    const mineHeading = mineByKey.get(normalizeHeadingKey(heading));
    if (mineHeading === undefined) { added.push(heading); }
    else if (mine.get(mineHeading) !== body) { changed.push(heading); }
  }
  const theirsKeys = new Set([...theirs.keys()].filter(h => h !== '').map(normalizeHeadingKey));
  const removed = [...mine.keys()].filter(h => h !== '' && !theirsKeys.has(normalizeHeadingKey(h)));
  return { added, removed, changed };
}

/**
 * Entries of a structured config, two levels deep (`top`, `top.child` when the
 * child is a plain object), key -> value. Two levels is where MCP registries,
 * permission blocks and `git_strategy` live; deeper is noise. YAML falls back
 * to a line scan (keys only) when the parser rejects the text.
 */
export function configEntries(text: string, filePath: string): Map<string, unknown> | null {
  const ext = path.extname(filePath).toLowerCase();
  let parsed: unknown;
  try {
    if (ext === '.json') { parsed = JSON.parse(text); }
    else if (ext === '.jsonc') { parsed = JSON.parse(stripJsonComments(text).replace(/,(\s*[}\]])/g, '$1')); }
    else if (ext === '.toml') { parsed = Bun.TOML.parse(text); }
    else if (ext === '.yaml' || ext === '.yml') {
      try { parsed = parseYaml(text); }
      catch { return new Map(yamlKeys(text).map(k => [k, undefined])); }
    }
    else { return null; }
  }
  catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) { return null; }
  const entries = new Map<string, unknown>();
  for (const [top, value] of Object.entries(parsed as Record<string, unknown>)) {
    entries.set(top, value);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [child, childValue] of Object.entries(value as Record<string, unknown>)) { entries.set(`${top}.${child}`, childValue); }
    }
  }
  return entries;
}

/** Keys of a structured config, two levels deep (see `configEntries`). */
export function configKeys(text: string, filePath: string): string[] | null {
  const entries = configEntries(text, filePath);
  return entries ? [...entries.keys()] : null;
}

/** Top-level and first-nested YAML keys (block style, 2-space indent), no parser needed. */
function yamlKeys(text: string): string[] {
  const keys: string[] = [];
  let top = '';
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const topMatch = /^([\w.-]+):/.exec(line);
    if (topMatch) { top = topMatch[1]; keys.push(top); continue; }
    const childMatch = /^ {2}([\w.-]+):/.exec(line);
    if (childMatch && top !== '') { keys.push(`${top}.${childMatch[1]}`); }
  }
  return keys;
}

export interface KeyDelta {
  added: string[]
  projectOnly: string[]
  /**
   * Keys both copies have with a different value. A top key whose children
   * are entries of their own counts through them only; a nested object (an
   * MCP server entry under `mcpServers` / `mcp` / `mcp_servers`) is compared
   * whole, args, env and url included.
   */
  changed: string[]
  /** For each `changed` key holding an object on both sides: which fields differ (`args differ`, `env keys differ`). For an array on both sides: the elements added / removed. */
  changedDetail: Record<string, string>
  /** The subset of `changed` holding an ARRAY on both sides (named in full, never "values differ"). */
  changedArrays: string[]
  /** The subset of `added` whose upstream value is an object: a new server, a new CI job. */
  addedObjects: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `a`, `a and b`, `a, b and c`. */
function joinAnd(items: string[]): string {
  if (items.length <= 1) { return items.join(''); }
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Field order in an object-diff phrase: what an MCP server entry is made of, then the rest alphabetically. */
const OBJECT_FIELD_ORDER = ['type', 'transport', 'command', 'args', 'url', 'headers', 'env', 'env_vars', 'environment', 'enabled', 'disabled'];

/**
 * Which fields of two objects differ, as one phrase: `args differ`,
 * `args and env keys differ`, `command, args and url differ`. An env table
 * (`env`, `env_vars`, `environment`) is compared by key set first: `env keys
 * differ` when the variable names differ, `env values differ` when only the
 * values do.
 */
function describeObjectDelta(mine: Record<string, unknown>, theirs: Record<string, unknown>): string {
  const rank = (field: string): number => {
    const at = OBJECT_FIELD_ORDER.indexOf(field);
    return at === -1 ? OBJECT_FIELD_ORDER.length : at;
  };
  const fields = [...new Set([...Object.keys(mine), ...Object.keys(theirs)])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const differing: string[] = [];
  for (const field of fields) {
    const own = mine[field];
    const other = theirs[field];
    if (stableValue(own) === stableValue(other)) { continue; }
    if ((field === 'env' || field === 'env_vars' || field === 'environment') && isPlainObject(own) && isPlainObject(other)) {
      const sameKeys = stableValue(Object.keys(own).sort()) === stableValue(Object.keys(other).sort());
      differing.push(sameKeys ? `${field} values` : `${field} keys`);
      continue;
    }
    differing.push(field);
  }
  return `${joinAnd(differing)} differ`;
}

/**
 * Which ELEMENTS of two arrays differ: `added: ["a"]`, `removed: ["b"]`, both.
 * An appended entry is not a changed value, and reporting it as one is wrong in
 * kind: measured on a live sync, `.claude/settings.json` read "values differ at
 * permissions.allow" while upstream had simply appended two permissions.
 */
function describeArrayDelta(mine: readonly unknown[], theirs: readonly unknown[]): string {
  const asText = (v: unknown): string => (typeof v === 'string' ? v : stableValue(v));
  const minePlain = mine.map(asText);
  const theirsPlain = theirs.map(asText);
  const mineSet = new Set(minePlain);
  const theirsSet = new Set(theirsPlain);
  const added = theirsPlain.filter(v => !mineSet.has(v));
  const removed = minePlain.filter(v => !theirsSet.has(v));
  const parts: string[] = [];
  if (added.length > 0) { parts.push(`added: [${listNames(added)}]`); }
  if (removed.length > 0) { parts.push(`removed: [${listNames(removed)}]`); }
  return parts.length > 0 ? parts.join(', ') : `same ${theirsPlain.length} item(s), order differs`;
}

/**
 * The changed keys as evidence: scalars by name (`values differ at: "a.x"`),
 * object entries by what differs inside (`context7: args differ`), arrays by
 * their elements with the key named in full (`"permissions.allow": added:
 * [...]`), at most `MAX_NAMES` of each named, the rest counted.
 */
function describeChangedKeys(changed: string[], detail: Record<string, string>, arrays: readonly string[] = []): string {
  const isArray = new Set(arrays);
  const scalars = changed.filter(k => !(k in detail));
  const arrayKeys = changed.filter(k => k in detail && isArray.has(k));
  const objects = changed.filter(k => k in detail && !isArray.has(k));
  const parts: string[] = [];
  if (scalars.length > 0) { parts.push(`values differ at: ${listNames(scalars)}`); }
  for (const key of arrayKeys.slice(0, MAX_NAMES)) { parts.push(`"${key}": ${detail[key]}`); }
  if (arrayKeys.length > MAX_NAMES) { parts.push(`+${arrayKeys.length - MAX_NAMES} more array(s)`); }
  if (objects.length > 0) {
    // The entry's own name: the key minus the registry it sits under.
    const shown = objects.slice(0, MAX_NAMES).map(k => `${k.slice(k.indexOf('.') + 1)}: ${detail[k]}`).join('; ');
    parts.push(objects.length > MAX_NAMES ? `${shown}; +${objects.length - MAX_NAMES} more` : shown);
  }
  return parts.join('; ');
}

/** Stable serialization for value comparison (key order of objects normalized). */
function stableValue(value: unknown): string {
  if (typeof value !== 'object' || value === null) { return JSON.stringify(value) ?? 'undefined'; }
  if (Array.isArray(value)) { return `[${value.map(stableValue).join(',')}]`; }
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${stableValue(obj[k])}`).join(',')}}`;
}

/**
 * Upstream additions, project-only keys, and keys whose values differ. Given
 * plain key lists (no values) `changed` stays empty.
 */
export function configKeyDelta(project: readonly string[] | ReadonlyMap<string, unknown>, upstream: readonly string[] | ReadonlyMap<string, unknown>): KeyDelta {
  const mine = project instanceof Map ? project : new Map((project as readonly string[]).map(k => [k, undefined]));
  const theirs = upstream instanceof Map ? upstream : new Map((upstream as readonly string[]).map(k => [k, undefined]));
  const withValues = project instanceof Map && upstream instanceof Map;
  const added = [...theirs.keys()].filter(k => !mine.has(k));
  const projectOnly = [...mine.keys()].filter(k => !theirs.has(k));
  const changed: string[] = [];
  const changedDetail: Record<string, string> = {};
  const changedArrays: string[] = [];
  const addedObjects = withValues ? added.filter(k => isPlainObject(theirs.get(k))) : [];
  if (withValues) {
    // A key whose children are entries of their own (a top key holding an
    // object) is judged through them; anything else is compared whole.
    const expanded = (key: string): boolean => {
      const prefix = `${key}.`;
      for (const k of theirs.keys()) { if (k.startsWith(prefix)) { return true; } }
      for (const k of mine.keys()) { if (k.startsWith(prefix)) { return true; } }
      return false;
    };
    for (const [key, value] of theirs) {
      if (!mine.has(key) || expanded(key)) { continue; }
      const own = mine.get(key);
      if (stableValue(own) === stableValue(value)) { continue; }
      changed.push(key);
      if (isPlainObject(own) && isPlainObject(value)) { changedDetail[key] = describeObjectDelta(own, value); }
      else if (Array.isArray(own) && Array.isArray(value)) {
        changedDetail[key] = describeArrayDelta(own, value);
        changedArrays.push(key);
      }
    }
  }
  return { added, projectOnly, changed, changedDetail, changedArrays, addedObjects };
}

export interface WatchedFileEvidence {
  evidence: string
  /** The project has headings or keys upstream lacks: `take upstream` would delete them. */
  projectOnly: boolean
  /** The cost-aware verb: what porting upstream would add, and what it would cost the project. */
  suggested: ParitySuggestion
}

/**
 * Verb + evidence for one watched file from what the two copies share and
 * lack. `unit` names the structure compared ("key" / "heading"). Never a bare
 * `merge`: the evidence says what to port and what to keep.
 */
function costSignal(
  unit: string,
  added: string[],
  projectOnly: string[],
  changed: string[],
  changedDetail: Record<string, string> = {},
  shape: { changedArrays?: readonly string[], addedObjects?: readonly string[] } = {},
): { parts: string[], suggested: ParitySuggestion } {
  const units = (n: number): string => `${unit}${n === 1 ? '' : 's'}`;
  const changedNote = unit === 'heading' ? `body differs in ${changed.length}: ${listNames(changed)}` : describeChangedKeys(changed, changedDetail, shape.changedArrays);
  const addedNote = listAdded(added, shape.addedObjects);
  if (added.length > 0 && projectOnly.length > 0) {
    const parts = [`port upstream additions only: ${addedNote}`, `keep project-only ${units(projectOnly.length)}: ${listNames(projectOnly)}`];
    if (changed.length > 0) { parts.push(changedNote); }
    return { parts, suggested: 'merge' };
  }
  if (added.length > 0) {
    if (changed.length === 0) { return { parts: [`upstream added ${added.length} ${units(added.length)}: ${addedNote}`, 'nothing project-only'], suggested: 'take upstream' }; }
    return { parts: [`port upstream additions only: ${addedNote}`, `keep project ${unit === 'heading' ? 'bodies' : 'values'} at: ${listNames(changed)}`], suggested: 'merge' };
  }
  if (projectOnly.length > 0) {
    if (changed.length === 0) { return { parts: [`project-only ${units(projectOnly.length)}: ${listNames(projectOnly)}`, 'upstream adds nothing'], suggested: 'keep project' }; }
    return { parts: [`keep project-only ${units(projectOnly.length)}: ${listNames(projectOnly)}`, `${changedNote} (port what you want)`], suggested: 'merge' };
  }
  if (changed.length > 0) { return { parts: [`same ${units(2)}, ${changedNote} (port what you want, keep the rest)`], suggested: 'merge' }; }
  return { parts: [`same ${units(2)} and ${unit === 'heading' ? 'bodies' : 'values'}; formatting or comments differ`], suggested: 'keep project' };
}

/**
 * A downstream project's protected MCP file still declares a server upstream
 * moved to HARNESS level (ADR-0005, D3: web search, Postman). The file is on
 * the watchlist, so nothing overwrites it; this note is how the project learns
 * the server is now the harness's business. Returns the clause for the row and
 * the longer note, or null when the project declares none of them or upstream
 * still has them.
 */
export function harnessLevelMcpNote(filePath: string, project: string, upstream: string): { clause: string, note: string } | null {
  if (!Object.values(MCP_HOST_FILE).includes(filePath)) { return null; }
  const mine = configEntries(project, filePath);
  const theirs = configEntries(upstream, filePath);
  if (!mine || !theirs) { return null; }
  const registries = ['mcpServers', 'mcp', 'mcp_servers'];
  // Only a server upstream once committed moved; one it never shipped has no migration to explain.
  const moved = HARNESS_LEVEL_MCPS.filter(m => m.formerEnvVar !== null
    && registries.some(r => mine.has(`${r}.${m.id}`)) && !registries.some(r => theirs.has(`${r}.${m.id}`)));
  if (moved.length === 0) { return null; }
  const ids = moved.map(m => m.id);
  const vars = moved.flatMap(m => (m.formerEnvVar === null ? [] : [m.formerEnvVar]));
  return {
    clause: `${listNames(ids)} now run at harness level (upstream removed them and their keys ${listNames(vars)}): keep them here as project-only servers, or remove them and connect them once per machine`,
    note: [
      `Upstream no longer commits ${listNames(ids)}: a remote MCP server whose only project-side content is an API key is the harness's business, and the skills resolve it by capability whatever the server prefix (ADR-0005; .agents/skills/agentic-qa-core/references/mcp-capabilities.md).`,
      'Two valid answers for this project:',
      `  - keep project: the server stays a project-only entry in ${filePath} and its key stays in your .env and .env.example (the manifest no longer declares ${listNames(vars)}, so vars:env:check treats the uncommented line as an orphan unless you keep it commented or declare it in .env.schema).`,
      `  - remove it here (and from the other host files) and connect it at user level: Claude Code \`claude mcp add --scope user\` or a claude.ai connector; OpenCode ~/.config/opencode/opencode.json; Codex \`codex mcp add\`; Pi \`pi mcp add\`. Then drop ${listNames(vars)} from .env.`,
      'bun run setup:doctor reports which of these servers your user-level configs already declare.',
    ].join('\n'),
  };
}

/**
 * Local servers upstream once committed and then RETIRED outright (no
 * harness-level replacement): the capability they served moved to a CLI.
 * Keyed by server id; the value is the one-line reason the row prints.
 */
export const RETIRED_MCPS: Readonly<Record<string, string>> = {
  playwright: 'browser automation is `/playwright-cli` only, and no skill resolves a browser MCP any more',
};

/**
 * A downstream project's protected MCP file still declares a server upstream
 * RETIRED (`RETIRED_MCPS`). Nothing overwrites the file; this note is how the
 * project learns why the server left and that keeping it is a valid answer.
 * Null when the project declares none of them or upstream still has them.
 */
export function retiredMcpNote(filePath: string, project: string, upstream: string): { clause: string, note: string } | null {
  if (!Object.values(MCP_HOST_FILE).includes(filePath)) { return null; }
  const mine = configEntries(project, filePath);
  const theirs = configEntries(upstream, filePath);
  if (!mine || !theirs) { return null; }
  const registries = ['mcpServers', 'mcp', 'mcp_servers'];
  const retired = Object.keys(RETIRED_MCPS).filter(id =>
    registries.some(r => mine.has(`${r}.${id}`)) && !registries.some(r => theirs.has(`${r}.${id}`)));
  if (retired.length === 0) { return null; }
  return {
    clause: `upstream retired ${listNames(retired)}: keep it here as a project-only server, or remove it`,
    note: [
      ...retired.map(id => `Upstream no longer commits ${listNames([id])}: ${RETIRED_MCPS[id]}.`),
      'Two valid answers for this project:',
      `  - keep project: the server stays a project-only entry in ${filePath} (and in the other host files); agents:compat:check still compares it across hosts, just without a pinned shape.`,
      '  - remove it from every host file.',
    ].join('\n'),
  };
}

/** Evidence for a watched file, from its two copies plus the diff. */
export function watchedFileEvidence(filePath: string, project: string, upstream: string, diff: string): WatchedFileEvidence {
  const stats = formatStats(diffStats(diff));
  let parts: string[];
  let projectOnly = false;
  let suggested: ParitySuggestion = 'merge';
  if (path.extname(filePath).toLowerCase() === '.md') {
    const delta = markdownSectionDelta(project, upstream);
    projectOnly = delta.removed.length > 0;
    ({ parts, suggested } = costSignal('heading', delta.added, delta.removed, delta.changed));
  }
  else {
    const mine = configEntries(project, filePath);
    const theirs = configEntries(upstream, filePath);
    if (mine && theirs) {
      const delta = configKeyDelta(mine, theirs);
      projectOnly = delta.projectOnly.length > 0;
      ({ parts, suggested } = costSignal('key', delta.added, delta.projectOnly, delta.changed, delta.changedDetail, { changedArrays: delta.changedArrays, addedObjects: delta.addedObjects }));
    }
    else {
      // No key structure (a shell hook, a JS config): the hunks are the evidence.
      parts = ['content differs (no key structure): review the hunks in the saved file'];
    }
  }
  return { evidence: `${parts.join('; ')}; ${stats}`, projectOnly, suggested };
}

/**
 * Structure-only comparison for a project identity file: keys or headings
 * upstream added, nothing else. `null` when upstream added nothing (a value
 * difference is project identity, not drift: no row).
 */
export function structuralEvidence(filePath: string, project: string, upstream: string): string | null {
  let added: string[];
  let addedObjects: string[] = [];
  let unit: string;
  if (path.extname(filePath).toLowerCase() === '.md') {
    added = markdownSectionDelta(project, upstream).added;
    unit = 'heading';
  }
  else if (hasDeepWalk(filePath)) {
    // `.agents/project.yaml` and nothing else today. The 2-level walk below
    // is right for an MCP registry, where depth 3 is a server's args; it is
    // wrong here, where it cannot see 46 of 93 key paths — including
    // `git_strategy.policy.direct_push_to_protected`, which Critical Rule #5
    // resolves every push against. Measured on a project missing
    // `orchestration:`: 42 paths visible to the old walk, 88 to this one.
    //
    // Comparing against UPSTREAM'S OWN yaml rather than against
    // `.agents/project.schema.yaml` is safe and deliberate: this function
    // compares key paths and never values, and `agents:schema:check` gates the
    // two files to the same key set. The schema is what INSERTION reads, where
    // the maintainer's values would genuinely leak.
    const mine = walkGovernedFile(project, filePath);
    const theirs = walkGovernedFile(upstream, filePath);
    // Invariant 2: a parse failure says so instead of degrading to a narrower
    // key set and reporting success.
    if (!mine) { return `informational: this project's ${filePath} does not parse — schema comparison SKIPPED, so upstream additions are invisible until it is fixed`; }
    if (!theirs) { return null; }
    const containers = new Set(theirs.containers);
    added = [...theirs.entries.keys()].filter(k => !mine.entries.has(k));
    addedObjects = added.filter(k => containers.has(k));
    // A whole new block reports the block, not its leaves: `orchestration`
    // plus its four children is one decision, not five.
    const wholeBlocks = new Set(addedObjects.filter(k => !k.includes('.')));
    added = added.filter(k => wholeBlocks.size === 0 || !k.includes('.') || !wholeBlocks.has(k.split('.')[0]));
    unit = 'key path';
  }
  else {
    const mine = configEntries(project, filePath);
    const theirs = configEntries(upstream, filePath);
    if (!mine || !theirs) { return null; }
    const delta = configKeyDelta(mine, theirs);
    added = delta.added;
    addedObjects = delta.addedObjects;
    unit = 'key';
  }
  if (added.length === 0) { return null; }
  return `informational: upstream added ${added.length} ${unit}${added.length === 1 ? '' : 's'}: ${listAdded(added, addedObjects)}; merge = add the new ${unit}s, values are project identity and never compared`;
}

/** One evidence sentence for a watched file, from its two copies plus the diff. */
export function describeWatchedFile(filePath: string, project: string, upstream: string, diff: string): string {
  return watchedFileEvidence(filePath, project, upstream, diff).evidence;
}

// ============================================================================
// COMPAT ERROR CLASSIFICATION
// ============================================================================

const MCP_MISSING_RE = /^MCP (\S+) missing from (\w+):/;
const MCP_EXTRA_RE = /^MCP (\S+) present in (\w+) only:/;

const COMPAT_GROUP_SURFACE: Record<CompatibilityErrorGroup, ParitySurface> = {
  instructions: 'instructions',
  alias: 'skills',
  // A command that shadows a skill is a skills problem: the skill is what stops loading.
  commands: 'skills',
  hooks: 'hooks',
  mcp: 'mcp',
  lint: 'gates',
};

/** Same classifier `bun run agents:compat` groups its output by. */
export function compatErrorSurface(message: string): ParitySurface {
  return COMPAT_GROUP_SURFACE[compatibilityErrorGroup(message)];
}

/**
 * Generated surfaces are rebuilt by `agents:compat`, and the same repair moves
 * a command that shadows a skill aside; anything else comes from upstream's
 * shape.
 */
export function compatErrorSuggestion(message: string): ParitySuggestion {
  return /command shadows skill|skills alias|\.claude\/skills/i.test(message) ? 'run agents:compat' : 'take upstream';
}

function compatErrorPath(message: string): string {
  const m = /(?:^|\s|:)((?:\.[\w-]+|[\w-]+)(?:\/[\w.-]+)+\.\w+)/.exec(message);
  if (m) { return m[1]; }
  const host = /\b(claude|opencode|codex|pi)\b/i.exec(message);
  if (host && /MCP/.test(message)) { return MCP_HOST_FILE[host[1].toLowerCase()]; }
  if (/skills alias|\.claude\/skills/.test(message)) { return '.claude/skills'; }
  return '(compat)';
}

/** Delivered once by the `playwright-cli-config` component, then project-owned. */
export const PLAYWRIGHT_CLI_CONFIG = '.playwright/cli.config.json';

/**
 * The direnv file upstream shipped until it retired direnv: every MCP server,
 * launcher and script loads `.env` itself, so nothing reads this file. A
 * project's copy is left alone (it may hold the developer's own lines) and
 * reported once per run as removable.
 */
export const RETIRED_ENVRC = '.envrc';

/**
 * The `package.json` scripts upstream shipped to open a harness through a
 * loader (`dotenv -- claude`, then `scripts/launch.ts claude`). They exported
 * every `.env` value into the AI's own process, so upstream retired them
 * (ADR-0014): a harness opens bare and every MCP server loads `.env` itself.
 * The package.json sync never re-adds them (it only appends keys upstream
 * has); a project's copy is left alone and reported once per run as removable.
 */
export const RETIRED_HARNESS_SCRIPTS: readonly string[] = ['claude', 'codex', 'opencode', 'pi'];

/**
 * The retired harness scripts this project still declares: a key named after a
 * harness whose command loads `.env` before starting it (every shape upstream
 * ever shipped). A project's own script with that name and another job is not
 * reported. Empty when `package.json` is absent or unparseable.
 */
export function retiredHarnessScripts(root: string): string[] {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: unknown }).scripts;
  }
  catch { return []; }
  if (scripts === null || typeof scripts !== 'object') { return []; }
  return RETIRED_HARNESS_SCRIPTS.filter((name) => {
    const cmd = (scripts as Record<string, unknown>)[name];
    return typeof cmd === 'string' && /launch\.ts|varlock|dotenv|\.env\b/.test(cmd);
  });
}

/**
 * The keys in the project's playwright-cli config that pin every session to
 * one shared on-disk profile: `browser.isolated: false` and any
 * `browser.userDataDir` (ADR-0008 removed both). Empty when the file is
 * absent, unparseable, or clean: a broken file is the CLI's to report.
 */
export function legacyPlaywrightProfileKeys(root: string): string[] {
  const file = path.join(root, PLAYWRIGHT_CLI_CONFIG);
  if (!fs.existsSync(file)) { return []; }
  let browser: unknown;
  try { browser = (JSON.parse(fs.readFileSync(file, 'utf8')) as { browser?: unknown }).browser; }
  catch { return []; }
  if (typeof browser !== 'object' || browser === null || Array.isArray(browser)) { return []; }
  const block = browser as Record<string, unknown>;
  const keys: string[] = [];
  if (block.isolated === false) { keys.push('browser.isolated: false'); }
  if (Object.hasOwn(block, 'userDataDir')) { keys.push('browser.userDataDir'); }
  return keys;
}

/** One line of a project skill, command or instruction that opens a browser on a disk profile. */
export interface BrowserProfileSite {
  /** Repo-relative path, `/` separators. */
  file: string
  /** 1-indexed. */
  line: number
  /** What the line does: `--persistent`, or the `--profile=<value>` it passes. */
  flag: string
  reason: 'persistent' | 'relative profile' | 'profile inside the repo'
}

/** Where a project keeps the text its agents follow. `.claude/skills` is usually the alias of `.agents/skills` (deduplicated by real path). */
export const BROWSER_PROFILE_SCAN_ROOTS: readonly string[] = ['.agents/skills', '.claude/skills', '.claude/commands', '.agents/instructions'];
export const BROWSER_PROFILE_SCAN_FILES: readonly string[] = ['AGENTS.md', 'CLAUDE.md'];

/**
 * The vendor `playwright-cli` skill documents its own `--persistent` flag; that
 * is the vendor describing the tool, not the project instructing an agent.
 * A relative `--profile` in it is still reported (the vendor's examples are absolute).
 */
const VENDOR_FLAG_DOCS = /^\.(?:agents|claude)\/skills\/playwright-cli\//;
const SCANNED_EXTENSIONS = /\.(?:md|mdx|txt|sh|ts|js|mjs|cjs|json|ya?ml)$/i;
const MAX_SCANNED_BYTES = 1_000_000;

/** `--profile=<v>` / `--profile <v>`: a quoted value (spaces allowed) or a bare one. */
const PROFILE_FLAG = /--profile(?:=|[ \t]+)(?:"([^"]+)"|'([^']+)'|([^\s"'`)]+))/g;
/** A negation just before `--persistent` ("never `--persistent`", "nunca --persistent"). */
const NEGATED = /\b(?:never|nunca|not|no|don't|do not|avoid|evita|without|sin)\b[^.;|]{0,24}$/i;

/** Classify one `--profile` value, or null when it is fine (outside the repo, or a placeholder). */
function profileValueProblem(value: string, line: string, root: string): BrowserProfileSite['reason'] | null {
  // Values that name the repo itself, written as a variable or a placeholder.
  if (/^(?:<repo(?:-root)?>|\$\{?(?:PWD|CLAUDE_PROJECT_DIR)\}?|\$\(pwd\))(?:[/\\]|$)/i.test(value)) { return 'profile inside the repo'; }
  // Other placeholders and variables (`<abs root>/<service>`, `$HOME/...`, `%USERPROFILE%\...`): outside by intent.
  if (/^[<{$%~]/.test(value)) { return null; }
  if (/^(?:[a-z]:)?[/\\]/i.test(value)) {
    const abs = path.resolve(value);
    const rootAbs = path.resolve(root);
    return abs === rootAbs || abs.startsWith(rootAbs + path.sep) ? 'profile inside the repo' : null;
  }
  // Relative. `--profile <name>` belongs to other CLIs too (`api:login`, resend,
  // docker compose): a bare name only counts on a browser line, a path anywhere.
  const pathLike = /[/\\]/.test(value) || value.startsWith('.');
  if (/api[:-]login/.test(line)) { return null; }
  if (pathLike || /playwright-cli|\bopen\b/.test(line)) { return 'relative profile'; }
  return null;
}

/** The disk-profile sites in one file's text. Exported for tests. */
export function browserProfileSitesIn(file: string, text: string, root: string): BrowserProfileSite[] {
  const sites: BrowserProfileSite[] = [];
  const vendor = VENDOR_FLAG_DOCS.test(file);
  text.split(/\r?\n/).forEach((line, i) => {
    // `open --help` output quoted in a doc lists the flag; it does not use it.
    const persistent = !vendor && [...line.matchAll(/--persistent\b/g)].some((m) => {
      const before = line.slice(0, m.index);
      return /playwright-cli|\bopen\b/.test(before) && !/--help\b/.test(before) && !NEGATED.test(before);
    });
    if (persistent) { sites.push({ file, line: i + 1, flag: '--persistent', reason: 'persistent' }); }
    for (const m of line.matchAll(PROFILE_FLAG)) {
      const value = m[1] ?? m[2] ?? m[3];
      const reason = profileValueProblem(value, line, root);
      if (reason) { sites.push({ file, line: i + 1, flag: `--profile=${value}`, reason }); }
    }
  });
  return sites;
}

/**
 * Lines of the project's own skills, commands and instructions that open a
 * browser on a disk profile the doctrine retired: `--persistent`, or a
 * `--profile` that is relative or inside the repo (browser-sessions.md §2).
 * Read-only; unreadable or oversized files are skipped.
 */
export function browserProfileDrift(root: string): BrowserProfileSite[] {
  const seen = new Set<string>();
  const sites: BrowserProfileSite[] = [];
  const visit = (abs: string): void => {
    let real: string;
    try { real = fs.realpathSync(abs); }
    catch { return; }
    if (seen.has(real)) { return; }
    seen.add(real);
    let stat: fs.Stats;
    try { stat = fs.statSync(real); }
    catch { return; }
    if (stat.isDirectory()) {
      const name = path.basename(abs);
      if (name === 'node_modules' || name === '.git' || name.endsWith('-workspace')) { return; }
      let entries: string[];
      try { entries = fs.readdirSync(abs).sort(); }
      catch { return; }
      for (const entry of entries) { visit(path.join(abs, entry)); }
      return;
    }
    if (!stat.isFile() || stat.size > MAX_SCANNED_BYTES || !SCANNED_EXTENSIONS.test(abs)) { return; }
    let text: string;
    try { text = fs.readFileSync(real, 'utf8'); }
    catch { return; }
    if (!text.includes('--p')) { return; }
    sites.push(...browserProfileSitesIn(path.relative(root, abs).split(path.sep).join('/'), text, root));
  };
  for (const rel of [...BROWSER_PROFILE_SCAN_FILES, ...BROWSER_PROFILE_SCAN_ROOTS]) { visit(path.join(root, rel)); }
  return sites;
}

// ============================================================================
// COLLECTOR
// ============================================================================

function readIfExists(filePath: string): string | null {
  try { return fs.readFileSync(filePath, 'utf8'); }
  catch { return null; }
}

function watchedSurface(filePath: string, source: 'upstream' | 'project' = 'upstream'): ParitySurface {
  if (filePath === '.mcp.json' || filePath === 'opencode.jsonc' || filePath === '.codex/config.toml' || filePath === '.pi/mcp.json') { return 'mcp'; }
  if (filePath === '.claude/settings.json') { return 'hooks'; }
  if (filePath.startsWith('.agents/skills/')) { return 'skills'; }
  // Synced component files kept as the project's own (.husky hooks, a declared path).
  if (filePath.startsWith('.husky/') || source === 'project') { return 'components'; }
  return 'instructions';
}

// ============================================================================
// ARCHIVED SKILLS (one nudge per skill)
// ============================================================================

function archivedSkillMarkerPath(root: string, skill: string): string {
  return path.join(root, ARCHIVED_SKILL_MARKER_DIR, `archived-skill-${skill.replace(/[^a-z0-9.-]+/gi, '_')}.marker`);
}

/**
 * Archived skills that still need a row: what THIS run archived (the migration
 * result, carried into the re-exec child by the wrapper) plus any directory
 * under `archivedSkillsDir` that was never nudged. A skill whose marker exists
 * is skipped, so the row appears once even though the archive dir (gitignored,
 * per developer) stays on disk until the user deletes it.
 */
export function archivedSkillsToReport(root: string, archivedSkillsDir: string, thisRun: readonly string[]): string[] {
  const names = new Set(thisRun);
  try {
    for (const d of fs.readdirSync(archivedSkillsDir, { withFileTypes: true })) {
      if (d.isDirectory()) { names.add(d.name); }
    }
  }
  catch { /* no archive dir: only this run's names, if any */ }
  return [...names].sort().filter(skill => !fs.existsSync(archivedSkillMarkerPath(root, skill)));
}

/** Write the one-nudge marker for each reported skill. Non-fatal: worst case we nudge again. */
export function persistArchivedSkillMarkers(root: string, skills: readonly string[]): void {
  for (const skill of skills) {
    try {
      const marker = archivedSkillMarkerPath(root, skill);
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, `${new Date().toISOString()}\n`);
    }
    catch { /* non-fatal */ }
  }
}

export interface GitStrategyStamp {
  present: boolean
  strategy: string | null
  source: string | null
}

/** `git_strategy` provenance from `.agents/project.yaml`, regex-read (no YAML parser in `cli/`). */
export function readGitStrategyStamp(projectYaml: string | null): GitStrategyStamp {
  if (projectYaml === null || !/^git_strategy:/m.test(projectYaml)) { return { present: false, strategy: null, source: null }; }
  const strategy = /^ {2}strategy:\s*([\w-]+)/m.exec(projectYaml)?.[1] ?? null;
  const source = /^\s+strategy_source:\s*([\w-]+)/m.exec(projectYaml)?.[1] ?? null;
  return { present: true, strategy, source };
}

/** A test file name `bun test` collects. */
const BUN_TEST_FILE = /(?:\.test|_test_|\.spec|_spec_)\.[cm]?[jt]sx?$/;

function hasTestFile(dir: string): boolean {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return false; }
  return entries.some(e => e.name !== 'node_modules' && e.name !== '.git' && (e.isDirectory() ? hasTestFile(path.join(dir, e.name)) : BUN_TEST_FILE.test(e.name)));
}

/**
 * The paths a `bun test` in a package.json script searches, when that run
 * finds no test file and so exits 1 ("no tests found"); null when every
 * `bun test` in the command finds one, or passes `--pass-with-no-tests`.
 */
export function bunTestFindsNothing(root: string, command: string): string[] | null {
  for (const segment of command.split(/&&|\|\||;/)) {
    const tokens = segment.trim().split(/\s+/);
    const at = tokens.findIndex((t, i) => t === 'bun' && tokens[i + 1] === 'test');
    if (at < 0 || tokens.includes('--pass-with-no-tests')) { continue; }
    let base = root;
    const targets: string[] = [];
    for (let i = at + 2; i < tokens.length; i++) {
      if (tokens[i] === '--cwd') { base = path.resolve(root, tokens[++i] ?? '.'); continue; }
      if (tokens[i].startsWith('-')) { continue; }
      targets.push(tokens[i]);
    }
    const searched = targets.length > 0 ? targets : ['.'];
    if (!searched.some(t => hasTestFile(path.resolve(base, t)))) {
      return searched.map(t => path.relative(root, path.resolve(base, t)).replace(/\\/g, '/') || '.');
    }
  }
  return null;
}

/**
 * Build the findings for this run. Reads the two trees and shells `git diff
 * --no-index` for counts; writes nothing.
 */
export function collectParityFindings(input: ParityInput): ParityFinding[] {
  const findings: Omit<ParityFinding, 'id'>[] = [];

  // 1. Watched files that drifted: section-level evidence, full diff for the
  //    file. Kept aside until the compat errors are known: a compat error on
  //    the same path folds the drift into its (blocking) row.
  //    A structural entry (project identity) fires only for upstream
  //    additions, labelled `informational`, and its keys are the evidence; a
  //    value-only difference is no row at all. Every one of these rows is a
  //    KEPT file (a watched path is never overwritten), and a kept path whose
  //    upstream hunk gates another file of this release says so and blocks.
  const drifted = new Map<string, Omit<ParityFinding, 'id'> & { projectOnly: boolean }>();
  for (const entry of input.drift) {
    const project = readIfExists(path.join(input.root, entry.path));
    const upstream = readIfExists(path.join(input.upstreamDir, entry.path));
    if (project === null || upstream === null) { continue; }
    const diff = diffNoIndex(path.join(input.root, entry.path), path.join(input.upstreamDir, entry.path));
    const prerequisite = prerequisiteFor(entry.path, input.prerequisites);
    // `entry.reason` is the watchlist's "why this is protected / what to adopt"
    // guidance (e.g. the api-login split's adoption nudge). It only reaches the
    // operator if it lands in the row's evidence, so every row appends it here.
    const withPrerequisite = (evidence: string): string => {
      const withReason = `${evidence}; ${entry.reason}`;
      return prerequisite === null ? withReason : `${withReason}; ${prerequisiteClause(prerequisite)}`;
    };
    if (entry.structural) {
      const evidence = structuralEvidence(entry.path, project, upstream);
      // A MISSING top-level block a shipped skill reads is not informational:
      // the skill fails at runtime in somebody's session instead of here, where
      // there is an operator and a prompt. It escalates even when
      // `structuralEvidence` found nothing else to say.
      const missingBlocks = missingConfigBlocks(entry.path, project, upstream, input.configBlockReaders);
      if (evidence === null && missingBlocks.length === 0) { continue; }
      const structural = [evidence, missingBlocks.length > 0 ? configBlockClause(missingBlocks) : null]
        .filter((part): part is string => part !== null)
        .join('; ');
      drifted.set(entry.path, { surface: watchedSurface(entry.path, entry.source), path: entry.path, evidence: withPrerequisite(structural), suggested: 'merge', blocking: prerequisite !== null || missingBlocks.length > 0, side: 'kept', diff, projectOnly: true });
      continue;
    }
    const { evidence, projectOnly, suggested } = watchedFileEvidence(entry.path, project, upstream, diff);
    // Neither husky hook is ever overwritten, so a consumer only learns about an
    // upstream fix to one if the row says so: the `--no-stash` flag (issue #28,
    // bug 2) and the gates split, without which no gate a future release adds
    // ever runs there. Both can be pending on the same hook.
    const hookNotes: { clause: string, note: string }[] = [];
    if (entry.path === HUSKY_PRE_COMMIT) {
      const noStash = lintStagedNoStashNote(project);
      if (noStash !== null) {
        hookNotes.push({ clause: 'lint-staged still runs without --no-stash, which breaks every commit behind the .claude/skills symlink', note: noStash });
      }
    }
    if (entry.path === HUSKY_PRE_COMMIT || entry.path === HUSKY_PRE_PUSH || entry.path === HUSKY_COMMIT_MSG) {
      const gates = frameworkGatesNote(project, entry.path);
      if (gates !== null) {
        hookNotes.push({ clause: `this hook does not source ${HUSKY_GATES_FILE}, so no gate a future release adds will ever run here`, note: gates });
      }
    }
    // An MCP host file still carrying a server upstream moved to harness level:
    // the row explains the move; the file is never overwritten.
    const harnessLevel = harnessLevelMcpNote(entry.path, project, upstream);
    if (harnessLevel !== null) { hookNotes.push(harnessLevel); }
    const retired = retiredMcpNote(entry.path, project, upstream);
    if (retired !== null) { hookNotes.push(retired); }
    drifted.set(entry.path, {
      surface: watchedSurface(entry.path, entry.source),
      path: entry.path,
      evidence: withPrerequisite([evidence, ...hookNotes.map(n => n.clause)].join('; ')),
      // A prerequisite row cannot be "reviewed later": the release is
      // half-delivered until its hunk lands, so it is a merge, and it blocks.
      suggested: prerequisite === null ? suggested : 'merge',
      blocking: prerequisite !== null,
      side: 'kept',
      diff,
      projectOnly,
      ...(hookNotes.length === 0 ? {} : { note: hookNotes.map(n => n.note).join('\n\n') }),
    });
  }

  // 2. Compat errors. MCP set errors fold into one finding per host; the rest
  //    stay one finding each. All of them block: the contract failed. A drifted watched file on
  //    the same path folds in: compat evidence first, drift evidence appended,
  //    the full diff kept for the saved file. Upstream's shape is suggested
  //    only when the project holds nothing of its own there; a project-only
  //    server, key or heading turns the suggestion into `merge` (still
  //    blocking: the contract is still broken).
  const compat: Omit<ParityFinding, 'id'>[] = [];
  const pushCompat = (finding: Omit<ParityFinding, 'id'>): void => {
    const drift = drifted.get(finding.path);
    if (!drift) { compat.push(finding); return; }
    drifted.delete(finding.path);
    const { projectOnly, ...driftFinding } = drift;
    compat.push({
      ...finding,
      evidence: `${finding.evidence}; ${driftFinding.evidence}`,
      suggested: finding.suggested === 'take upstream' && !projectOnly ? 'take upstream' : 'merge',
      // The watched copy is still the one on disk: the fold must not lose that.
      side: driftFinding.side,
      diff: driftFinding.diff,
    });
  };
  const mcpByHost = new Map<string, { missing: string[], extra: string[] }>();
  for (const error of input.compatErrors) {
    const missing = MCP_MISSING_RE.exec(error);
    const extra = MCP_EXTRA_RE.exec(error);
    const match = missing ?? extra;
    if (!match) {
      pushCompat({
        surface: compatErrorSurface(error),
        path: compatErrorPath(error),
        evidence: error,
        suggested: compatErrorSuggestion(error),
        blocking: true,
      });
      continue;
    }
    const host = match[2];
    const bucket = mcpByHost.get(host) ?? { missing: [], extra: [] };
    (missing ? bucket.missing : bucket.extra).push(match[1]);
    mcpByHost.set(host, bucket);
  }
  for (const [host, sets] of mcpByHost) {
    const parts: string[] = [];
    if (sets.missing.length > 0) { parts.push(`missing: ${sets.missing.join(', ')} (declared in .mcp.json)`); }
    // Servers only this host has are the project's integrations: the fix is to
    // declare them everywhere or drop them deliberately, never to overwrite
    // the file with upstream's copy.
    if (sets.extra.length > 0) { parts.push(`only here: ${sets.extra.join(', ')} (not in .mcp.json): declare them in ${otherMcpHostFiles(host, input.root)}, or remove them`); }
    pushCompat({
      surface: 'mcp',
      path: MCP_HOST_FILE[host] ?? host,
      evidence: parts.join('; '),
      suggested: sets.extra.length === 0 ? 'take upstream' : 'merge',
      blocking: true,
    });
  }
  // Compat warnings: a contract the project cannot satisfy by syncing (a
  // bootstrap-only file upstream improved later). Informational, never
  // blocking; the warning itself names what to add. One row per path: it
  // folds into a compat row already on that path, or onto its drift row.
  for (const warning of input.compatWarnings ?? []) {
    const warningPath = compatErrorPath(warning);
    const existing = compat.find(f => f.path === warningPath);
    if (existing) {
      existing.evidence = `${existing.evidence}; informational: ${warning}`;
      continue;
    }
    pushCompat({
      surface: compatErrorSurface(warning),
      path: warningPath,
      evidence: `informational: ${warning}`,
      suggested: 'merge',
      blocking: false,
      side: 'kept',
    });
  }
  // The doctrine ledger: one aggregated row for AGENTS.md sections this project
  // still lacks. Unlike every other watched-file row it is tracked by CONTENT,
  // so `keep project` does not retire it — writing the section does. It folds
  // onto the existing AGENTS.md drift row when there is one, so a run never
  // shows two rows about the same file.
  if (typeof input.doctrineDebt === 'string' && input.doctrineDebt !== '') {
    // The path comes from the caller, not from an import of `updater-doctrine`:
    // that module imports `markdownSectionDelta` from here, and taking the
    // constant back would close the cycle.
    const doctrinePath = input.doctrineFile ?? 'AGENTS.md';
    const existing = drifted.get(doctrinePath);
    if (existing) { existing.evidence = `${existing.evidence}; ${input.doctrineDebt}`; }
    else {
      findings.push({
        surface: 'instructions',
        path: doctrinePath,
        evidence: input.doctrineDebt,
        suggested: 'merge',
        blocking: false,
        side: 'kept',
      });
    }
  }

  // The instruction sections: the `agent-project.md` stub this run delivered (or
  // refused) and the heading map for an AGENTS.md that predates the split.
  // A row about a file that also drifted REPLACES that row's heading advice:
  // "keep project-only headings" is wrong for headings that now live in a
  // synced section. The doctrine debt stays on it.
  const instructionRows: InstructionRowInput[] = [];
  for (const row of input.instructionRows ?? []) {
    const existing = drifted.get(row.path);
    if (!existing) { instructionRows.push(row); continue; }
    existing.evidence = [row.evidence, input.doctrineDebt].filter(e => typeof e === 'string' && e !== '').join('; ');
    existing.suggested = row.suggested;
    if (row.note) { existing.note = row.note; }
  }

  findings.push(...[...drifted.values()].map(({ projectOnly: _projectOnly, ...finding }) => finding), ...compat);

  for (const row of instructionRows) {
    findings.push({ surface: 'instructions', path: row.path, evidence: row.evidence, suggested: row.suggested, blocking: false, ...(row.side ? { side: row.side } : {}), ...(row.note ? { note: row.note } : {}) });
  }
  if (input.ruleLines) {
    const doctrinePath = input.doctrineFile ?? 'AGENTS.md';
    const existing = findings.find(f => f.path === doctrinePath);
    if (existing) {
      existing.evidence = `${existing.evidence}; ${input.ruleLines.evidence}`;
      existing.note = [existing.note, input.ruleLines.note].filter(Boolean).join('\n\n');
    }
    else {
      findings.push({ surface: 'instructions', path: doctrinePath, evidence: input.ruleLines.evidence, suggested: 'merge', blocking: false, side: 'kept', note: input.ruleLines.note });
    }
  }

  // 3. Archived skills: the migration kept the legacy copy because upstream owns the name.
  for (const skill of input.archivedSkills) {
    const archived = path.join(input.archivedSkillsDir, skill);
    const canonical = path.join(input.root, '.agents', 'skills', skill);
    if (!fs.existsSync(archived)) { continue; }
    const diff = fs.existsSync(canonical) ? diffNoIndex(canonical, archived, { a: 'canonical', b: 'archived' }) : '';
    const stats = diffStats(diff);
    findings.push({
      surface: 'skills',
      path: path.relative(input.root, archived).replace(/\\/g, '/'),
      evidence: fs.existsSync(canonical)
        ? `archived collision vs .agents/skills/${skill}: ${formatStats(stats)}`
        : `archived; .agents/skills/${skill} no longer exists`,
      suggested: 'decide',
      blocking: false,
      diff: diff || undefined,
    });
  }

  // 3b. A leftover `.envrc` (direnv retired upstream): one informational row,
  //     the file itself is never touched.
  if (fs.existsSync(path.join(input.root, RETIRED_ENVRC))) {
    findings.push({
      surface: 'components',
      path: RETIRED_ENVRC,
      evidence: 'informational: upstream retired direnv and no longer ships or reads this file; every MCP server and each script load .env themselves, so secrets never need exporting into the shell. Left untouched: delete it (and `!.envrc` in .gitignore) when convenient, after moving any line of your own elsewhere',
      suggested: 'keep project',
      blocking: false,
    });
  }

  // 3c. The retired harness launch scripts (ADR-0014): one informational row,
  //     package.json itself is never touched.
  const harnessScripts = retiredHarnessScripts(input.root);
  if (harnessScripts.length > 0) {
    findings.push({
      surface: 'package',
      path: 'package.json',
      evidence: `informational: upstream retired the harness launch scripts ${harnessScripts.map(name => `\`${name}\``).join(', ')}: they export every .env value into the AI's own process, where any command it runs can read them. Open the harness directly (\`claude\`, \`codex\`, \`opencode\` or the desktop app); every MCP server and the test scripts load .env themselves, and the synced scripts/launch.ts refuses a harness binary. Left untouched: delete the scripts (and any doc of yours that names them) when convenient`,
      suggested: 'keep project',
      blocking: false,
    });
  }

  // 4. Harness commands. The alias layer is retired: a skill is invoked by its
  //    own name plus a mode, and nothing generates command files any more. A
  //    project that declared its own aliases keeps its wrapper files as plain
  //    harness commands; the overlay that listed them is inert, named once.
  //    A command that carried a skill's name was moved aside by the compat
  //    hook, one row each, so the project can port anything worth keeping.
  if (fs.existsSync(path.join(input.root, RETIRED_COMMAND_ALIAS_OVERLAY))) {
    findings.push({
      surface: 'components',
      path: RETIRED_COMMAND_ALIAS_OVERLAY,
      evidence: `informational: command aliases are retired and nothing reads this overlay any more; the commands it declared are plain harness command files now (${HARNESS_COMMAND_DIRS.join(', ')}): edit them there, and delete the overlay when convenient`,
      suggested: 'keep project',
      blocking: false,
    });
  }
  for (const moved of input.shadowingCommandsMoved ?? []) {
    findings.push({
      surface: 'skills',
      path: moved,
      evidence: `informational: this command had the name of a skill and would have replaced the skill's instructions; moved to ${SHADOWING_COMMANDS_BACKUP_DIR}/${moved}; port anything worth keeping into the skill, then drop the backup`,
      suggested: 'keep project',
      blocking: false,
    });
  }

  // 5. Components held back this run, with the lock cursor each one stays at
  //    and the entries that keep it there.
  if (input.heldBack.length > 0) {
    const anyDeletion = input.heldBack.some(h => (h.deletions ?? []).length > 0);
    findings.push({
      surface: 'components',
      path: '.template/boilerplate.lock.json',
      evidence: `held back: ${input.heldBack.map(describeHeldBack).join('; ')}; their other files still sync, and the lock's templateCommit waits for every component${anyDeletion ? '; a deletion is settled by answering it in an interactive `bun sync` (delete or keep, either releases it) or by deleting the file' : ''}`,
      suggested: 'decide',
      blocking: false,
    });
  }

  // 5a. Upstream deletions settled by keeping the file: the project's now.
  for (const kept of input.keptDeletions ?? []) {
    findings.push({
      surface: kept.path.startsWith('.agents/skills/') ? 'skills' : 'components',
      path: kept.path,
      evidence: `informational: upstream deleted this file and the project keeps it (${kept.reason === 'edited' ? 'its copy matches no upstream release: project content' : 'kept by your answer'}); later syncs no longer offer its deletion, delete it yourself if it is obsolete`,
      suggested: 'keep project',
      blocking: false,
    });
  }

  // 5b. `.context/PBI/` still tracked in git: one row on Componentes. The
  //     path list (hundreds of lines on a live run) lives in the recipe file,
  //     never in the prompt.
  //     The ignore clause is not decoration: the ladder is usually already
  //     correct (measured: full rule parity with upstream while 370 paths
  //     stayed tracked), so the first instinct — go fix `.gitignore` — is a
  //     detour. An ignore rule never untracks what is already in the index.
  // Context maps (cli/lib/context-maps.ts): a delivered skill whose map was
  // never generated, with the old markdown it replaces beside it when there is
  // some. Informational, never blocking: the map is generated by a skill step,
  // not by a sync, and the old files are input, never deletion candidates.
  for (const status of input.contextMaps ?? contextMapStatuses(input.root)) {
    const advice = contextMapAdvice(status);
    if (advice === null) { continue; }
    findings.push({
      surface: 'skills',
      path: mapRelPath(status.skill),
      evidence: `informational: ${advice}`,
      suggested: 'keep project',
      blocking: false,
    });
  }

  // The playwright-cli config ships once and is never overwritten, so a copy
  // scaffolded before ADR-0008 keeps launching every named session on ONE
  // shared on-disk profile. Informational: the fix is two deleted keys, and
  // the human decides when (browser-sessions.md, rule of the OK).
  const profileKeys = input.playwrightProfileKeys ?? legacyPlaywrightProfileKeys(input.root);
  if (profileKeys.length > 0) {
    findings.push({
      surface: 'components',
      path: PLAYWRIGHT_CLI_CONFIG,
      evidence: `informational: ${profileKeys.join(' and ')} still set: every session name shares one on-disk profile, so a named session isolates nothing; remove ${profileKeys.length === 1 ? 'that key' : 'both keys'} from "browser" (keep "headless": true), with the owner's OK. Doctrine: .agents/skills/agentic-qa-core/references/browser-sessions.md, .context/ADR/ADR-0008-browser-session-isolation.md`,
      suggested: 'merge',
      blocking: false,
      side: 'kept',
    });
  }

  // Same family, in the project's own words: a skill, command or instruction
  // that still opens a browser on a disk profile (`--persistent`, a relative or
  // in-repo `--profile`) leaves a full Chrome profile behind per ticket. One
  // row per file, every line named; the file is never rewritten.
  const profileSites = input.browserProfileSites ?? browserProfileDrift(input.root);
  const sitesByFile = new Map<string, BrowserProfileSite[]>();
  for (const site of profileSites) { sitesByFile.set(site.file, [...(sitesByFile.get(site.file) ?? []), site]); }
  for (const [file, sites] of sitesByFile) {
    findings.push({
      surface: /^\.(?:agents|claude)\/(?:skills|commands)\//.test(file) ? 'skills' : 'instructions',
      path: file,
      evidence: `informational: ${sites.map(s => `line ${s.line} ${s.flag} (${s.reason})`).join('; ')}: each such open leaves a full Chrome profile on disk that nothing removes. Tickets and workers run in memory (\`-s=<KEY> open\`, then \`state-load\` of the role's state file); only an owner account keeps a profile, at an absolute path under ~/.agentic-qa/playwright-profiles/<service>. Left untouched: edit the lines when convenient. Doctrine: .agents/skills/agentic-qa-core/references/browser-sessions.md §2, §8`,
      suggested: 'keep project',
      blocking: false,
    });
  }

  if (input.pbiCache && input.pbiCache.tracked > 0) {
    const testSpecs = input.pbiCache.testSpecs ?? 0;
    const specsClause = testSpecs > 0
      ? `; ${testSpecs} of them sit under a test-specs/ directory ([COMMIT] tier everywhere else in the doctrine): the recipe names them before untracking anything`
      : '';
    findings.push({
      surface: 'components',
      path: '.context/PBI/',
      evidence: `${input.pbiCache.tracked} tracked path(s) still in git (Jira cache, gitignored by design); an ignore rule does not untrack what is already in the index; run the recipe${specsClause}; migration recipe saved to ${input.pbiCache.recipePath}`,
      suggested: 'decide',
      blocking: false,
    });
  }

  // 6. Env keys upstream documents and the project lacks.
  if (input.envNewKeys.length > 0) {
    findings.push({
      surface: 'env',
      path: '.env',
      evidence: `upstream .env.example added ${input.envNewKeys.length} key(s): ${input.envNewKeys.join(', ')}`,
      suggested: 'decide',
      blocking: false,
    });
  }

  // The permission-list and hook merges are additive and already decided:
  // they ran, and this row says what they added so nothing is a surprise.
  // Informational, never blocking: an allow entry a project does not want is
  // re-expressible in `deny`, a deny entry in `updater.declined_denies` and a
  // hook command in `updater.declined_hooks`, so the row asks nothing of it.
  // A hook left out because its script is missing is news (the compat check
  // may still name it), so it raises the row on its own; a declined entry
  // alone is the project's standing decision and does not.
  const allowAdded = input.allowListAdded ?? [];
  const denyAdded = input.denyListAdded ?? [];
  const denyDeclined = input.denyListDeclined ?? [];
  const hooksAdded = input.hooksAdded ?? [];
  const hooksDeclined = input.hooksDeclined ?? [];
  const hooksSkipped = input.hooksSkipped ?? [];
  const folded = input.settingsDuplicatesFolded ?? [];
  if (allowAdded.length > 0 || denyAdded.length > 0 || hooksAdded.length > 0 || hooksSkipped.length > 0 || folded.length > 0) {
    const parts: string[] = [];
    if (allowAdded.length > 0) { parts.push(`${allowAdded.length} permission(s) added to permissions.allow: ${allowAdded.join(', ')}`); }
    if (denyAdded.length > 0) { parts.push(`${denyAdded.length} rule(s) added to permissions.deny: ${denyAdded.join(', ')}`); }
    if (denyDeclined.length > 0) { parts.push(`declined via ${DECLINED_DENIES_KEY}: ${denyDeclined.join(', ')}`); }
    if (hooksAdded.length > 0) { parts.push(`${hooksAdded.length} hook command(s) added as new groups: ${hooksAdded.join(', ')}`); }
    if (hooksDeclined.length > 0) { parts.push(`declined via ${DECLINED_HOOKS_KEY}: ${hooksDeclined.join(', ')}`); }
    if (hooksSkipped.length > 0) { parts.push(`not added, the script they run is missing: ${hooksSkipped.join(', ')}`); }
    if (folded.length > 0) { parts.push(`repeated key(s) folded into one list (JSON keeps only the last): ${folded.join(', ')}`); }
    const foldedUnder = (key: string): boolean => folded.some(at => at === key || at.startsWith(`${key}.`) || at.startsWith(`permissions.${key}`));
    const touched = (key: string): boolean => (key === 'deny' && denyAdded.length > 0) || (key === 'hooks' && hooksAdded.length > 0) || foldedUnder(key);
    const untouched = `${['deny', 'ask', 'hooks', 'env'].filter(key => !touched(key)).join('/')} untouched`;
    findings.push({
      surface: 'components',
      path: CLAUDE_SETTINGS_FILE,
      evidence: `informational: ${parts.join('; ')} (set-union with upstream, appended after the project's entries; ${untouched})`,
      suggested: 'keep project',
      blocking: false,
      side: 'kept',
    });
  }

  // `opencode.jsonc` is never merged (JSONC with comments, ordered rules where
  // the last match wins): the upstream deny rules it lacks become one row with
  // the block to paste. A pattern the project lists with any action is its
  // decision and never reported. Folds onto the file's drift or MCP row when
  // one exists: one row per path.
  // Not for a project that dropped OpenCode (ADR-0012), even when it kept the file.
  const opencodeGap = declaredHarnesses(input.root).harnesses.includes('opencode') ? opencodeDenyGap(input.root, input.upstreamDir) : null;
  if (opencodeGap !== null) {
    const count = opencodeGap.missing.reduce((n, m) => n + m.patterns.length, 0);
    const rules = opencodeGap.missing.map(m => `${m.tool}: ${m.patterns.join(', ')}`).join('; ');
    const evidence = `permission lacks ${count} upstream deny rule(s) (${rules}); never rewritten: paste the block from the saved prompt, or list a pattern yourself with another action to decline it`;
    const note = [`Deny rules to paste into ${OPENCODE_SETTINGS_FILE}:`, '', '```jsonc', opencodeGap.block, '```'].join('\n');
    const prior = findings.find(f => f.path === OPENCODE_SETTINGS_FILE);
    if (prior) {
      prior.evidence = `${prior.evidence}; ${evidence}`;
      prior.suggested = 'merge';
      prior.note = [prior.note, note].filter(Boolean).join('\n\n');
    }
    else {
      findings.push({ surface: watchedSurface(OPENCODE_SETTINGS_FILE), path: OPENCODE_SETTINGS_FILE, evidence, suggested: 'merge', blocking: false, side: 'kept', note });
    }
  }

  // 7. Synced files the project had edited and this run overwrote: the edit
  //    lives in the backup; the row says where, how far the two are apart,
  //    and how to keep the merge next time (`updater.protected_paths`). A
  //    path already protected never reaches here: it is never overwritten.
  for (const edit of input.localEdits ?? []) {
    const current = path.join(input.root, edit.path);
    const backupRel = edit.backupPath ? path.relative(input.root, edit.backupPath).replace(/\\/g, '/') : null;
    const diff = edit.backupPath && fs.existsSync(edit.backupPath) && fs.existsSync(current)
      ? diffNoIndex(edit.backupPath, current, { a: 'project-edit', b: 'applied' })
      : '';
    const stats = diffStats(diff);
    // Restoring a project's own skill from the backup leaves REGISTRY.md
    // built from the overwritten (upstream) content until the registry is
    // regenerated by hand: the row says so.
    const isSkillPath = edit.path.startsWith('.agents/skills/');
    const registryHint = isSkillPath ? '; after restoring, run bun run skills:registry' : '';
    findings.push({
      surface: isSkillPath ? 'skills' : edit.path.startsWith('.agents/instructions/') ? 'instructions' : 'components',
      path: edit.path,
      evidence: `project edit overwritten; backup: ${backupRel ?? 'none'}; ${diff ? `${formatStats(stats)} vs applied` : 'backup unavailable'}; ${PROTECT_HINT}${registryHint}`,
      suggested: 'merge',
      blocking: false,
      side: 'overwritten',
      diff: diff || undefined,
      note: protectNote(edit.path),
    });
  }

  // 8. package.json keys kept at the project's value: the terminal FYI is
  //    lost on a non-interactive run; the row survives, the values go to the file.
  for (const kept of input.packageJsonKept ?? []) {
    // A kept test script over tests that are gone (the boilerplate's own no
    // longer travel) fails every run: that is not a preference, it blocks.
    const empty = kept.section === 'scripts' ? bunTestFindsNothing(input.root, kept.localValue) : null;
    findings.push({
      surface: 'package',
      path: kept.file,
      evidence: empty
        ? `${kept.section}.${kept.key}: project value kept, and it will exit 1: \`bun test\` finds no test file under ${empty.map(p => `\`${p}\``).join(', ')} (the boilerplate's own tests no longer travel). Take upstream's value, or add --pass-with-no-tests`
        : `${kept.section}.${kept.key}: project value kept; upstream differs`,
      suggested: empty ? 'take upstream' : 'decide',
      blocking: empty !== null,
      side: 'kept',
      detail: `project (kept):\n  ${kept.localValue}\nupstream:\n  ${kept.upstreamValue}`,
    });
  }

  // 8b. A script appended this run whose target file is not in the project: it
  //     fails with "Module not found" the first time anyone runs it. Checked
  //     here, after every component and hook has written its files, because a
  //     target can arrive through a component synced after package.json.
  for (const appended of input.packageJsonAppended ?? []) {
    if (appended.section !== 'scripts') { continue; }
    const missing = scriptFileTargets(appended.value).filter((target) => {
      if (fs.existsSync(path.join(input.root, target))) { return false; }
      // A dry-run applied nothing: a target upstream ships is one the real run delivers.
      return !(input.dryRun === true && fs.existsSync(path.join(input.upstreamDir, target)));
    });
    if (missing.length === 0) { continue; }
    findings.push({
      surface: 'package',
      path: appended.file,
      evidence: `${appended.section}.${appended.key}: appended this run, but its target ${missing.map(t => `\`${t}\``).join(', ')} is not in this project, so \`bun run ${appended.key}\` fails with "Module not found". The file belongs to a path this sync did not deliver (a protected path, a harness left out, or a narrowed \`bun sync <component>\`): deliver it, or remove the script`,
      suggested: 'decide',
      blocking: true,
      side: 'kept',
      detail: `${appended.section}.${appended.key}:\n  ${appended.value}`,
    });
  }

  // 8b2. Dependencies appended this run exist only in package.json: the sync
  //      never installs. Until `bun install` runs, the binary a new script or
  //      hook calls (oxlint, say) is not on disk.
  const addedDeps = (input.packageJsonAppended ?? []).filter(a => a.section === 'dependencies' || a.section === 'devDependencies');
  if (addedDeps.length > 0) {
    findings.push({
      surface: 'package',
      path: addedDeps[0].file,
      evidence: `informational: this run added ${addedDeps.length} package(s) to package.json (${addedDeps.map(a => `\`${a.key}\``).join(', ')}) and installed none. Run \`bun install\` before the next commit or gate: until then a script or hook that calls them fails with "command not found".`,
      suggested: 'decide',
      blocking: false,
    });
  }

  // 8b3. Oxlint ships (`.oxlintrc.base.json` is on disk) but the project's
  //      pre-commit still runs ESLint on staged code: its `lint-staged` task is
  //      a kept project value, so the sync cannot switch it. One row names the
  //      exact change; nothing breaks if the project keeps ESLint there.
  if (fs.existsSync(path.join(input.root, '.oxlintrc.base.json'))) {
    const lintStaged = readLintStagedCommands(input.root);
    if (lintStaged.some(c => c.includes('eslint')) && !lintStaged.some(c => c.includes('oxlint'))) {
      findings.push({
        surface: 'package',
        path: 'package.json',
        evidence: 'informational: upstream now runs Oxlint (well under a second) in pre-commit and keeps ESLint as the gate in `lint:check`, `repo:check`, `pre-push` and CI. Your `lint-staged` still runs ESLint on staged code, so commits stay correct but slow. To switch, set the `*.{ts,tsx,js,jsx}` task to `["oxlint -c .oxlintrc.json"]` (needs `bun install` first and a `.oxlintrc.json` that extends `./.oxlintrc.base.json`); `bun run lint:fix` still autofixes style.',
        suggested: 'decide',
        blocking: false,
      });
    }
  }

  // 8c. A protected file's test held back with it: delivering upstream's test
  //     next to a kept copy that differs fails `bun test` on code nobody changed.
  for (const held of input.testSiblingsHeldBack ?? []) {
    findings.push({
      surface: 'components',
      path: held.path,
      evidence: `informational: held back with its protected file \`${held.protectedPath}\`: your copy differs from upstream's, and upstream's test asserts upstream's copy. Take both together when you merge \`${held.protectedPath}\` (\`bun test ${held.path}\` is the check)`,
      suggested: 'keep project',
      blocking: false,
      side: 'kept',
    });
  }

  // 8d. The boilerplate's own tests, fixtures and maintainer scripts no longer
  //     travel: upstream's unedited copies left this run (one row, with the
  //     backup), and every copy the project edited or protects stays, one row each.
  const removedCopies = input.boilerplateCopiesRemoved ?? [];
  if (removedCopies.length > 0) {
    const shown = removedCopies.slice(0, 5).map(p => `\`${p}\``).join(', ');
    const where = input.boilerplateCleanupBackup ? `; copies in \`${path.relative(input.root, input.boilerplateCleanupBackup)}\`` : '';
    findings.push({
      surface: 'components',
      path: removedCopies.length === 1 ? removedCopies[0] : `${removedCopies.length} boilerplate-only files`,
      evidence: `informational: ${input.boilerplateCleanupBackup ? 'removed' : 'the real run removes'} upstream's unedited copies of the boilerplate's own tests, fixtures and maintainer scripts, which no longer travel (${shown}${removedCopies.length > 5 ? `, and ${removedCopies.length - 5} more` : ''})${where}. Commit the deletions with the sync`,
      suggested: 'keep project',
      blocking: false,
      side: 'kept',
    });
  }
  for (const kept of input.boilerplateCopiesKept ?? []) {
    const why = kept.reason === 'edited'
      ? `your copy differs from upstream's, so it is yours now; it may fail against newer cli code (\`bun test ${kept.path}\` is the check), delete it if you do not need it`
      : kept.reason === 'protected'
        ? 'it is protected (or the test of a protected file), so the cleanup never touches it'
        : kept.reason === 'imported'
          ? `\`${kept.by ?? 'a kept file'}\` imports it, and removing it would break that file; delete both if you do not need them`
          : 'upstream\'s copy could not be read to prove it unedited, so it stays; delete it by hand if it is upstream\'s';
    findings.push({
      surface: 'components',
      path: kept.path,
      evidence: `informational: project-owned file under a boilerplate-only path, kept: ${why}`,
      suggested: 'keep project',
      blocking: false,
      side: 'kept',
    });
  }

  // 8e. A self-update parent older than this updater overwrote protected
  //     updater files: restored (informational), or the project's copy no longer
  //     loads with the new updater and upstream's stays in place (blocking).
  const repair = input.selfUpdateRepair;
  const repairBackup = repair?.backupDir ? `\`${path.relative(input.root, repair.backupDir)}\`` : 'the run\'s backup';
  for (const p of repair?.restored ?? []) {
    findings.push({
      surface: 'components',
      path: p,
      evidence: `informational: protected, and the previous updater overwrote it during the self-update; your copy was restored from ${repairBackup}. Later syncs keep it`,
      suggested: 'keep project',
      blocking: false,
    });
  }
  for (const p of repair?.unloadable ?? []) {
    findings.push({
      surface: 'components',
      path: p,
      evidence: `protected, but your copy no longer loads with the new updater, so upstream's copy is in place and yours is in ${repairBackup}. Merge your change into upstream's copy, keep the path in updater.protected_paths, and run \`bun sync\` again`,
      suggested: 'merge',
      blocking: true,
    });
  }

  // 9. Quality gates that failed after the apply. Informational (never
  //    blocking): a type or lint break the diff-based rows cannot see.
  for (const gate of input.gates ?? []) {
    if (gate.status === 'pass') { continue; }
    const head = gate.status === 'timeout'
      ? `skipped: no verdict within ${Math.round(gate.seconds)} s`
      : gate.status === 'error'
        ? `could not run (exit ${gate.exitCode ?? 'signal'})`
        : `exit ${gate.exitCode ?? 'signal'}; ${gate.errorCount} error(s)`;
    const parts = [head];
    if (gate.firstErrors.length > 0) { parts.push(`first: ${gate.firstErrors.join(' | ')}`); }
    if (gate.status === 'fail') {
      parts.push(gate.failingApplied.length > 0
        ? `applied this run: ${gate.failingApplied.join(', ')}`
        : 'none of the failing files was applied this run');
    }
    findings.push({
      surface: 'gates',
      path: gate.script,
      evidence: parts.join('; '),
      suggested: 'decide',
      blocking: false,
      detail: gate.output.trim() || undefined,
    });
  }

  // 10. Git strategy provenance: a shipped default nobody chose is a pending decision.
  const stamp = readGitStrategyStamp(readIfExists(path.join(input.root, '.agents', 'project.yaml')));
  if (fs.existsSync(path.join(input.root, '.agents', 'project.yaml'))) {
    if (!stamp.present) {
      findings.push({
        surface: 'git',
        path: '.agents/project.yaml',
        evidence: 'no git_strategy block (git-flow-master cannot read a branch policy)',
        suggested: 'decide',
        blocking: false,
      });
    }
    else if (stamp.source !== 'chosen') {
      findings.push({
        surface: 'git',
        path: '.agents/project.yaml',
        evidence: `git_strategy.meta.strategy_source: ${stamp.source ?? 'unset'} (strategy: ${stamp.strategy ?? 'unset'}, shipped default, never chosen)`,
        suggested: 'decide',
        blocking: false,
      });
    }
  }

  return redactFindings(findings, input.root).map((f, i) => ({ id: i + 1, ...f }));
}

// ============================================================================
// RENDERER
// ============================================================================

function surfaceRows(findings: ParityFinding[]): SurfaceRow[] {
  return SURFACE_ORDER.map((surface) => {
    const own = findings.filter(f => f.surface === surface);
    const state: SurfaceState = own.length === 0 ? 'ok' : own.some(f => f.blocking) ? 'blocked' : 'warn';
    const paths = [...new Set(own.map(f => f.path))];
    const shown = paths.slice(0, MAX_NAMES).join(', ') + (paths.length > MAX_NAMES ? ` (+${paths.length - MAX_NAMES})` : '');
    const cell = own.length === 0
      ? 'sin diferencias'
      : `${own.length} hallazgo${own.length === 1 ? '' : 's'}: ${shown}`;
    return { surface, label: SURFACE_LABEL_ES[surface], state, cell };
  });
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function buildParityPrompt(findings: ParityFinding[], meta: ParityMeta): string {
  const upstream = meta.upstreamSha ? meta.upstreamSha.slice(0, 7) : 'unknown';
  const lock = meta.lockSha ? meta.lockSha.slice(0, 7) : 'none';
  const dryRun = meta.dryRun === true;
  const evidenceCell = (f: ParityFinding): string => {
    const mark = dryRun && resolvedByApply(f) ? ` ${RESOLVED_BY_APPLY_MARK}` : '';
    return `${escapeCell(f.evidence)}${mark}`;
  };
  const rows = findings.map(f => `| ${f.id} | ${SURFACE_LABEL_EN[f.surface]} | ${escapeCell(f.path)} | ${f.side ?? '-'} | ${evidenceCell(f)} | ${f.suggested} |`);
  // A GitHub handle has a raw URL per file; a local clone (UPEX_TEMPLATE_REPO=/path) does not.
  const isGitHubHandle = /^[\w.-]+\/[\w.-]+$/.test(meta.templateRepo);
  const copies = isGitHubHandle ? `; upstream copies: https://raw.githubusercontent.com/${meta.templateRepo}/main/<path>` : '';
  return [
    `Parity review after \`bun sync${dryRun ? ' --dry-run' : ''}\` (upstream ${meta.templateRepo}@${upstream}, project lock ${lock}).`,
    'Present the table below to the user, one row per finding, and WAIT for a decision per row',
    '(keep project | take upstream | merge) BEFORE editing anything. Then apply only the chosen rows,',
    'run tests -> types -> lint, and report.',
    `Full diffs per row live in ${meta.promptFile}${copies}.`,
    'Rows marked BLOCKING failed a compatibility contract, or carry a hunk another file of this release depends on (the row says which gate proves it); both must be resolved before `bun run agents:compat:check` and the project gates pass.',
    '`Now` is the copy on disk today: `kept` = the project\'s (a protected or project-declared path, never overwritten), `overwritten` = upstream\'s (the project\'s version is in the backup the row names), `-` = the row is not a contest between two copies.',
    '`take upstream` is suggested only where the project lacks the content entirely; a row naming project-only servers, keys, headings or edits suggests `merge` (its backup or values are in the saved file).',
    'A `merge` row says what to port (upstream additions) and what to keep (project-only). A row labelled `informational` is a project identity file compared by keys only: merge = add the listed keys, never the values.',
    ...(dryRun
      ? [`Nothing was applied: rows marked ${RESOLVED_BY_APPLY_MARK} are the ones the real run fixes by itself (it rebuilds the generated surfaces), so this table lists MORE work than the run that applies. Do not plan manual edits from them.`]
      : []),
    '',
    '| # | Surface | File | Now | What differs (evidence) | Suggested |',
    '|---|---|---|---|---|---|',
    ...rows.map((row, i) => (findings[i].blocking ? row.replace(/ \|$/, ' (BLOCKING) |') : row)),
    '',
    'Post-merge: bun run agents:compat && bun run agents:compat:check && bun run repo:check',
  ].join('\n');
}

export function buildParityFileBody(findings: ParityFinding[], meta: ParityMeta): string {
  const today = new Date().toISOString().slice(0, 10);
  const evidence = findings.filter(f => f.diff || f.detail || f.note).flatMap(f => [
    `### ${f.id}. ${f.path}`,
    '',
    f.evidence,
    '',
    ...(f.diff || f.detail ? [f.diff ? '```diff' : '```text', (f.diff ?? f.detail ?? '').trimEnd(), '```', ''] : []),
    ...(f.note ? [f.note, ''] : []),
  ]);
  return [
    '# Parity plan — AI review prompt',
    '',
    `> **AUTO-GENERATED, SINGLE-USE.** Written by \`bun sync\` on ${today}.`,
    '> Paste the prompt below into your AI session, then delete this file.',
    '> It is regenerated (overwritten) on every run that ends with findings.',
    '',
    '```text',
    buildParityPrompt(findings, meta),
    '```',
    '',
    ...(evidence.length > 0 ? ['## Evidence (full diffs: `+` is what upstream has, `-` is what the project has; for an overwritten edit, `-` is the project edit and `+` what was applied)', '', ...evidence] : []),
  ].join('\n');
}

export function renderParityReport(findings: ParityFinding[], meta: ParityMeta): ParityReport {
  return {
    surfaces: surfaceRows(findings),
    prompt: buildParityPrompt(findings, meta),
    fileBody: buildParityFileBody(findings, meta),
  };
}

/**
 * The rows of a run the self-update aborted (`RunSummary.selfUpdateBlocked`):
 * the new updater does not load, the old one is back. One blocking row per
 * protected file it kept, the likely cause; one for `cli/` when none was kept.
 */
export function selfUpdateBlockedFindings(blocked: { protectedPaths: string[], error: string }): ParityFinding[] {
  const loader = redactSecretText(blocked.error.split('\n').find(line => line.trim() !== '') ?? 'the entry did not load');
  const paths = blocked.protectedPaths.length > 0 ? blocked.protectedPaths : ['cli/'];
  return paths.map((p, i) => ({
    id: i + 1,
    surface: 'components' as const,
    path: p,
    evidence: blocked.protectedPaths.length > 0
      ? `protected, and the new updater does not load with your copy, so the self-update was undone and the run stopped (loader: ${loader}). Merge upstream's changes into it, or drop it from updater.protected_paths, then run \`bun sync\` again`
      : `the new updater does not load, so the self-update was undone and the run stopped (loader: ${loader})`,
    suggested: 'merge' as const,
    blocking: true,
  }));
}

// ============================================================================
// EXIT VERDICT (--strict, aborts)
// ============================================================================

export interface StrictVerdict {
  exitCode: 0 | 1
  /** One line, or null when exit 0. */
  reason: string | null
}

/** Exit 1 under `--strict` when any finding blocks; warn + exit 0 otherwise. */
export function strictVerdict(strict: boolean, findings: ParityFinding[]): StrictVerdict {
  const blocking = findings.filter(f => f.blocking);
  if (!strict || blocking.length === 0) { return { exitCode: 0, reason: null }; }
  const paths = [...new Set(blocking.map(f => f.path))];
  return {
    exitCode: 1,
    reason: `--strict: ${blocking.length} hallazgo(s) bloqueante(s) de compatibilidad (${paths.slice(0, MAX_NAMES).join(', ')}${paths.length > MAX_NAMES ? ', …' : ''}). Corrige y vuelve a correr \`bun run agents:compat:check\`.`,
  };
}

export interface RunVerdict extends StrictVerdict {
  /** The closing line the wrapper prints through `tui.outro`. */
  outro: string
}

export const ABORTED_OUTRO = 'Abortado.';

/**
 * What the process reports at the end. An aborted run (a preflight refusal:
 * dirty tree, corrupt lock, clone failure, a declined migration or
 * self-update) is never a success: exit 1 and `Abortado.` in every mode. An
 * explicit prompt cancel (Ctrl-C) never reaches here: it throws and exits 130.
 * Otherwise `--strict` decides, and the outro names the mode.
 */
export function runVerdict(
  run: { aborted: boolean, dryRun: boolean, strict: boolean },
  findings: ParityFinding[],
): RunVerdict {
  if (run.aborted) { return { exitCode: 1, reason: null, outro: ABORTED_OUTRO }; }
  const strict = strictVerdict(run.strict, findings);
  if (strict.exitCode !== 0) { return { ...strict, outro: 'Sincronizacion completada con contratos rotos (--strict).' }; }
  return { ...strict, outro: run.dryRun ? 'Dry-run completado.' : 'Sincronizacion completada.' };
}
