#!/usr/bin/env bun
/**
 * lint-vars.ts — validates the agentic variable system in this repo.
 *
 * Four variable syntaxes coexist:
 *   1. {{VAR_NAME}}   (UPPER_SNAKE_CASE) — project variable; MUST be declared in
 *                      `.agents/project.yaml`. Resolution rules:
 *                      - Flat key (e.g. PROJECT_NAME -> `project.project_name`):
 *                        the bare reference resolves to the flat YAML leaf.
 *                      - Env-scoped key (e.g. WEB_URL -> `environments[active_env].web_url`):
 *                        the bare reference resolves against the active environment
 *                        at AI runtime (session override > `testing.default_env`).
 *                        From the linter's perspective, "declared as env-scoped"
 *                        means the snake_case name appears under at least one
 *                        environment in `environments:`.
 *   2. {{environments.<env>.<var>}} — explicit env-scoped reference. Resolves
 *                      directly to `environments.<env>.<var>` regardless of
 *                      active env. The linter validates that <env> is a real
 *                      environment in the YAML AND that <var> exists under it.
 *   3. <<VAR_NAME>>   — session variable; computed at runtime, never declared.
 *                      We only count and info-log these.
 *   4. {{jira.<slug>}} (lowercase dot-notation) — Jira custom field reference.
 *                      MUST resolve to a slug declared in `.agents/jira-required.yaml`
 *                      under either `required:` or `optional:`. The manifest is the
 *                      canonical declaration of slugs the methodology consumes.
 *                      Validating that those declared slugs actually exist in
 *                      the user's Jira (`.agents/jira-fields.json`) is owned by
 *                      `bun run jira:check`.
 *   4a. {{jira.link_types.<slug>}} and {{jira.link_types.<slug>.<sub>}} —
 *                      link-type reference. <slug> must resolve to a key under
 *                      `link_types.required:` or `link_types.optional:` in
 *                      `.agents/jira-required.yaml`. The optional <sub> segment
 *                      (name / outward / inward / fallback) must be in the
 *                      allowed sub-field set. Validating that those declared
 *                      slugs actually resolve in the workspace catalog
 *                      (`.agents/jira-link-types.json`) is owned by
 *                      `bun run jira:check`.
 *
 * Exit code: 0 if no ERRORs, 1 otherwise. WARNs do not affect exit code.
 */

import type { Dirent } from 'node:fs';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { CHECKS_KEY, matchesAny, readChecks, refusedSkipPaths, unmatchedGlobs } from '../cli/lib/check-scope.ts';

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

const REPO_ROOT = join(import.meta.dir, '..');
const PROJECT_YAML = join(REPO_ROOT, '.agents', 'project.yaml');
const JIRA_REQUIRED_YAML = join(REPO_ROOT, '.agents', 'jira-required.yaml');
const JIRA_CATALOG_JSON = join(REPO_ROOT, '.agents', 'jira-fields.json');
const JIRA_WORKFLOWS_JSON = join(REPO_ROOT, '.agents', 'jira-workflows.json');

// Directories to scan recursively.
const SCAN_ROOTS = [
  '.claude',
  '.agents/skills',
  'templates',
  '.context',
];

// Single root-level file to also scan.
const SCAN_FILES = [
  'AGENTS.md',
];

// Directories to skip outright while walking.
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'worktrees', // git worktrees under .claude/ are another branch's checkout — not this tree
  'PBI', // [SYNC] files owned by sync-jira-issues.ts — Jira data cache, never contain {{VAR}} / <<VAR>> / {{jira.*}} syntax. Skipping avoids walking thousands of synced .md files in mature projects.
  '.scratch',
  'tests',
  'api',
  'cli',
  'scripts',
  'config',
  'dist',
  'coverage',
  '.agents', // never lint our own source-of-truth
]);

/**
 * Variables no skill references with `{{...}}` because code reads them straight
 * from `project.yaml`. Each entry names the file and the text that proves it, so
 * an entry whose consumer is gone stops suppressing and the warning returns.
 */
const CODE_READ_VARS: Record<string, { file: string, needle: string }> = {
  PROVIDER: { file: 'cli/install.ts', needle: 'INSTALL_SECRETS_PROVIDER' },
  WEBAPP_DOMAIN: { file: 'scripts/agents-setup.ts', needle: 'webapp_domain' },
};

function readByCode(name: string): boolean {
  const reader = CODE_READ_VARS[name];
  if (!reader) { return false; }
  try { return readFileSync(join(REPO_ROOT, reader.file), 'utf8').includes(reader.needle); }
  catch { return false; }
}

// Allowlist: identifiers that look like variables but are documentation strings
// describing the syntax itself. Each entry is [variableName, fileSubstring] —
// the linter ignores matches where both conditions hold.
const DOC_META_ALLOWLIST: Array<[string, string]> = [
  // §Critical Rules rule 9: "Use [TAG_TOOL] pseudocode and {{VARIABLES}} for dynamic content"
  ['VARIABLES', 'AGENTS.md'],
  // §Project Variables bootstrap instruction explaining the {{VAR_NAME}} syntax
  ['VAR_NAME', 'AGENTS.md'],
  // §Context Loading Map: ".agents/project.yaml — `{{VAR}}` source-of-truth"
  ['VAR', 'AGENTS.md'],
  // §Tool Resolution pseudocode type list: "`{{PROJECT_VAR}}` (from `.agents/project.yaml`)"
  ['PROJECT_VAR', 'AGENTS.md'],
  // §3.5 Validate / §Verify checklist: the test-framework-adaptation workflow documents the
  // {{VAR}} syntax inside `bun run vars:check` shell comments. The prose lives in the
  // skill reference — keep the entry pinned to that path, not to a bare filename.
  ['VAR', 'test-framework-adaptation/references/adaptation-workflow.md'],
  // resend-cli (vendored community skill) reference docs use Resend's own
  // Handlebars-style triple-mustache {{{VAR_NAME}}} email-template placeholders —
  // third-party syntax unrelated to this repo's {{VAR}} project convention.
  // PROJECT_RE matches the inner {{VAR_NAME}} substring of {{{VAR_NAME}}}.
  ['VAR_NAME', 'resend-cli/references/templates.md'],
  ['NAME', 'resend-cli/references/workflows.md'],
  ['PLAN', 'resend-cli/references/workflows.md'],
];

// -----------------------------------------------------------------------------
// Step 1 — load declared project variables from .agents/project.yaml
// -----------------------------------------------------------------------------

interface DeclaredVars {
  /** Flat keys (top-level sections, NOT under `environments:`), upper-cased. */
  flat: Set<string>
  /** Env-scoped key names (union across all envs), upper-cased. */
  envScoped: Set<string>
  /** Environment names declared under `environments:` (lower-case as in YAML). */
  envNames: Set<string>
  /** Per-env catalog: { local: Set<"web_url","api_url",...>, staging: ... } (snake_case). */
  envCatalog: Map<string, Set<string>>
}

// A list read directly by skills; while null it would look like a scalar {{VAR}} leaf.
const STRUCTURED_LIST_KEYS = new Set(['qa.critical_components']);

function loadDeclaredVariables(yamlPath: string): DeclaredVars {
  if (!existsSync(yamlPath)) {
    console.error(`FATAL: ${yamlPath} does not exist. Run Session 1 first.`);
    process.exit(1);
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  }
  catch (err) {
    console.error(`FATAL: cannot parse ${yamlPath}: ${(err as Error).message}`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`FATAL: ${yamlPath} must be a YAML mapping at the top level.`);
    process.exit(1);
  }
  const root = parsed as Record<string, unknown>;

  const flat = new Set<string>();
  const envScoped = new Set<string>();
  const envNames = new Set<string>();
  const envCatalog = new Map<string, Set<string>>();

  for (const [sectionName, sectionVal] of Object.entries(root)) {
    // `git_strategy` is read DIRECTLY by the git-flow-master skill — its leaves are NOT
    // {{VAR}} template variables, so they must not be harvested as declared vars.
    if (sectionName === 'git_strategy') { continue; }
    // `harnesses` is a top-level LIST read by the compatibility gates (ADR-0012),
    // not a {{VAR}} leaf.
    if (sectionName === 'harnesses') { continue; }
    // `capabilities` is a top-level LIST read by cli/lib/capability-selection.ts, not a {{VAR}} leaf.
    if (sectionName === 'capabilities') { continue; }
    // `board` is read directly by cli/lib/sprint-source/config.ts (ADR-0019),
    // not as {{VAR}} leaves: `timezone` must not become `{{TIMEZONE}}`.
    if (sectionName === 'board') { continue; }
    if (sectionName === CHECKS_KEY) { continue; }
    if (sectionName === 'environments') {
      // Nested: each child is an environment whose leaves are env-scoped vars.
      if (!sectionVal || typeof sectionVal !== 'object' || Array.isArray(sectionVal)) {
        console.error(`FATAL: ${yamlPath}: \`environments:\` must be a mapping.`);
        process.exit(1);
      }
      for (const [envName, envVal] of Object.entries(sectionVal as Record<string, unknown>)) {
        envNames.add(envName);
        const perEnv = new Set<string>();
        if (envVal && typeof envVal === 'object' && !Array.isArray(envVal)) {
          for (const leafKey of Object.keys(envVal)) {
            envScoped.add(leafKey.toUpperCase());
            perEnv.add(leafKey);
          }
        }
        envCatalog.set(envName, perEnv);
      }
      continue;
    }
    // Flat section: each SCALAR child is a flat {{VAR}} leaf. Nested-mapping leaves
    // (e.g. `qa.qa_epics`) are structured config read DIRECTLY by skills, not {{VAR}}
    // template variables, so they are NOT harvested as declared vars (same rationale
    // as the `git_strategy` carve-out above).
    if (sectionVal && typeof sectionVal === 'object' && !Array.isArray(sectionVal)) {
      for (const [leafKey, leafVal] of Object.entries(sectionVal as Record<string, unknown>)) {
        if (leafVal !== null && typeof leafVal === 'object') { continue; }
        if (STRUCTURED_LIST_KEYS.has(`${sectionName}.${leafKey}`)) { continue; }
        flat.add(leafKey.toUpperCase());
      }
    }
  }

  return { flat, envScoped, envNames, envCatalog };
}

/**
 * Manifest entry for one work_type — only the fields the linter cares about.
 * Statuses and transitions are stored as Sets of slugs for O(1) lookup.
 */
interface WorkTypeManifestEntry {
  jiraIssueType: string
  requiredStatuses: Set<string>
  requiredTransitions: Set<string>
}

interface ManifestSlugs {
  all: Set<string>
  required: number
  optional: number
  unmapped: number
  /** `work_types.<slug>` map. Empty if the manifest has no `work_types:` section. */
  workTypes: Map<string, WorkTypeManifestEntry>
  /** `link_types.required.*` + `link_types.optional.*` slugs. Empty if no `link_types:` section. */
  linkTypes: Set<string>
  /**
   * `required:` and `optional:` slugs by NAME, for the reverse check.
   *
   * `unmapped:` is deliberately absent: the manifest documents it as a slug the
   * methodology recognises semantically while no concrete Jira field exists
   * yet, so "nothing references it" is its normal state, not a finding.
   */
  requiredSlugs: Set<string>
  optionalSlugs: Set<string>
}

/**
 * Load the set of declared Jira slugs from `.agents/jira-required.yaml`.
 * `required:`, `optional:` AND `unmapped:` slugs are accepted — `unmapped:`
 * counts because the methodology recognises the slug semantically even if
 * no concrete Jira field exists yet, and skills are allowed to reference it.
 *
 * Also walks `work_types:` (using the same line-walking approach as
 * `scripts/sync-jira-workflows.ts:loadManifestWorkTypes`) so the linter can
 * validate the new `{{jira.work_type.*}}` / `{{jira.status.*}}` /
 * `{{jira.transition.*}}` syntaxes against the manifest declaration.
 */
function loadManifestSlugs(yamlPath: string): ManifestSlugs {
  if (!existsSync(yamlPath)) {
    console.error(`FATAL: ${yamlPath} does not exist. Required for Jira slug validation.`);
    process.exit(1);
  }
  const text = readFileSync(yamlPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  }
  catch (err) {
    console.error(`FATAL: cannot parse ${yamlPath}: ${(err as Error).message}`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`FATAL: ${yamlPath} must be a YAML mapping at the top level.`);
    process.exit(1);
  }
  const root = parsed as Record<string, unknown>;
  const required = (root.required ?? {}) as Record<string, unknown>;
  const optional = (root.optional ?? {}) as Record<string, unknown>;
  const unmapped = (root.unmapped ?? {}) as Record<string, unknown>;
  const all = new Set<string>([
    ...Object.keys(required),
    ...Object.keys(optional),
    ...Object.keys(unmapped),
  ]);

  const linkTypesRaw = (root.link_types ?? {}) as Record<string, unknown>;
  const ltReq = (linkTypesRaw.required ?? {}) as Record<string, unknown>;
  const ltOpt = (linkTypesRaw.optional ?? {}) as Record<string, unknown>;
  const linkTypes = new Set<string>([...Object.keys(ltReq), ...Object.keys(ltOpt)]);

  const workTypes = parseManifestWorkTypes(text);

  return {
    all,
    required: Object.keys(required).length,
    optional: Object.keys(optional).length,
    unmapped: Object.keys(unmapped).length,
    workTypes,
    linkTypes,
    requiredSlugs: new Set(Object.keys(required)),
    optionalSlugs: new Set(Object.keys(optional)),
  };
}

/** Roots the `{{jira.*}}` scan does NOT cover, but which consume slugs as strings. */
const CODE_SCAN_ROOTS = ['scripts', 'cli', 'config', 'tests'];

/**
 * Manifest slugs that appear as a bare string anywhere in the code roots.
 *
 * Only ever used to SUPPRESS a declared-but-unused warning, so the match is
 * intentionally loose: a slug quoted in a lookup, a property access, a comment
 * that names it. Being generous here means a genuinely dead slug can hide
 * behind a mention, which costs one missed line on a worklist. Being strict
 * would mean warning about a field the API fixtures read every run, which is
 * how a warning gets ignored.
 */
function findSlugsReferencedInCode(manifest: ManifestSlugs): Set<string> {
  const found = new Set<string>();
  const candidates = [...manifest.requiredSlugs, ...manifest.optionalSlugs];
  if (candidates.length === 0) { return found; }
  for (const root of CODE_SCAN_ROOTS) {
    const abs = join(REPO_ROOT, root);
    if (!existsSync(abs)) { continue; }
    for (const file of walkCodeFiles(abs)) {
      let text: string;
      try { text = readFileSync(file, 'utf8'); }
      catch { continue; }
      for (const slug of candidates) {
        if (!found.has(slug) && slugUsedAsIdentifier(text, slug)) { found.add(slug); }
      }
      if (found.size === candidates.length) { return found; }
    }
  }
  return found;
}

/**
 * Whether `text` uses `slug` the way CODE uses a manifest slug, rather than the
 * way prose mentions a word.
 *
 * A plain substring match was the first attempt and it was useless: half these
 * slugs are ordinary English (`workflow`, `scope`, `evidence`, `fix`), so every
 * candidate matched some comment somewhere and the check reported zero findings
 * forever. A check that can only ever say "nothing" is worse than no check,
 * because it looks like coverage.
 *
 * The three shapes that are real consumption: a quoted key into
 * `jira-fields.json`, a property access, or a `{{jira.<slug>}}` template inside
 * a TS string. Prose does none of them.
 */
export function slugUsedAsIdentifier(text: string, slug: string): boolean {
  const esc = slug.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  return new RegExp(`(?:['"\`]${esc}['"\`]|\\.${esc}\\b|\\{\\{jira\\.${esc}\\b)`).test(text);
}

/** Every `.ts` / `.js` file under a root, skipping the usual noise. */
function walkCodeFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: Dirent[];
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) { continue; }
      out.push(...walkCodeFiles(full));
      continue;
    }
    if (/\.(?:ts|js|mjs|cjs)$/.test(entry.name)) { out.push(full); }
  }
  return out;
}

/**
 * Walk `.agents/jira-required.yaml` raw text and extract the `work_types:`
 * section into a map of `slug -> { jiraIssueType, requiredStatuses, requiredTransitions }`.
 *
 * Mirrors the line-walking grammar of `scripts/sync-jira-workflows.ts` so the
 * linter, the sync, and the check all agree on what the manifest declares.
 * No real YAML parsing — narrow, stable, no extra dep.
 */
function parseManifestWorkTypes(text: string): Map<string, WorkTypeManifestEntry> {
  const lines = text.split(/\r?\n/);
  const workTypes = new Map<string, WorkTypeManifestEntry>();

  let inWorkTypes = false;
  let currentSlug: string | null = null;
  let currentEntry: WorkTypeManifestEntry | null = null;
  let currentMap: 'required_statuses' | 'required_transitions' | null = null;

  const sectionRe = /^work_types:\s*$/;
  const topLevelRe = /^[a-z_][\w-]*:\s*(?:#.*)?$/;
  const workTypeHeaderRe = /^ {2}([a-z_][a-z0-9_]*):\s*$/;
  const subKeyRe = /^ {4}([a-z_][a-z0-9_]*):[ \t]*(\S.*)?$/;
  const entryRe = /^ {6}([a-z_][a-z0-9_]*):[ \t]*(?:\S.*)?$/;

  function finalize(): void {
    if (currentSlug && currentEntry) {
      workTypes.set(currentSlug, currentEntry);
    }
    currentSlug = null;
    currentEntry = null;
    currentMap = null;
  }

  for (const line of lines) {
    if (topLevelRe.test(line)) {
      if (inWorkTypes) { finalize(); }
      inWorkTypes = sectionRe.test(line);
      continue;
    }
    if (!inWorkTypes) { continue; }
    if (line.trim() === '' || line.trimStart().startsWith('#')) { continue; }

    const wtHeader = workTypeHeaderRe.exec(line);
    if (wtHeader) {
      finalize();
      currentSlug = wtHeader[1];
      currentEntry = {
        jiraIssueType: '',
        requiredStatuses: new Set<string>(),
        requiredTransitions: new Set<string>(),
      };
      currentMap = null;
      continue;
    }

    if (!currentEntry) { continue; }

    const subKey = subKeyRe.exec(line);
    if (subKey) {
      const key = subKey[1];
      const rawValue = (subKey[2] ?? '').trim();
      currentMap = null;
      if (key === 'jira_issue_type') {
        currentEntry.jiraIssueType = stripScalar(rawValue);
      }
      else if (key === 'required_statuses') {
        currentMap = 'required_statuses';
      }
      else if (key === 'required_transitions') {
        currentMap = 'required_transitions';
      }
      continue;
    }

    const entry = entryRe.exec(line);
    if (entry && currentMap) {
      const slug = entry[1];
      if (currentMap === 'required_statuses') {
        currentEntry.requiredStatuses.add(slug);
      }
      else {
        currentEntry.requiredTransitions.add(slug);
      }
    }
  }
  if (inWorkTypes) { finalize(); }

  return workTypes;
}

function stripScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null' || trimmed === '~') { return ''; }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith('\'') && trimmed.endsWith('\''))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Load `.agents/jira-fields.json` (the discovered catalog). Returns `null` if the
 * file is missing — option-value lookups will then be skipped without
 * blocking the lint (slug-only references still validate against the
 * manifest). Returns an empty record if the file exists but is the empty
 * `{}` placeholder.
 */
interface CatalogNestedOption {
  id: string
  children: Record<string, string>
}

interface CatalogEntry {
  id?: string
  type?: string
  name?: string
  options?: Record<string, string> | Record<string, CatalogNestedOption>
}

function loadCatalog(jsonPath: string): Record<string, CatalogEntry> | null {
  if (!existsSync(jsonPath)) { return null; }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
  }
  catch (err) {
    console.error(`FATAL: cannot parse ${jsonPath}: ${(err as Error).message}`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`FATAL: ${jsonPath} must be a JSON object.`);
    process.exit(1);
  }
  return parsed as Record<string, CatalogEntry>;
}

/**
 * Workflow catalog loader (`.agents/jira-workflows.json`). Returns `null` when
 * the file is absent so the linter still succeeds pre-sync; missing entries
 * are then treated as "not yet synced" warnings rather than hard errors.
 *
 * Shape mirrors `scripts/sync-jira-workflows.ts:OutputCatalog`.
 */
interface CatalogWorkflowStatus {
  id?: string | null
  name?: string | null
  category?: string | null
}

interface CatalogWorkflowTransition {
  id?: string | null
  name?: string | null
  from_status_id?: string | null
  to_status_id?: string | null
  from_canonical?: string | null
  to_canonical?: string | null
}

interface CatalogWorkflowEntry {
  jira_issue_type?: { id: string, name: string } | null
  workflow_scheme?: { id: string, name: string } | null
  workflow?: { id: string | null, name: string } | null
  statuses?: Record<string, CatalogWorkflowStatus>
  transitions?: Record<string, CatalogWorkflowTransition>
}

type WorkflowsCatalog = Record<string, CatalogWorkflowEntry>;

function loadWorkflowsCatalog(jsonPath: string): WorkflowsCatalog | null {
  if (!existsSync(jsonPath)) { return null; }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
  }
  catch (err) {
    console.error(`FATAL: cannot parse ${jsonPath}: ${(err as Error).message}`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`FATAL: ${jsonPath} must be a JSON object.`);
    process.exit(1);
  }
  return parsed as WorkflowsCatalog;
}

// -----------------------------------------------------------------------------
// Step 2 — recursive directory walk that respects skip-dirs and symlinks
// -----------------------------------------------------------------------------

function walkMarkdown(root: string, files: string[]): void {
  if (!existsSync(root)) { return; }

  let entries: string[];
  try {
    entries = readdirSync(root);
  }
  catch {
    return;
  }

  for (const name of entries) {
    const full = join(root, name);

    // lstat — do not follow symlinks. `.claude/skills` aliases the canonical
    // `.agents/skills` tree, which SCAN_ROOTS already includes directly.
    let stat;
    try {
      stat = lstatSync(full);
    }
    catch {
      continue;
    }
    if (stat.isSymbolicLink()) { continue; }

    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name)) { continue; }
      walkMarkdown(full, files);
    }
    else if (stat.isFile() && name.endsWith('.md')) {
      files.push(full);
    }
  }
}

function collectFiles(): string[] {
  const out: string[] = [];
  for (const r of SCAN_ROOTS) {
    walkMarkdown(join(REPO_ROOT, r), out);
  }
  for (const f of SCAN_FILES) {
    const full = join(REPO_ROOT, f);
    if (existsSync(full)) {
      const stat = lstatSync(full);
      if (!stat.isSymbolicLink()) { out.push(full); }
    }
  }
  return out;
}

// -----------------------------------------------------------------------------
// Step 3 — scan each file for variable occurrences
// -----------------------------------------------------------------------------

interface ProjectVarHit {
  name: string // upper-case
  file: string
  line: number
}

interface ExplicitEnvHit {
  env: string // lowercase env name
  varName: string // lowercase snake_case
  file: string
  line: number
}

interface JiraSlugHit {
  slug: string
  /** Lowercased option segment for `{{jira.<slug>.<option>}}`; `undefined` for bare slug refs. */
  option?: string
  /** Lowercased child segment for `{{jira.<slug>.<parent>.<child>}}` cascading refs. */
  child?: string
  /** Verbatim reference (without surrounding `{{` / `}}`). Used only in error messages. */
  raw: string
  file: string
  line: number
}

interface WorkTypeHit {
  slug: string
  raw: string
  file: string
  line: number
}

interface StatusHit {
  workType: string
  statusSlug: string
  /** Optional sub-key: `id` or `category`. */
  subKey?: string
  raw: string
  file: string
  line: number
}

interface TransitionHit {
  workType: string
  transitionSlug: string
  /** Optional sub-key: `name`. */
  subKey?: string
  raw: string
  file: string
  line: number
}

interface LinkTypeHit {
  /** Link-type slug (e.g. `test`, `problem_incident`). */
  slug: string
  /** Optional sub-field: name / outward / inward / fallback. Undefined for bare refs. */
  sub?: string
  /** Verbatim reference (without surrounding `{{` / `}}`). Used in error messages. */
  raw: string
  file: string
  line: number
}

interface ScanResult {
  projectVarHits: ProjectVarHit[]
  explicitEnvHits: ExplicitEnvHit[]
  sessionVarNames: Set<string>
  sessionVarOccurrences: number
  jiraSlugHits: JiraSlugHit[]
  workTypeHits: WorkTypeHit[]
  statusHits: StatusHit[]
  transitionHits: TransitionHit[]
  linkTypeHits: LinkTypeHit[]
  metaSkippedCount: number
}

// IMPORTANT: matchers must be ordered so explicit env refs do NOT also match
// the bare-form regex. We scan EXPLICIT_ENV_RE first per line, mark covered
// columns, then scan PROJECT_RE while skipping covered ranges.
const PROJECT_RE = /\{\{([A-Z_][A-Z0-9_]*)\}\}/g;
const EXPLICIT_ENV_RE = /\{\{environments\.([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\}\}/g;
// `{{jira.<slug>}}` (bare custom-field id reference)
//   OR `{{jira.<slug>.<option>}}` (plain-option value lookup)
//   OR `{{jira.<slug>.<parent>.<child>}}` (cascading-select value lookup).
// Slug must be a real declared custom-field slug (validated below).
//
// The newer work-type / status / transition substrates use literal-prefixed
// shapes (`{{jira.work_type.…}}`, `{{jira.status.…}}`, `{{jira.transition.…}}`).
// Those are matched by the dedicated regexes below FIRST, and JIRA_RE skips
// any match whose first segment is one of those reserved literals so each
// reference is counted exactly once.
const JIRA_RE = /\{\{jira\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?)?\}\}/g;
const JIRA_WORK_TYPE_RE = /\{\{jira\.work_type\.([a-z_][a-z0-9_]*)\}\}/g;
const JIRA_STATUS_RE = /\{\{jira\.status\.([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?\}\}/g;
const JIRA_TRANSITION_RE = /\{\{jira\.transition\.([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?\}\}/g;
// `{{jira.link_types.<slug>}}` (bare) OR `{{jira.link_types.<slug>.<sub>}}`
// (sub-field lookup). Anchored on the literal `link_types.` so JIRA_RE never
// mis-counts it as a custom-field reference (see JIRA_RESERVED_SLUGS).
const JIRA_LINK_TYPE_RE = /\{\{jira\.link_types\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?\}\}/g;
const SESSION_RE = /<<([A-Z_][A-Z0-9_]*)>>/g;

// Valid sub-fields when a {{jira.link_types.<slug>.<sub>}} reference is used.
// `name` is the workspace label resolved against `.agents/jira-link-types.json`;
// `outward`/`inward` are the directional phrasings; `fallback` is the slug to
// degrade to when the workspace lacks the link type. All four are declared per
// link-type entry in `.agents/jira-required.yaml`.
const LINK_TYPE_SUBFIELDS = new Set(['name', 'outward', 'inward', 'fallback']);

/**
 * Reserved first-segment slugs that JIRA_RE must NOT count as custom-field
 * references. They belong to the dedicated regexes above.
 */
const JIRA_RESERVED_SLUGS = new Set(['work_type', 'status', 'transition', 'link_types']);

/**
 * Repo paths, always `/`-separated, whatever the platform.
 *
 * `walkMarkdown` builds paths with `join()`, which emits `\` on Windows — including
 * Windows-with-bash, where `process.platform` is still `win32` even though the shell
 * is not. Every pattern in this file is written with `/`, so an unnormalised compare
 * silently never matches there. Reported downstream (issue #26): the allowlist stopped
 * suppressing its entries and `vars:check` failed with 7 phantom UNDECLARED errors,
 * which blocks every commit through the pre-commit hook.
 */
function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function isAllowlisted(varName: string, filePath: string): boolean {
  const normalized = toPosix(filePath);
  return DOC_META_ALLOWLIST.some(
    ([allowedName, fileSub]) => allowedName === varName && normalized.includes(toPosix(fileSub)),
  );
}

function scanFiles(files: string[]): ScanResult {
  const projectVarHits: ProjectVarHit[] = [];
  const explicitEnvHits: ExplicitEnvHit[] = [];
  const sessionVarNames = new Set<string>();
  let sessionVarOccurrences = 0;
  const jiraSlugHits: JiraSlugHit[] = [];
  const workTypeHits: WorkTypeHit[] = [];
  const statusHits: StatusHit[] = [];
  const transitionHits: TransitionHit[] = [];
  const linkTypeHits: LinkTypeHit[] = [];
  let metaSkippedCount = 0;

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // --- explicit env refs first; remember their spans so PROJECT_RE skips them.
      // (PROJECT_RE matches UPPER_SNAKE only — explicit env refs are lowercase, so
      //  they cannot collide. Same for JIRA_RE. We still tracked spans defensively.)
      EXPLICIT_ENV_RE.lastIndex = 0;
      for (;;) {
        const m = EXPLICIT_ENV_RE.exec(line);
        if (m === null) { break; }
        explicitEnvHits.push({ env: m[1], varName: m[2], file, line: i + 1 });
      }

      // --- bare project vars {{UPPER}}
      PROJECT_RE.lastIndex = 0;
      for (;;) {
        const m = PROJECT_RE.exec(line);
        if (m === null) { break; }
        const name = m[1];
        if (isAllowlisted(name, file)) {
          metaSkippedCount++;
          continue;
        }
        projectVarHits.push({ name, file, line: i + 1 });
      }

      // --- jira work_type refs (most specific first, anchored on literal `work_type.`)
      JIRA_WORK_TYPE_RE.lastIndex = 0;
      for (;;) {
        const m = JIRA_WORK_TYPE_RE.exec(line);
        if (m === null) { break; }
        workTypeHits.push({
          slug: m[1],
          raw: `jira.work_type.${m[1]}`,
          file,
          line: i + 1,
        });
      }

      // --- jira status refs (anchored on literal `status.`)
      JIRA_STATUS_RE.lastIndex = 0;
      for (;;) {
        const m = JIRA_STATUS_RE.exec(line);
        if (m === null) { break; }
        const segments = ['jira', 'status', m[1], m[2]];
        if (m[3]) { segments.push(m[3]); }
        statusHits.push({
          workType: m[1],
          statusSlug: m[2],
          subKey: m[3],
          raw: segments.join('.'),
          file,
          line: i + 1,
        });
      }

      // --- jira transition refs (anchored on literal `transition.`)
      JIRA_TRANSITION_RE.lastIndex = 0;
      for (;;) {
        const m = JIRA_TRANSITION_RE.exec(line);
        if (m === null) { break; }
        const segments = ['jira', 'transition', m[1], m[2]];
        if (m[3]) { segments.push(m[3]); }
        transitionHits.push({
          workType: m[1],
          transitionSlug: m[2],
          subKey: m[3],
          raw: segments.join('.'),
          file,
          line: i + 1,
        });
      }

      // --- jira link-type refs (anchored on literal `link_types.`)
      JIRA_LINK_TYPE_RE.lastIndex = 0;
      for (;;) {
        const m = JIRA_LINK_TYPE_RE.exec(line);
        if (m === null) { break; }
        const segments = ['jira', 'link_types', m[1]];
        if (m[2]) { segments.push(m[2]); }
        linkTypeHits.push({
          slug: m[1],
          sub: m[2],
          raw: segments.join('.'),
          file,
          line: i + 1,
        });
      }

      // --- jira refs (custom-field option-value lookup); skip reserved-slug
      // matches because JIRA_*_RE already counted those above.
      JIRA_RE.lastIndex = 0;
      for (;;) {
        const m = JIRA_RE.exec(line);
        if (m === null) { break; }
        if (JIRA_RESERVED_SLUGS.has(m[1])) { continue; }
        const segments = [m[1], m[2], m[3]].filter((s): s is string => Boolean(s));
        jiraSlugHits.push({
          slug: m[1],
          option: m[2],
          child: m[3],
          raw: `jira.${segments.join('.')}`,
          file,
          line: i + 1,
        });
      }

      // --- session vars
      SESSION_RE.lastIndex = 0;
      for (;;) {
        const m = SESSION_RE.exec(line);
        if (m === null) { break; }
        sessionVarNames.add(m[1]);
        sessionVarOccurrences++;
      }
    }
  }

  return {
    projectVarHits,
    explicitEnvHits,
    sessionVarNames,
    sessionVarOccurrences,
    jiraSlugHits,
    workTypeHits,
    statusHits,
    transitionHits,
    linkTypeHits,
    metaSkippedCount,
  };
}

// -----------------------------------------------------------------------------
// Step 4 — produce report
// -----------------------------------------------------------------------------

/**
 * A catalog that is the empty `{}` placeholder the installer writes before any
 * sync reads as ABSENT (`null`): nothing has been synced yet, so an option or a
 * work type it lacks says nothing about the reference. Checked against it as a
 * real catalog, every `{{jira.<field>.<option>}}` in a shipped skill became an
 * UNKNOWN option ERROR, and a fresh project's first commit was refused by its
 * own pre-commit hook. A populated catalog is returned unchanged.
 */
export function asSyncedCatalog<T extends object>(catalog: T | null): T | null {
  return catalog !== null && Object.keys(catalog).length === 0 ? null : catalog;
}

function main(): void {
  const declared = loadDeclaredVariables(PROJECT_YAML);
  const manifest = loadManifestSlugs(JIRA_REQUIRED_YAML);
  const rawCatalog = loadCatalog(JIRA_CATALOG_JSON);
  const rawWorkflows = loadWorkflowsCatalog(JIRA_WORKFLOWS_JSON);
  const catalog = asSyncedCatalog(rawCatalog);
  const workflows = asSyncedCatalog(rawWorkflows);
  // The placeholders that were read as absent: one warning each, never an error.
  const unsyncedCatalogs = [
    ...(rawCatalog !== null && catalog === null ? [{ file: '.agents/jira-fields.json', fix: 'bun run jira:sync-fields' }] : []),
    ...(rawWorkflows !== null && workflows === null ? [{ file: '.agents/jira-workflows.json', fix: 'bun run jira:sync-workflows' }] : []),
  ];
  const files = collectFiles();
  const result = scanFiles(files);
  const checks = readChecks(REPO_ROOT);
  const skipPaths = checks.config.varsSkipPaths;
  const relFiles = files.map(file => relative(REPO_ROOT, file));
  const checksErrors = [
    ...checks.errors.varsCheck,
    ...refusedSkipPaths(skipPaths).map(glob => `checks.vars_check.skip_paths: ${glob} covers the framework surface (AGENTS.md, .agents/instructions/, REGISTRY.md or every skill); name one skill folder, e.g. .agents/skills/<slug>/**`),
    ...unmatchedGlobs(skipPaths, relFiles).map(glob => `checks.vars_check.skip_paths: ${glob} matches no scanned file (a folder needs /**)`),
  ];

  // Bare {{VAR}} validation: must be declared either as flat or env-scoped.
  const undeclared: ProjectVarHit[] = [];
  const skippedUndeclared: ProjectVarHit[] = [];
  const usedNames = new Set<string>();
  for (const hit of result.projectVarHits) {
    usedNames.add(hit.name);
    if (declared.flat.has(hit.name)) { continue; }
    if (declared.envScoped.has(hit.name)) { continue; }
    if (skipPaths.length > 0 && matchesAny(skipPaths, relative(REPO_ROOT, hit.file))) {
      skippedUndeclared.push(hit);
      continue;
    }
    undeclared.push(hit);
  }

  // Explicit env reference validation: env must exist; var must exist under it.
  const invalidExplicitEnv: ExplicitEnvHit[] = [];
  for (const hit of result.explicitEnvHits) {
    if (!declared.envNames.has(hit.env)) {
      invalidExplicitEnv.push(hit);
      continue;
    }
    const perEnv = declared.envCatalog.get(hit.env);
    if (!perEnv || !perEnv.has(hit.varName)) {
      invalidExplicitEnv.push(hit);
    }
  }

  // Declared-but-unused: a flat or env-scoped name that no skill references.
  // Note: explicit env refs (e.g. {{environments.local.web_url}}) DO count as
  //       a use of the env-scoped key (web_url -> WEB_URL).
  const explicitlyUsedEnvScoped = new Set<string>(
    result.explicitEnvHits.map(h => h.varName.toUpperCase()),
  );
  const allDeclared = new Set<string>([...declared.flat, ...declared.envScoped]);
  const declaredButUnused = [...allDeclared]
    .filter(d => !usedNames.has(d) && !explicitlyUsedEnvScoped.has(d) && !readByCode(d))
    .sort();

  // --- REVERSE DIRECTION for Jira slugs -------------------------------------
  //
  // The forward check below fails when a skill references a slug the manifest
  // does not declare. Nothing checked the other way, and the other way is what
  // rots: a slug stays in `required:` long after the skill that needed it was
  // rewritten, and `bun run jira:check` keeps demanding that every consumer
  // project provision a custom field nobody reads. Measured on this repo when
  // the check was written: 8 of 24 `required:` slugs.
  //
  // TWO reference sources, because SCAN_ROOTS does not cover code. Skills
  // reference a slug as `{{jira.<slug>}}`; a script or a fixture reaches the
  // same field through `jira-fields.json` with the slug as a plain string. A
  // reverse check blind to the second would report a field the test runtime
  // depends on. The code scan is a deliberately loose substring match: it can
  // only SUPPRESS a warning, never raise one, so a false negative costs one
  // missed orphan while a false positive costs the feature's credibility.
  //
  // WARN, never fail. An unused declaration is debt, not breakage, and the
  // call on each one is a human's: some are waiting for a skill that is being
  // written, and `vars:check` runs in `repo:check` and pre-commit.
  const codeReferencedSlugs = findSlugsReferencedInCode(manifest);
  const jiraSlugsUsed = new Set(result.jiraSlugHits.map(h => h.slug));
  const jiraDeclaredButUnused = [...manifest.requiredSlugs, ...manifest.optionalSlugs]
    .filter(slug => !jiraSlugsUsed.has(slug) && !codeReferencedSlugs.has(slug))
    .sort();

  // Jira reference validation. Three failure modes:
  //   1. slug not declared in jira-required.yaml          → UNDECLARED slug
  //   2. {{jira.<slug>.<option>}}: option missing from
  //      jira-fields.json[<slug>].options                        → UNKNOWN option value
  //   3. {{jira.<slug>.<parent>.<child>}}: parent or child
  //      missing from jira-fields.json[<slug>].options[parent].children → UNKNOWN cascading value
  // If `.agents/jira-fields.json` is absent we only enforce (1) — option-value
  // checks are skipped with an INFO line so the lint still passes pre-sync.
  interface JiraIssue { kind: 'undeclared' | 'unknown-option' | 'unknown-cascading-parent' | 'unknown-cascading-child', hit: JiraSlugHit, detail?: string }
  const jiraIssues: JiraIssue[] = [];
  for (const hit of result.jiraSlugHits) {
    if (!manifest.all.has(hit.slug)) {
      jiraIssues.push({ kind: 'undeclared', hit });
      continue;
    }
    if (!hit.option) { continue; }
    if (catalog === null) { continue; }
    const entry = catalog[hit.slug];
    const opts = (entry?.options ?? {}) as Record<string, unknown>;
    if (!hit.child) {
      // Plain option lookup. Accept if the slug exists in opts (works for
      // both flat `Record<string, string>` and nested cascading shapes —
      // the parent slug is exactly what the user references).
      if (!(hit.option in opts)) {
        jiraIssues.push({
          kind: 'unknown-option',
          hit,
          detail: `option '${hit.option}' not present in jira-fields.json[${hit.slug}].options`,
        });
      }
      continue;
    }
    // Cascading child lookup.
    const parentEntry = opts[hit.option];
    if (parentEntry === undefined) {
      jiraIssues.push({
        kind: 'unknown-cascading-parent',
        hit,
        detail: `parent '${hit.option}' not present in jira-fields.json[${hit.slug}].options`,
      });
      continue;
    }
    if (
      parentEntry === null
      || typeof parentEntry !== 'object'
      || Array.isArray(parentEntry)
      || !('children' in parentEntry)
    ) {
      jiraIssues.push({
        kind: 'unknown-cascading-child',
        hit,
        detail: `jira-fields.json[${hit.slug}].options[${hit.option}] is not a cascading entry (no children map)`,
      });
      continue;
    }
    const children = (parentEntry as { children?: Record<string, unknown> }).children ?? {};
    if (!(hit.child in children)) {
      jiraIssues.push({
        kind: 'unknown-cascading-child',
        hit,
        detail: `child '${hit.child}' not present in jira-fields.json[${hit.slug}].options[${hit.option}].children`,
      });
    }
  }
  const invalidJiraHits = jiraIssues;
  const validJiraCount = result.jiraSlugHits.length - invalidJiraHits.length;

  // Link-type reference validation. Two failure modes:
  //   1. slug not declared under link_types.required: / link_types.optional:
  //                                                       → UNDECLARED link-type slug
  //   2. {{jira.link_types.<slug>.<sub>}}: sub not in the allowed set
  //      (name / outward / inward / fallback)             → UNKNOWN sub-field
  // Resolving declared slugs against the workspace catalog
  // (`.agents/jira-link-types.json`) is owned by `bun run jira:check`.
  interface LinkTypeIssue {
    kind: 'undeclared-link-type' | 'unknown-link-type-sub'
    hit: LinkTypeHit
    detail: string
  }
  const linkTypeIssues: LinkTypeIssue[] = [];
  for (const hit of result.linkTypeHits) {
    if (!manifest.linkTypes.has(hit.slug)) {
      linkTypeIssues.push({
        kind: 'undeclared-link-type',
        hit,
        detail: 'not declared under link_types.required: / link_types.optional:',
      });
      continue;
    }
    if (hit.sub !== undefined && !LINK_TYPE_SUBFIELDS.has(hit.sub)) {
      linkTypeIssues.push({
        kind: 'unknown-link-type-sub',
        hit,
        detail: `unknown link-type sub-field '${hit.sub}' (allowed: ${[...LINK_TYPE_SUBFIELDS].join(', ')})`,
      });
    }
  }
  const validLinkTypeCount = result.linkTypeHits.length - linkTypeIssues.length;

  // ---------------------------------------------------------------------------
  // Work-type / status / transition validation (PR-B substrate).
  //
  // Errors:
  //   - UNDECLARED work_type     — slug not in manifest.workTypes
  //   - UNKNOWN status           — undeclared in manifest AND absent from catalog
  //   - UNKNOWN transition       — same, for transitions
  //   - UNKNOWN sub-key          — sub-key on status (not id|category) or
  //                                 transition (not name)
  //
  // Warnings:
  //   - WORK_TYPE_NOT_SYNCED     — declared but catalog has placeholder null
  //   - OPTIONAL status referenced — slug is in catalog but not required by manifest
  //   - OPTIONAL transition referenced — same, for transitions
  //
  // Pre-sync (catalog === null): every declared slug is accepted; the warnings
  // for "not in catalog → optional" and "not synced" cannot fire because we
  // cannot know what the catalog will contain. The lint stays passable.
  // ---------------------------------------------------------------------------

  type WorkTypeIssueKind
    = | 'undeclared-work-type'
      | 'undeclared-status'
      | 'undeclared-transition'
      | 'unknown-sub-key';

  interface WorkTypeIssue {
    kind: WorkTypeIssueKind
    raw: string
    file: string
    line: number
    detail: string
  }

  type WorkTypeWarningKind
    = | 'work-type-not-synced'
      | 'optional-status'
      | 'optional-transition';

  interface WorkTypeWarning {
    kind: WorkTypeWarningKind
    raw: string
    file: string
    line: number
    detail: string
  }

  const workTypeIssues: WorkTypeIssue[] = [];
  const workTypeWarnings: WorkTypeWarning[] = [];

  // Allowed sub-keys per substrate.
  const ALLOWED_STATUS_SUB_KEYS = new Set(['id', 'category']);
  const ALLOWED_TRANSITION_SUB_KEYS = new Set(['name']);

  // -- {{jira.work_type.<slug>}}
  for (const hit of result.workTypeHits) {
    const declaredEntry = manifest.workTypes.get(hit.slug);
    if (!declaredEntry) {
      workTypeIssues.push({
        kind: 'undeclared-work-type',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `work_type '${hit.slug}' not declared in jira-required.yaml \`work_types:\``,
      });
      continue;
    }
    if (workflows) {
      const cat = workflows[hit.slug];
      if (!cat || !cat.jira_issue_type || !cat.jira_issue_type.name) {
        workTypeWarnings.push({
          kind: 'work-type-not-synced',
          raw: hit.raw,
          file: hit.file,
          line: hit.line,
          detail: `work_type '${hit.slug}' declared but jira-workflows.json has no resolved jira_issue_type — run \`bun run jira:sync-workflows\``,
        });
      }
    }
  }

  // -- {{jira.status.<work_type>.<slug>[.id|.category]}}
  for (const hit of result.statusHits) {
    // Sub-key validation first — purely syntactic.
    if (hit.subKey && !ALLOWED_STATUS_SUB_KEYS.has(hit.subKey)) {
      workTypeIssues.push({
        kind: 'unknown-sub-key',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `unknown status sub-key '${hit.subKey}' (allowed: ${[...ALLOWED_STATUS_SUB_KEYS].join(', ')})`,
      });
      continue;
    }
    const declaredEntry = manifest.workTypes.get(hit.workType);
    if (!declaredEntry) {
      workTypeIssues.push({
        kind: 'undeclared-work-type',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `work_type '${hit.workType}' not declared in jira-required.yaml \`work_types:\``,
      });
      continue;
    }
    const inManifest = declaredEntry.requiredStatuses.has(hit.statusSlug);
    const inCatalog = !!workflows?.[hit.workType]?.statuses?.[hit.statusSlug];
    if (inManifest) {
      // Always accepted.
      continue;
    }
    if (inCatalog) {
      // Lenient: in catalog but not declared as required. Warn instead of error.
      workTypeWarnings.push({
        kind: 'optional-status',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `status '${hit.workType}.${hit.statusSlug}' present in jira-workflows.json but NOT declared as required in jira-required.yaml — declare it under work_types.${hit.workType}.required_statuses if skills depend on it`,
      });
      continue;
    }
    // Neither in manifest nor in catalog → hard error.
    workTypeIssues.push({
      kind: 'undeclared-status',
      raw: hit.raw,
      file: hit.file,
      line: hit.line,
      detail: `status '${hit.statusSlug}' not declared under work_types.${hit.workType}.required_statuses (and not present in jira-workflows.json)`,
    });
  }

  // -- {{jira.transition.<work_type>.<slug>[.name]}}
  for (const hit of result.transitionHits) {
    if (hit.subKey && !ALLOWED_TRANSITION_SUB_KEYS.has(hit.subKey)) {
      workTypeIssues.push({
        kind: 'unknown-sub-key',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `unknown transition sub-key '${hit.subKey}' (allowed: ${[...ALLOWED_TRANSITION_SUB_KEYS].join(', ')})`,
      });
      continue;
    }
    const declaredEntry = manifest.workTypes.get(hit.workType);
    if (!declaredEntry) {
      workTypeIssues.push({
        kind: 'undeclared-work-type',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `work_type '${hit.workType}' not declared in jira-required.yaml \`work_types:\``,
      });
      continue;
    }
    const inManifest = declaredEntry.requiredTransitions.has(hit.transitionSlug);
    const inCatalog = !!workflows?.[hit.workType]?.transitions?.[hit.transitionSlug];
    if (inManifest) { continue; }
    if (inCatalog) {
      workTypeWarnings.push({
        kind: 'optional-transition',
        raw: hit.raw,
        file: hit.file,
        line: hit.line,
        detail: `transition '${hit.workType}.${hit.transitionSlug}' present in jira-workflows.json but NOT declared as required in jira-required.yaml — declare it under work_types.${hit.workType}.required_transitions if skills depend on it`,
      });
      continue;
    }
    workTypeIssues.push({
      kind: 'undeclared-transition',
      raw: hit.raw,
      file: hit.file,
      line: hit.line,
      detail: `transition '${hit.transitionSlug}' not declared under work_types.${hit.workType}.required_transitions (and not present in jira-workflows.json)`,
    });
  }

  const filesWithProjectHits = new Set(result.projectVarHits.map(h => h.file)).size;

  const totalErrors = undeclared.length + invalidExplicitEnv.length + invalidJiraHits.length + workTypeIssues.length + linkTypeIssues.length + checksErrors.length;

  // ----- output -----
  const envList = [...declared.envNames].sort().join(', ') || '(none)';
  const declaredTotal = declared.flat.size + declared.envScoped.size;

  console.log('Agents Lint Report');
  console.log('==================');
  console.log(`Scanned: ${files.length} files`);
  console.log(
    `Declared in project.yaml:        ${declared.flat.size} flat + ${declared.envScoped.size} env-scoped `
    + `(across ${declared.envNames.size} envs: ${envList}) = ${declaredTotal} variables`,
  );
  console.log(`Declared in jira-required.yaml:  ${manifest.all.size} slugs (${manifest.required} required + ${manifest.optional} optional + ${manifest.unmapped} unmapped) + ${manifest.workTypes.size} work_type(s) + ${manifest.linkTypes.size} link_type(s)`);
  const absence = (raw: object | null): string => raw === null ? 'absent' : 'empty placeholder, not synced yet';
  console.log(`Catalog jira-fields.json:               ${catalog === null ? `${absence(rawCatalog)} (option-value checks skipped — run \`bun run jira:sync-fields\`)` : `${Object.keys(catalog).length} fields available for option-value lookup`}`);
  console.log(`Catalog jira-workflows.json:     ${workflows === null ? `${absence(rawWorkflows)} (workflow checks skipped — run \`bun run jira:sync-workflows\`)` : `${Object.keys(workflows).length} work_type(s) available for status/transition lookup`}`);
  console.log('');

  console.log(`ERRORS (${totalErrors}):`);
  if (totalErrors === 0) {
    console.log('  <none>');
  }
  else {
    for (const hit of undeclared) {
      const rel = relative(REPO_ROOT, hit.file);
      console.log(`  - UNDECLARED: {{${hit.name}}} at ${rel}:${hit.line}`);
    }
    for (const message of checksErrors) {
      console.log(`  - CHECKS_CONFIG: ${message}`);
    }
    for (const hit of invalidExplicitEnv) {
      const rel = relative(REPO_ROOT, hit.file);
      const reason = !declared.envNames.has(hit.env)
        ? `unknown env '${hit.env}' (known: ${envList})`
        : `var '${hit.varName}' not present under environments.${hit.env}`;
      console.log(`  - UNDECLARED env reference: {{environments.${hit.env}.${hit.varName}}} at ${rel}:${hit.line}  (${reason})`);
    }
    for (const issue of invalidJiraHits) {
      const rel = relative(REPO_ROOT, issue.hit.file);
      const ref = `{{${issue.hit.raw}}}`;
      if (issue.kind === 'undeclared') {
        console.log(`  - UNDECLARED: ${ref} at ${rel}:${issue.hit.line}`);
      }
      else {
        console.log(`  - UNKNOWN ${issue.kind === 'unknown-option' ? 'option' : 'cascading value'}: ${ref} at ${rel}:${issue.hit.line}  (${issue.detail ?? 'unknown reason'})`);
      }
    }
    for (const issue of workTypeIssues) {
      const rel = relative(REPO_ROOT, issue.file);
      const ref = `{{${issue.raw}}}`;
      let label: string;
      switch (issue.kind) {
        case 'undeclared-work-type':
          label = 'UNDECLARED work_type';
          break;
        case 'undeclared-status':
          label = 'UNKNOWN status';
          break;
        case 'undeclared-transition':
          label = 'UNKNOWN transition';
          break;
        case 'unknown-sub-key':
          label = 'UNKNOWN sub-key';
          break;
      }
      console.log(`  - ${label}: ${ref} at ${rel}:${issue.line}  (${issue.detail})`);
    }
    for (const issue of linkTypeIssues) {
      const rel = relative(REPO_ROOT, issue.hit.file);
      const ref = `{{${issue.hit.raw}}}`;
      if (issue.kind === 'undeclared-link-type') {
        console.log(`  - UNDECLARED: ${ref} at ${rel}:${issue.hit.line}  (${issue.detail})`);
      }
      else {
        console.log(`  - UNKNOWN sub-field: ${ref} at ${rel}:${issue.hit.line}  (${issue.detail})`);
      }
    }
  }
  console.log('');

  // Work types declared in the manifest that the workflow catalog does not carry.
  // Distinct from the per-reference warnings above: those need something to WRITE
  // {{jira.work_type.X}} somewhere, and a freshly declared type usually has no
  // reference yet. That is the exact shape this missed — `subtask` was added to
  // the manifest for /shift-left-testing, the catalog stayed at 13 types, and the
  // two counts printed on adjacent lines above with nothing flagging the gap.
  // Downstream that surfaces as `bun run jira:sync-workflows` demanding an
  // ADMINISTER permission most users do not have, and the `--upex` fallback
  // serving the same stale catalog.
  //
  // WARNING, never an error: a project that has not synced its catalogs yet is a
  // legitimate state, and this file must not block its first commit.
  const unsyncedWorkTypes = workflows === null
    ? []
    : [...manifest.workTypes.keys()].filter(wt => !(wt in workflows)).sort();

  const totalWarnings = declaredButUnused.length + jiraDeclaredButUnused.length + workTypeWarnings.length + unsyncedWorkTypes.length + unsyncedCatalogs.length;
  console.log(`WARNINGS (${totalWarnings}):`);
  if (totalWarnings === 0) {
    console.log('  <none>');
  }
  else {
    for (const name of declaredButUnused) {
      console.log(`  - DECLARED_BUT_UNUSED: ${name}  (no occurrences in scanned files)`);
    }
    for (const slug of jiraDeclaredButUnused) {
      const section = manifest.requiredSlugs.has(slug) ? 'required' : 'optional';
      console.log(`  - JIRA_SLUG_DECLARED_BUT_UNUSED: '${slug}' is declared under \`${section}:\` in jira-required.yaml, and no skill references {{jira.${slug}}} nor does any file under ${CODE_SCAN_ROOTS.join('/, ')}/ name it.`);
      if (section === 'required') {
        console.log('      `bun run jira:check` makes every consumer project provision this field. If nothing reads it, move it to `optional:` or drop it.');
      }
    }
    for (const c of unsyncedCatalogs) {
      console.log(`  - CATALOG_NOT_SYNCED: ${c.file} is the empty \`{}\` placeholder, so its checks were skipped. Fill it with \`${c.fix}\`.`);
    }
    for (const wt of unsyncedWorkTypes) {
      console.log(`  - WORK_TYPE_NOT_IN_CATALOG: '${wt}' is declared in jira-required.yaml but absent from jira-workflows.json`);
      console.log('      Regenerate with `bun run jira:sync-workflows` (needs ADMINISTER), then commit the catalog.');
      console.log('      Until then `--upex` serves the same stale copy, so it is not a workaround for this one.');
    }
    for (const w of workTypeWarnings) {
      const rel = relative(REPO_ROOT, w.file);
      const ref = `{{${w.raw}}}`;
      let label: string;
      switch (w.kind) {
        case 'work-type-not-synced':
          label = 'WORK_TYPE_NOT_SYNCED';
          break;
        case 'optional-status':
          label = 'OPTIONAL status referenced';
          break;
        case 'optional-transition':
          label = 'OPTIONAL transition referenced';
          break;
      }
      console.log(`  - ${label}: ${ref} at ${rel}:${w.line}  (${w.detail})`);
    }
  }
  console.log('');

  console.log('INFO:');
  console.log(`  - ${result.projectVarHits.length} bare {{VAR}} occurrences across ${filesWithProjectHits} files`);
  console.log(`  - ${result.explicitEnvHits.length} explicit {{environments.<env>.<var>}} occurrences (${invalidExplicitEnv.length} invalid)`);
  console.log(`  - ${result.sessionVarNames.size} distinct <<VAR>> session variables (${result.sessionVarOccurrences} occurrences)`);
  const optionRefCount = result.jiraSlugHits.filter(h => Boolean(h.option)).length;
  const cascadingRefCount = result.jiraSlugHits.filter(h => Boolean(h.child)).length;
  // A hit's `raw` always carries the full `jira.<kind>.…` prefix, so we can
  // partition workTypeIssues by prefix to compute per-substrate invalid counts.
  const invalidWorkTypeRefs = workTypeIssues.filter(i => i.raw.startsWith('jira.work_type.')).length;
  const invalidStatusRefs = workTypeIssues.filter(i => i.raw.startsWith('jira.status.')).length;
  const invalidTransitionRefs = workTypeIssues.filter(i => i.raw.startsWith('jira.transition.')).length;
  const validWorkTypeCount = result.workTypeHits.length - invalidWorkTypeRefs;
  const validStatusCount = result.statusHits.length - invalidStatusRefs;
  const validTransitionCount = result.transitionHits.length - invalidTransitionRefs;
  const totalValidJira = validJiraCount + validWorkTypeCount + validStatusCount + validTransitionCount + validLinkTypeCount;
  const totalInvalidJira = invalidJiraHits.length + workTypeIssues.length + linkTypeIssues.length;
  console.log(`  - ${totalValidJira} valid {{jira.*}} references (${optionRefCount} option-value refs, ${cascadingRefCount} cascading, ${validWorkTypeCount} work_type refs, ${validStatusCount} status refs, ${validTransitionCount} transition refs, ${validLinkTypeCount} link_type refs); ${totalInvalidJira} invalid (errors above)`);
  console.log(`  - ${result.metaSkippedCount} documentation meta-references skipped (allowlisted)`);
  if (skipPaths.length > 0) {
    console.log(`  - ${skippedUndeclared.length} undeclared bare {{VAR}} ignored in ${new Set(skippedUndeclared.map(h => h.file)).size} files (checks.vars_check.skip_paths)`);
  }

  process.exit(totalErrors > 0 ? 1 : 0);
}

// Guarded so a test can import the pure helpers without running the linter and
// calling process.exit. Same reason as scripts/git-policy.ts.
if (import.meta.main) { main(); }
