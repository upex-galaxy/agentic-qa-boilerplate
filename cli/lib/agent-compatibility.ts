/**
 * @fileoverview Cross-harness compatibility engine — Claude skills alias,
 * hook adapters and MCP parity.
 *
 * WHY THIS LIVES IN `cli/lib/` AND NOT IN `scripts/`:
 * `cli/` is the updater's self-update component (`selfUpdateComponent: 'cli'`).
 * The updater refreshes `cli/` in place and re-execs itself BEFORE `scripts/`
 * is synced, so anything `cli/` imports must travel with `cli/`. When this
 * module lived in `scripts/`, a repo several releases behind downloaded the new
 * `cli/`, re-exec'd, and died on `Cannot find module '../scripts/…'` — with
 * `bun sync`, `--rollback`, `setup` and `setup:doctor` all dead at once,
 * because the failure is at module load.
 *
 * The invariant is enforced by the `no-restricted-imports` block scoped to
 * `cli/**` in `eslint.config.js`: NOTHING under `cli/` may import from a
 * sibling top-level directory.
 *
 * `scripts/agent-compatibility.ts` remains the `bun run agents:compat`
 * entrypoint and re-exports this module.
 */

import type { Stats } from 'node:fs';
import type { Harness, HarnessSelection } from './harness-selection.ts';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';

import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { validateEslintBlockWiring, validateHookCompatibility, validateMcpParityFindings, validateOxlintWiring } from './agent-compatibility-contracts.ts';
import { declaredHarnesses, skippedHarnessNotes } from './harness-selection.ts';
import { readSecretValues, redactAll } from './ui/redaction.ts';

/**
 * The retired one-line `CLAUDE.md`. Claude Code reads `AGENTS.md` natively
 * (code.claude.com/docs/en/memory, "AGENTS.md", v2.1.277 or later) when no
 * `CLAUDE.md` or `CLAUDE.local.md` sits in the working directory or above it,
 * so the boilerplate ships no `CLAUDE.md`, the updater deletes this exact
 * shim downstream, and `agents:compat` deletes it on repair. Any other
 * `CLAUDE.md` is the project's own and is never deleted.
 */
export const CLAUDE_INSTRUCTIONS_SHIM = '@AGENTS.md\n';

/** True for the retired shim, whatever its line endings or surrounding whitespace. */
export function isRetiredClaudeShim(text: string): boolean {
  return normalizeNewlines(text).trim() === CLAUDE_INSTRUCTIONS_SHIM.trim();
}

/** True when a `CLAUDE.md` imports `AGENTS.md` on a line of its own, so Claude Code still loads it. */
export function importsAgentsMd(text: string): boolean {
  return /^@(?:\.\/)?AGENTS\.md\s*$/m.test(normalizeNewlines(text));
}

/**
 * Line endings as this module generates them, so a comparison survives a
 * checkout that does not have `.gitattributes`.
 *
 * Every generated surface here is written with pure `\n`, but `.gitattributes`
 * is a file a downstream project can delete, and under `core.autocrlf=true`
 * git then hands back `\r\n`. Without this, the shim comparison THROWS —
 * taking down `agents:compat`, `agents:compat:check`, `repo:check` and the
 * pre-push hook at once.
 * `updater-harness-migration.ts` already keeps a loose comparison for exactly
 * this reason; this is the same defence, stated once.
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** OS-generated files that never count as skill content. */
export const OS_METADATA_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
export const POSIX_CLAUDE_SKILLS_TARGET = '../.agents/skills';
/**
 * The harness command directories (Claude Code, OpenCode). The boilerplate
 * ships no command files: a skill is invoked by its own name plus a mode. What
 * a project keeps here is its own, with one exception the check refuses: a
 * command whose name equals a repo skill. Claude Code registers both under the
 * same slash name, and the command body wins, so the AI would follow the
 * command's instructions instead of the skill's.
 */
export const HARNESS_COMMAND_DIRS = ['.claude/commands', '.opencode/commands'] as const;
/** Where `removeShadowingCommands` moves a shadowing command (gitignored by the `.backups*` rule). */
export const SHADOWING_COMMANDS_BACKUP_DIR = '.backups/shadowing-commands';
/**
 * The retired alias overlay. Nothing reads it any more; the updater names it
 * once (informational) so a project knows its declared commands are now plain
 * harness command files it edits by hand.
 */
export const RETIRED_COMMAND_ALIAS_OVERLAY = '.agents/compatibility/command-aliases.project.json';
/** The check's message when `.claude/skills` does not exist and nothing says it should not yet. */
export const SKILLS_ALIAS_MISSING_ERROR = 'Claude skills alias missing: .claude/skills';
/**
 * Written by `repairAgentSurfaces({ deferSkillsAlias: true })` on the run that
 * applies the cross-harness migration, under the gitignored marker directory
 * the updater already owns. While it exists the check reports the alias as
 * `deferred` instead of missing, so the migration commit passes the pre-commit
 * gate; the next `repairClaudeSkillsAlias` (`bun run agents:compat`) creates
 * the alias and removes it.
 */
export const SKILLS_ALIAS_DEFERRED_MARKER = '.template/upstream-sha/claude-skills-alias.deferred';

export interface CompatibilityPaths {
  root: string
  instructions: string
  claudeMd: string
  canonicalSkills: string
  claudeSkills: string
}

export interface AliasStatus {
  path: string
  target: string
  type: 'symlink' | 'junction'
  status: 'created' | 'repaired' | 'valid'
}

export interface CompatibilityCheck {
  ok: boolean
  errors: string[]
  /**
   * Printed, never failing: a contract a downstream project cannot satisfy by
   * syncing (a bootstrap-only file upstream improved after it was delivered).
   * Each names the file and what to add. Empty in the boilerplate itself,
   * where the same finding is an error.
   */
  warnings: string[]
  /**
   * Informational, never failing: one line per harness the project does not
   * use (`codex: not declared ..., skipped`), plus any `harnesses:` value that
   * could not be used as written. See `declaredHarnesses`.
   */
  notes: string[]
  /** The harnesses this check covered. */
  harnesses: Harness[]
  /**
   * `deferred`: absent on purpose until the migration commit (see
   * SKILLS_ALIAS_DEFERRED_MARKER). `not-used`: Claude Code is not a harness
   * this project uses, so neither the alias nor `CLAUDE.md` is checked.
   */
  alias: Omit<AliasStatus, 'status'> & { status: 'missing' | 'invalid' | 'valid' | 'deferred' | 'not-used' }
}

/** The surface a compatibility error belongs to, so a report can group them. */
export type CompatibilityErrorGroup = 'alias' | 'commands' | 'hooks' | 'mcp' | 'lint' | 'instructions';

export const COMPATIBILITY_GROUP_ORDER: CompatibilityErrorGroup[] = ['instructions', 'alias', 'commands', 'hooks', 'mcp', 'lint'];

export const COMPATIBILITY_GROUP_LABEL: Record<CompatibilityErrorGroup, string> = {
  instructions: 'Instructions (AGENTS.md, no CLAUDE.md hiding it, canonical skills)',
  alias: 'Claude skills alias (.claude/skills)',
  commands: 'Commands shadowing a skill (.claude/commands, .opencode/commands)',
  hooks: 'Hook adapters',
  mcp: 'MCP parity (.mcp.json, opencode.jsonc, .codex/config.toml, .pi/mcp.json, .agents/mcp_config.json, .github/mcp.json)',
  lint: 'Lint config wiring (eslint.config.js <- eslint.config.base.js, .oxlintrc.json <- .oxlintrc.base.json)',
};

/**
 * The files named by the "file missing" errors: what a declared harness lacks.
 * `agents:compat` cannot make them; `bun sync` delivers what upstream ships.
 */
export function missingHarnessFiles(errors: readonly string[]): string[] {
  const found = errors.flatMap(error => /^(?:Hook compatibility file missing|MCP config missing for \w+): (\S+)/.exec(error)?.[1] ?? []);
  return [...new Set(found)];
}

/** Classify one error message by its wording (the messages are ours). */
export function compatibilityErrorGroup(message: string): CompatibilityErrorGroup {
  // An MCP config error names its file even when the parser's message lacks
  // the word (e.g. a placeholder Codex refuses).
  if (/\bMCP\b|\.mcp\.json|opencode\.jsonc|\.codex\/config\.toml|\.pi\/mcp\.json|\.agents\/mcp_config\.json|\.github\/mcp\.json/.test(message)) { return 'mcp'; }
  if (/command shadows skill/i.test(message)) { return 'commands'; }
  if (/skills alias|\.claude\/skills/i.test(message)) { return 'alias'; }
  if (/hook/i.test(message)) { return 'hooks'; }
  // A synced block that the project-owned consumer never wired: the rule is
  // on disk and enforcing nothing. Not an instructions problem.
  if (/eslint\.config/i.test(message)) { return 'lint'; }
  return 'instructions';
}

/** Errors bucketed per surface, in `COMPATIBILITY_GROUP_ORDER`; empty groups omitted. */
export function groupCompatibilityErrors(errors: readonly string[]): Array<{ group: CompatibilityErrorGroup, label: string, errors: string[] }> {
  const buckets = new Map<CompatibilityErrorGroup, string[]>();
  for (const error of errors) {
    const group = compatibilityErrorGroup(error);
    buckets.set(group, [...(buckets.get(group) ?? []), error]);
  }
  return COMPATIBILITY_GROUP_ORDER
    .filter(group => buckets.has(group))
    .map(group => ({ group, label: COMPATIBILITY_GROUP_LABEL[group], errors: buckets.get(group)! }));
}

/**
 * One line about the alias, printed whatever the overall verdict: "alias
 * pending the migration commit" and "MCP drift" must never collapse into one
 * flat failure.
 */
export function describeAliasStatus(alias: CompatibilityCheck['alias'] | AliasStatus): string {
  const where = `${alias.path} -> ${alias.target} (${alias.type})`;
  switch (alias.status) {
    case 'created': return `Claude skills alias created: ${where}`;
    case 'repaired': return `Claude skills alias repaired: ${where}`;
    case 'valid': return `Claude skills alias OK: ${where}`;
    case 'deferred': return 'Claude skills alias deferred until the migration commit (`bun run agents:compat` creates it afterwards).';
    case 'missing': return `Claude skills alias missing: ${alias.path} (run \`bun run agents:compat\`).`;
    case 'invalid': return `Claude skills alias invalid: ${alias.path} is not the generated ${alias.type} to ${alias.target}.`;
    case 'not-used': return 'Claude skills alias not checked: Claude Code is not a harness this project uses.';
  }
}

export function compatibilityPaths(root = process.cwd()): CompatibilityPaths {
  const resolvedRoot = resolve(root);
  return {
    root: resolvedRoot,
    instructions: join(resolvedRoot, 'AGENTS.md'),
    claudeMd: join(resolvedRoot, 'CLAUDE.md'),
    canonicalSkills: join(resolvedRoot, '.agents', 'skills'),
    claudeSkills: join(resolvedRoot, '.claude', 'skills'),
  };
}

function aliasType(platform: NodeJS.Platform): AliasStatus['type'] {
  return platform === 'win32' ? 'junction' : 'symlink';
}

function desiredAliasTarget(paths: CompatibilityPaths, platform: NodeJS.Platform): string {
  return platform === 'win32' ? paths.canonicalSkills : POSIX_CLAUDE_SKILLS_TARGET;
}

/**
 * Whether a junction target points at the canonical skills directory.
 *
 * Called only from the `win32` branches, where the filesystem is
 * case-insensitive: `readlinkSync` can return a drive-letter (or any segment)
 * cased differently from `process.cwd()`, and a case-SENSITIVE comparison then
 * reports an unexpected target and makes the repair unlink and recreate a
 * junction that was already correct. Case-fold both sides.
 */
function resolvesToCanonical(
  linkPath: string,
  actualTarget: string,
  canonicalTarget: string,
): boolean {
  const resolvedTarget = isAbsolute(actualTarget)
    ? resolve(actualTarget)
    : resolve(join(linkPath, '..'), actualTarget);
  const fold = (path: string): string => normalize(path).toLowerCase();
  return fold(resolvedTarget) === fold(resolve(canonicalTarget));
}

function holdsForeignFiles(linkPath: string, canonicalSkills: string): boolean {
  if (!existsSync(linkPath)) { return false; }
  const linked = statSync(linkPath);
  const store = statSync(canonicalSkills);
  if (!linked.isDirectory() || (linked.dev === store.dev && linked.ino === store.ino)) { return false; }
  return readdirSync(linkPath).some(name => !OS_METADATA_FILES.has(name));
}

// The installer prints only the lines after the first one.
function foreignAliasRefusal(target: string, platform: NodeJS.Platform): string {
  const unlink = platform === 'win32' ? 'rmdir .claude\\skills' : 'rm .claude/skills';
  return [
    'Refusing to replace .claude/skills because it links to a folder that holds files.',
    `.claude/skills was left linked to ${target}. To get the generated alias: put every skill you still need under .agents/skills (a folder, or a link to its checkout), remove only the link with \`${unlink}\`, then run \`bun run agents:compat\`.`,
  ].join('\n');
}

function lstatIfPresent(path: string): Stats | null {
  try {
    return lstatSync(path);
  }
  catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT') { return null; }
    throw error;
  }
}

/**
 * True when `.claude/skills` is a real directory holding NOTHING but symlinks that
 * resolve inside `.agents/skills` — i.e. the shim the `skills` CLI writes.
 *
 * `bunx skills add` (project level) installs the skill body into `.agents/skills/<slug>/`
 * and then, for Claude Code compatibility, creates `.claude/skills/` as a REAL directory
 * containing one symlink per skill. That collides head-on with our single directory-level
 * alias: `bun setup` installs community skills BEFORE repairing compatibility, so a
 * clean clone hit "Refusing to replace" and the install aborted.
 *
 * Reclaiming that specific shape is lossless — every entry is a pointer, the bodies live
 * in the canonical store and are untouched. Anything else (a real subdirectory, a file, a
 * symlink aiming outside `.agents/skills`) means somebody put real work there, and the
 * caller must still refuse rather than delete it.
 */
function isSkillsCliShim(claudeSkills: string, canonicalSkills: string): boolean {
  let entries: string[];
  try { entries = readdirSync(claudeSkills); }
  catch { return false; }

  const canonical = resolve(canonicalSkills);
  return entries.every((entry) => {
    // Finder/Explorer leftovers carry no content: they must not make an otherwise
    // reclaimable shim look like a directory holding somebody's work.
    if (OS_METADATA_FILES.has(entry)) { return true; }
    const child = join(claudeSkills, entry);
    const stats = lstatIfPresent(child);
    if (stats === null || !stats.isSymbolicLink()) { return false; }
    const resolved = resolve(claudeSkills, readlinkSync(child));
    return isInside(resolved, canonical);
  });
}

/**
 * True when `target` is `parent` itself or sits under it.
 *
 * Uses `relative()` rather than a string prefix on purpose. `resolve()` returns
 * `C:\repo\.agents\skills` on Windows, so comparing against `` `${parent}/` `` never
 * matches there — every legitimate per-skill symlink would read as "content", the
 * alias repair would refuse, and a clean Windows install would abort. Same class of
 * separator bug a downstream user hit on Windows-with-bash, where `process.platform`
 * is still `win32` even though the shell is not.
 */
export function isInside(target: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function validateCanonicalSources(root = process.cwd(), harnesses: readonly Harness[] = declaredHarnesses(root).harnesses): string[] {
  const paths = compatibilityPaths(root);
  try {
    assertCanonicalSources(paths);
  }
  catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const claudeMd = harnesses.includes('claude') ? claudeMdProblem(paths) : null;
  return claudeMd ? [claudeMd] : [];
}

function assertCanonicalSources(paths: CompatibilityPaths): void {
  if (!existsSync(paths.instructions) || !lstatSync(paths.instructions).isFile()) {
    throw new Error(`Canonical instructions missing: ${relative(paths.root, paths.instructions)}`);
  }
  if (!existsSync(paths.canonicalSkills) || !lstatSync(paths.canonicalSkills).isDirectory()) {
    throw new Error(`Canonical skills directory missing: ${relative(paths.root, paths.canonicalSkills)}`);
  }
}

/**
 * Why the root `CLAUDE.md` breaks the instructions contract, or null. Absent
 * is the contract. The retired shim is stale (`agents:compat` deletes it). A
 * `CLAUDE.md` without an `@AGENTS.md` line makes Claude Code read it INSTEAD
 * of `AGENTS.md`. One that imports `AGENTS.md` is the project's own choice
 * (for a Claude Code older than v2.1.277, say) and passes.
 */
export function claudeMdProblem(paths: CompatibilityPaths): string | null {
  if (!existsSync(paths.claudeMd)) { return null; }
  if (!lstatSync(paths.claudeMd).isFile()) {
    return 'CLAUDE.md is not a regular file: Claude Code reads AGENTS.md natively, delete CLAUDE.md.';
  }
  const text = readFileSync(paths.claudeMd, 'utf8');
  if (isRetiredClaudeShim(text)) {
    return 'CLAUDE.md is the retired `@AGENTS.md` shim: Claude Code reads AGENTS.md natively (v2.1.277+). Fix: run `bun run agents:compat`, which deletes it.';
  }
  if (!importsAgentsMd(text)) {
    return 'CLAUDE.md hides AGENTS.md: Claude Code reads a CLAUDE.md instead of AGENTS.md when one exists. Move its content into AGENTS.md (or `.agents/instructions/agent-project.md`) and delete CLAUDE.md.';
  }
  return null;
}

/**
 * Files outside the repo's own `CLAUDE.md` that make Claude Code skip
 * `AGENTS.md` (code.claude.com/docs/en/memory, "When Claude Code reads
 * AGENTS.md"): a `CLAUDE.local.md` or `.claude/CLAUDE.md` in the checkout, and
 * a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in any folder above
 * it. The user's own `~/.claude/CLAUDE.md` does not count. Absolute paths.
 */
export function claudeMdShadows(root = process.cwd(), home = process.env.HOME ?? process.env.USERPROFILE ?? ''): string[] {
  const resolvedRoot = resolve(root);
  const userFile = home ? resolve(home, '.claude', 'CLAUDE.md') : '';
  const found: string[] = [];
  const look = (dir: string, names: readonly string[]): void => {
    for (const name of names) {
      const path = join(dir, name);
      if (path !== userFile && existsSync(path)) { found.push(path); }
    }
  };
  look(resolvedRoot, ['CLAUDE.local.md', join('.claude', 'CLAUDE.md')]);
  for (let dir = dirname(resolvedRoot); ; dir = dirname(dir)) {
    look(dir, ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md']);
    if (dirname(dir) === dir) { break; }
  }
  return found;
}

/** Deletes the root `CLAUDE.md` when it is the unmodified retired shim. True when it did. */
export function removeRetiredClaudeShim(root = process.cwd()): boolean {
  const { claudeMd } = compatibilityPaths(root);
  if (!existsSync(claudeMd) || !lstatSync(claudeMd).isFile() || !isRetiredClaudeShim(readFileSync(claudeMd, 'utf8'))) { return false; }
  rmSync(claudeMd);
  return true;
}

/** Slugs of the repo skills: every `.agents/skills/<slug>/` that holds a `SKILL.md`. */
function repoSkillSlugs(canonicalSkills: string): Set<string> {
  let entries: string[];
  try { entries = readdirSync(canonicalSkills); }
  catch { return new Set(); }
  return new Set(entries.filter(entry => existsSync(join(canonicalSkills, entry, 'SKILL.md'))));
}

/** Every `*.md` under one command directory, recursively (Claude namespaces subdirectories, the name is still the file's). */
function commandFiles(root: string, directory: string): string[] {
  const out: string[] = [];
  const walk = (relDir: string): void => {
    let entries: string[];
    try { entries = readdirSync(join(root, relDir)); }
    catch { return; }
    for (const entry of entries.sort()) {
      if (OS_METADATA_FILES.has(entry)) { continue; }
      const rel = `${relDir}/${entry}`;
      const stats = lstatIfPresent(join(root, rel));
      if (stats === null) { continue; }
      if (stats.isDirectory()) { walk(rel); }
      else if (entry.endsWith('.md')) { out.push(rel); }
    }
  };
  walk(directory);
  return out;
}

/**
 * Harness command files whose name equals a repo skill, as repo-relative paths
 * with the skill they shadow. A same-name command replaces the skill's
 * instructions with its own body on Claude Code, and on OpenCode it offers a
 * second, divergent entry point: either way the AI stops reading the skill.
 */
export function commandsShadowingSkills(root = process.cwd()): Array<{ path: string, skill: string }> {
  const paths = compatibilityPaths(root);
  const skills = repoSkillSlugs(paths.canonicalSkills);
  if (skills.size === 0) { return []; }
  const shadowing: Array<{ path: string, skill: string }> = [];
  for (const directory of HARNESS_COMMAND_DIRS) {
    for (const file of commandFiles(paths.root, directory)) {
      const name = file.slice(file.lastIndexOf('/') + 1, -'.md'.length);
      if (skills.has(name)) { shadowing.push({ path: file, skill: name }); }
    }
  }
  return shadowing;
}

function validateNoShadowingCommands(root: string): string[] {
  return commandsShadowingSkills(root).map(({ path, skill }) =>
    `Command shadows skill ${skill}: ${path}; a command with a skill's name hides the skill's instructions (\`bun run agents:compat\` moves it to ${SHADOWING_COMMANDS_BACKUP_DIR}/)`);
}

/**
 * Move every command that shadows a skill to `SHADOWING_COMMANDS_BACKUP_DIR`,
 * keeping its repo-relative path, and return what moved. A move, never a
 * delete: the file is the project's, and its body may hold something worth
 * porting into the skill. An existing backup of the same path is overwritten.
 */
export function removeShadowingCommands(root = process.cwd()): string[] {
  const resolvedRoot = resolve(root);
  const moved: string[] = [];
  for (const { path } of commandsShadowingSkills(resolvedRoot)) {
    const backup = join(resolvedRoot, SHADOWING_COMMANDS_BACKUP_DIR, path);
    mkdirSync(join(backup, '..'), { recursive: true });
    writeFileSync(backup, readFileSync(join(resolvedRoot, path)));
    unlinkSync(join(resolvedRoot, path));
    moved.push(path);
  }
  return moved;
}

export function claudeSkillsAliasPlan(
  root = process.cwd(),
  platform: NodeJS.Platform = process.platform,
): Omit<AliasStatus, 'status'> {
  const paths = compatibilityPaths(root);
  return {
    path: paths.claudeSkills,
    target: desiredAliasTarget(paths, platform),
    type: aliasType(platform),
  };
}

export function checkAgentCompatibility(
  root = process.cwd(),
  platform: NodeJS.Platform = process.platform,
  selection: HarnessSelection = declaredHarnesses(root),
): CompatibilityCheck {
  const paths = compatibilityPaths(root);
  const type = aliasType(platform);
  const target = desiredAliasTarget(paths, platform);
  const errors: string[] = [];
  const warnings: string[] = [];
  const harnesses = selection.harnesses;
  const notes = [...skippedHarnessNotes(selection), ...selection.warnings];
  const usesClaude = harnesses.includes('claude');

  try {
    assertCanonicalSources(paths);
    const claudeMd = usesClaude ? claudeMdProblem(paths) : null;
    if (claudeMd) { errors.push(claudeMd); }
    errors.push(...validateNoShadowingCommands(paths.root));
    errors.push(...validateHookCompatibility(paths.root, harnesses));
    const mcp = validateMcpParityFindings(paths.root, { harnesses });
    errors.push(...mcp.errors);
    warnings.push(...mcp.warnings);
    errors.push(...validateEslintBlockWiring(paths.root));
    errors.push(...validateOxlintWiring(paths.root));
  }
  catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  const result = (status: CompatibilityCheck['alias']['status']): CompatibilityCheck => {
    const values = readSecretValues(paths.root);
    const clean = (lines: string[]): string[] => lines.map(line => redactAll(line, values));
    return {
      ok: errors.length === 0,
      errors: clean(errors),
      warnings: clean(warnings),
      notes: clean(notes),
      harnesses,
      alias: { path: paths.claudeSkills, target, type, status },
    };
  };

  if (!usesClaude) { return result('not-used'); }

  const entry = lstatIfPresent(paths.claudeSkills);
  if (entry === null) {
    if (existsSync(join(paths.root, SKILLS_ALIAS_DEFERRED_MARKER))) {
      return result('deferred');
    }
    errors.push(SKILLS_ALIAS_MISSING_ERROR);
    return result('missing');
  }

  if (!entry.isSymbolicLink()) {
    errors.push('Refusing compatibility state: .claude/skills exists but is not a generated symlink or junction.');
    return result('invalid');
  }

  const actualTarget = readlinkSync(paths.claudeSkills);
  const exactTarget = platform === 'win32'
    ? resolvesToCanonical(paths.claudeSkills, actualTarget, paths.canonicalSkills)
    : actualTarget === POSIX_CLAUDE_SKILLS_TARGET;
  if (!exactTarget) {
    errors.push(`Claude skills alias has unexpected target: ${actualTarget}`);
    return result('invalid');
  }

  return result('valid');
}

export interface AgentSurfaceRepair {
  /** Null when the alias was deferred (see `deferSkillsAlias`) or Claude Code is not in use. */
  alias: AliasStatus | null
  /** Commands that shadowed a skill, moved to `SHADOWING_COMMANDS_BACKUP_DIR` by this repair. */
  shadowingCommandsMoved: string[]
  /** True when this repair deleted the retired `CLAUDE.md` shim. */
  removedClaudeShim: boolean
  check: CompatibilityCheck
  aliasDeferred: boolean
}

/**
 * What `bun sync` does after every apply, and `bun run agents:compat` on
 * demand: delete the retired `CLAUDE.md` shim, repair the alias, move any
 * command that shadows a skill out of the way, run the check.
 *
 * `deferSkillsAlias` is for the run in which the cross-harness migration just
 * unindexed a committed `.claude/skills/` tree: those deletions are staged, and
 * git refuses to touch an index entry behind a symlink (`is beyond a symbolic
 * link`), so creating the alias now would break lint-staged on the very commit
 * that records the migration. The alias waits for `bun run agents:compat`
 * after that commit; the marker makes the check (and the pre-commit gate that
 * runs it) treat its absence as expected rather than as a broken contract, and
 * every other contract is still enforced.
 */
export function repairAgentSurfaces(
  root = process.cwd(),
  options: { deferSkillsAlias?: boolean } = {},
  platform: NodeJS.Platform = process.platform,
): AgentSurfaceRepair {
  const resolvedRoot = resolve(root);
  const removedClaudeShim = removeRetiredClaudeShim(resolvedRoot);
  let alias: AliasStatus | null = null;
  const usesClaude = declaredHarnesses(resolvedRoot).harnesses.includes('claude');
  if (!usesClaude) {
    // No Claude Code here: no alias to create or defer.
  }
  else if (options.deferSkillsAlias) {
    const marker = join(resolvedRoot, SKILLS_ALIAS_DEFERRED_MARKER);
    mkdirSync(join(marker, '..'), { recursive: true });
    writeFileSync(marker, `${new Date().toISOString()}\n`);
  }
  else {
    alias = repairClaudeSkillsAlias(resolvedRoot, platform);
  }
  const shadowingCommandsMoved = removeShadowingCommands(resolvedRoot);
  const check = checkAgentCompatibility(resolvedRoot, platform);
  return { alias, shadowingCommandsMoved, removedClaudeShim, check, aliasDeferred: usesClaude && options.deferSkillsAlias === true };
}

export function repairClaudeSkillsAlias(
  root = process.cwd(),
  platform: NodeJS.Platform = process.platform,
): AliasStatus {
  const paths = compatibilityPaths(root);
  assertCanonicalSources(paths);
  mkdirSync(join(paths.root, '.claude'), { recursive: true });
  // The alias exists (or is about to) from here on: the deferral is over.
  rmSync(join(paths.root, SKILLS_ALIAS_DEFERRED_MARKER), { force: true });

  const target = desiredAliasTarget(paths, platform);
  const type = aliasType(platform);
  let status: AliasStatus['status'] = 'created';

  const entry = lstatIfPresent(paths.claudeSkills);
  if (entry !== null) {
    if (!entry.isSymbolicLink()) {
      // Reclaim the `skills` CLI's per-skill symlink shim (see isSkillsCliShim);
      // refuse anything holding real content.
      if (entry.isDirectory() && isSkillsCliShim(paths.claudeSkills, paths.canonicalSkills)) {
        rmSync(paths.claudeSkills, { recursive: true, force: true });
        symlinkSync(target, paths.claudeSkills, platform === 'win32' ? 'junction' : 'dir');
        return { path: paths.claudeSkills, target, type, status: 'repaired' };
      }
      throw new Error('Refusing to replace .claude/skills because it is a real directory or file, not a generated alias.');
    }

    const actualTarget = readlinkSync(paths.claudeSkills);
    const isExpected = platform === 'win32'
      ? resolvesToCanonical(paths.claudeSkills, actualTarget, paths.canonicalSkills)
      : actualTarget === POSIX_CLAUDE_SKILLS_TARGET;
    if (isExpected) {
      return { path: paths.claudeSkills, target, type, status: 'valid' };
    }

    if (holdsForeignFiles(paths.claudeSkills, paths.canonicalSkills)) {
      throw new Error(foreignAliasRefusal(actualTarget, platform));
    }
    unlinkSync(paths.claudeSkills);
    status = 'repaired';
  }

  symlinkSync(target, paths.claudeSkills, platform === 'win32' ? 'junction' : 'dir');
  return { path: paths.claudeSkills, target, type, status };
}
