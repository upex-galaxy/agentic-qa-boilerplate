/**
 * @fileoverview Shared type contracts for the boilerplate updater (Phase A).
 *
 * Holds:
 *  - Legacy schema interfaces (`SyncStateV5`, `SyncStateV6`) kept for migration / detection.
 *  - Target v7 schema (`SyncStateV7`) — not yet consumed in Phase A wrapper; Phase B+ wires it.
 *  - Generic delta + apply contracts (`Component`, `DeltaEntry`, `Resolution`, `RunSummary`, ...).
 *  - Forward-declared `IgnoreFileSpec` / `IgnoreDelta` (consumed by `updater-ignore.ts`).
 *  - Forward-declared `ReportSink` + `UpdaterConfig` skeletons (Phase B will populate the
 *    full TUI binding; in Phase A they only exist as types so call-sites compile).
 *
 * No runtime logic lives here.
 */

// ============================================================================
// SCHEMA — sync state (`.template/boilerplate.lock.json`)
// ============================================================================

/**
 * v5 — legacy schema, detection only. Field `variableSystemVersion` was a boolean.
 * No `schemaVersion`, no `perComponentCommit`.
 */
export interface SyncStateV5 {
  lastSync: string
  templateCommit: string
  cliVersion: string
  syncedComponents: string[]
  variableSystemVersion: boolean
}

/**
 * v6 — current production schema.
 * `perComponentCommit` is the per-component SHA cursor; `variableSystemVersion` is a number.
 */
export interface SyncStateV6 {
  schemaVersion: 6
  lastSync: string // ISO-8601 UTC
  templateCommit: string // last successfully synced HEAD SHA
  cliVersion: string // CLI_VERSION at sync time (e.g. '6.0')
  syncedComponents: string[]
  variableSystemVersion: number
  perComponentCommit: Record<string, string>
}

/**
 * v7 — target schema (master plan §3.4). Not yet read or written by Phase A code;
 * defined here so Phase B/C can flip over without re-touching types.
 *
 * Differences vs v6:
 *  - adds `templateRepo` (explicit per-repo so the same updater-core can drive both DEV + QA)
 *  - renames `lastSync` → `lastSyncedAt` (matches QA's v6 nomenclature)
 *  - adds `ignoreFileSync` for `.gitignore` / `.prettierignore` append-only tracking
 */
export interface IgnoreFileSyncState {
  lastSyncedSha: string // blob SHA of the upstream ignore file when last compared
  appendedLines: string[] // lines previously appended via applyIgnoreAppend (de-dup source)
}

export interface PackageJsonSectionSyncState {
  lastSyncedSha: string // blob SHA of the upstream package.json when last compared
  appliedKeys: string[] // keys previously appended via applyPackageJsonAppend (de-dup source)
  // Keys the user explicitly chose to keep-local ('mine') against a specific
  // upstream value. Keyed by key name → the upstream value at decision time.
  // detectPackageJsonDelta skips surfacing a diverged key while its recorded
  // upstream value is unchanged, so "Mantener la mía" stops re-prompting until
  // the upstream value itself changes again. 'skip' is NOT recorded here (it
  // re-prompts on the next run by design).
  keptKeys?: Record<string, string>
}

export interface PackageJsonSyncState {
  // keyed by section name (e.g. 'scripts', 'devDependencies')
  [section: string]: PackageJsonSectionSyncState
}

export interface SyncStateV7 {
  schemaVersion: 7
  templateRepo: string
  templateCommit: string
  perComponentCommit: Record<string, string>
  syncedComponents: string[]
  ignoreFileSync: Record<string, IgnoreFileSyncState>
  // Optional — added in-place (no schema bump) following the same pattern as
  // ignoreFileSync. Older v7 lockfiles without this field are migrated lazily
  // via a defensive init in runUpdate (mirror of ignoreFileSync init).
  packageJsonSync?: Record<string, PackageJsonSyncState>
  cliVersion: string
  lastSyncedAt: string // ISO-8601 UTC
  variableSystemVersion: number
}

export type SyncState = SyncStateV5 | SyncStateV6 | SyncStateV7;

// Legacy SyncVersion (pre-v5 in this codebase) — still emitted by `recordSyncVersion()`.
export interface SyncVersion {
  lastSync: string
  templateCommit: string
  cliVersion: string
  syncedComponents: string[]
  variableSystemVersion: boolean
}

/**
 * Thrown by `readSyncState` when the lock file is unparseable / unrecognised.
 * Wrapper catches this to print a friendly error before exiting.
 */
export class CorruptStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CorruptStateError';
  }
}

/**
 * Thrown by `validateComponentRegistry` when two components claim ownership
 * over the same path or file. Wrapper catches this to print a friendly error
 * before exiting (misconfigured registry — maintainer must split paths).
 */
export class ComponentOverlapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ComponentOverlapError';
  }
}

// ============================================================================
// COMPONENTS / DELTA
// ============================================================================

export type ComponentKind = 'directory' | 'file-list' | 'mixed';

export interface Component {
  name: string
  type: ComponentKind
  paths: string[]
  files?: string[]
  /**
   * When true, the component's files are bootstrap-only:
   *   - if local file EXISTS → classifier forces `unchanged` (never offered as diverged)
   *   - if local file MISSING → classifier forces `new-upstream` (bootstrap copy)
   */
  bootstrapOnly?: boolean
  /**
   * Basename allowlist that EXEMPTS files from the component-level `bootstrapOnly`
   * behavior. Files whose basename appears here are treated as framework templates
   * (normal sync semantics) even when `bootstrapOnly: true` on the component.
   *
   * Use case: `.context/` is bootstrap-only at the component level (data files like
   * `master-implementation-plan.md` / `business-*.md` are project-generated and must
   * never be overwritten), but README scaffolding files (`README.md` under each
   * sub-directory) ARE framework templates that should keep flowing to targets.
   *
   * Matching is on `path.basename(entry.path)` — no path globs.
   * Ignored when `bootstrapOnly` is false/undefined.
   */
  frameworkFiles?: string[]
  /**
   * Repo-relative path allowlist that RE-EXEMPTS files back to bootstrap-only
   * (project-owned) behavior even though their basename matches `frameworkFiles`.
   *
   * Use case: the `README.md` under each `.context` sub-directory is framework
   * scaffolding and flows through (`frameworkFiles: ['README.md']`), but
   * `.context/ADR/README.md` carries a
   * project-maintained ADR index table — it is hybrid (framework guidance +
   * project state). Listing it here keeps it from being overwritten on update,
   * since the basename-only `frameworkFiles` rule is too coarse to tell the two
   * apart. Without this, an update silently clobbers the project's ADR index.
   *
   * Matching is on the full repo-relative path (e.g. `.context/ADR/README.md`),
   * not the basename. Ignored when `bootstrapOnly` is false/undefined.
   */
  frameworkFilesExcept?: string[]
}

export type ChangeStatus = 'M' | 'A' | 'D';

export type FileClass
  = 'clean-fastforward'
    | 'locally-diverged'
    | 'new-upstream'
    | 'deleted-upstream'
    | 'binary-skip'
    | 'unchanged';

export interface DeltaEntry {
  component: string
  path: string
  status: ChangeStatus
  fromSha: string
  toSha: string
  added: number
  removed: number
  isBinary: boolean
  templateOldSha: string | null
  templateNewSha: string | null
  classification: FileClass
}

export type Resolution = 'theirs' | 'mine' | 'skip' | 'delete' | 'keep';

export interface AppliedFile {
  entry: DeltaEntry
  resolution: Resolution
}

export interface FailedFile {
  entry: DeltaEntry
  reason: string
}

/** A synced file the project had edited (3-way: local differed from the upstream copy at the lock cursor) that this run overwrote. */
export interface LocalEditOverwritten {
  path: string
  component: string
}

/**
 * A file upstream deleted that the project keeps: the person answered "keep",
 * or (`--auto`) the local copy matches no upstream release of the path, so it
 * is the project's own content. Either way the deletion is settled: the
 * component advances and later syncs no longer offer it.
 */
export interface KeptDeletion {
  path: string
  component: string
  reason: 'answered' | 'edited'
}

/** A `package.json` key kept at the project's value although upstream differs (Phase 4.5b, `skip` or `mine`). */
export interface PackageJsonKeptKey {
  file: string
  section: string
  key: string
  localValue: string
  upstreamValue: string
  resolution: 'skip' | 'mine'
}

/** A boilerplate-only path the cleanup kept: the project edited its copy, protects it, or upstream's copy could not be read. */
export interface BoilerplateCopyKept {
  path: string
  reason: 'edited' | 'protected' | 'unverified' | 'imported'
  /** For `imported`: the kept file whose import holds this one. */
  by?: string
}

export interface RunSummary {
  applied: AppliedFile[]
  skipped: DeltaEntry[]
  failed: FailedFile[]
  newHeadSha: string
  componentsAdvanced: string[]
  componentsHeldBack: string[]
  /** Upstream deletions settled by keeping the file (see `KeptDeletion`). */
  keptDeletions?: KeptDeletion[]
  /**
   * True when a preflight refusal ended the run before any sync (dirty tree,
   * corrupt lock, clone failure, a declined migration or self-update). The
   * wrapper must not report success on it. A run that found nothing to sync
   * is NOT aborted.
   */
  aborted?: boolean
  /** Absolute path of this run's pre-write backup directory (`.backups/update-<ts>/`), when one was created. */
  backupDir?: string | null
  /** Files overwritten this run whose local copy carried a project edit; each has a copy under `backupDir`. */
  localEditsOverwritten?: LocalEditOverwritten[]
  /** `package.json` keys kept at the project's value this run (upstream differs). */
  packageJsonKept?: PackageJsonKeptKey[]
  /** `package.json` keys appended this run (planned, on a dry-run), with their upstream value. */
  packageJsonAppended?: { file: string, section: string, key: string, value: string }[]
  /** Test siblings of protected files the run did not deliver or overwrite. */
  testSiblingsHeldBack?: { path: string, protectedPath: string }[]
  /** Upstream's unedited copies of boilerplate-only files this run removed (`cleanupBoilerplateCopies`). */
  boilerplateCopiesRemoved?: string[]
  /** Boilerplate-only paths the project holds that the cleanup kept, with why. */
  boilerplateCopiesKept?: BoilerplateCopyKept[]
  /** Where the removed copies were saved (`.backups/update-<ts>/`), when any were removed. */
  boilerplateCleanupBackup?: string | null
  /** Protected updater files a parent older than this updater overwrote, and what the re-exec child did about them (`repairParentOverwrites`). */
  selfUpdateRepair?: { restored: string[], unloadable: string[], backupDir: string | null }
  /** The self-update was undone and the run aborted: the new updater does not load (`selfUpdateImportError`), with the protected files it kept. */
  selfUpdateBlocked?: { protectedPaths: string[], error: string }
  /** Paths recorded in `.template/last-apply.json`: the updater's own uncommitted output, exempt from the next dirty-tree guard. */
  lastApplyPaths?: number
  /** Set by the wrapper's parity hook when it saved the prompt file (`UpdaterConfig.promptFile`). */
  promptSaved?: boolean
}

export interface MergeResult {
  success: number
  errors: number
}

/**
 * One deprecated upstream file that should be removed during sync (DEV-only currently).
 */
export interface DeprecatedFile {
  path: string
  component: string
  reason: string
  deprecatedSince: string
  /** Copy the file to the run's `.backups/` directory before removing it: set when a project may have edited it. */
  backup?: boolean
}

export interface GitVersion {
  major: number
  minor: number
  patch: number
  raw: string
}

// ============================================================================
// LOGGER — minimal interface used by core building blocks to preserve
// runtime stdout parity without dragging picocolors / inquirer into core.
//
// The wrapper supplies a real logger (mapped to the existing `log*` helpers).
// In tests / non-wrapper consumers, pass the `silentLogger` from `updater-core`.
// ============================================================================

export interface CoreLogger {
  info: (msg: string) => void
  success: (msg: string) => void
  warning: (msg: string) => void
  error: (msg: string) => void
  step: (msg: string) => void
  merge: (msg: string) => void
}

// ============================================================================
// IGNORE-FILE handler contracts (Phase A — defined for `updater-ignore.ts`)
// ============================================================================

export interface IgnoreFileSpec {
  /** Repo-relative file path, e.g. '.gitignore' */
  path: string
  /** Comment marker for the synced block, e.g. '# ===== Synced from boilerplate' */
  sentinel: string
}

export interface IgnoreDelta {
  file: string
  /** Lines present in upstream not in local — candidate appends (default checked in TUI). */
  upstreamOnlyLines: string[]
  /** FYI only — local-only lines that exist nowhere upstream. NEVER removed. */
  localOnlyLines: string[]
  /** Lines previously appended via this handler (from state.ignoreFileSync[file].appendedLines). */
  alreadySynced: string[]
}

// ============================================================================
// PACKAGE.JSON handler contracts (consumed by `updater-package.ts`)
// ============================================================================

/**
 * Sections of package.json that the append-only sync supports.
 * Limited to fields where additive merging is safe and well-defined.
 *
 * `dependencies` was previously excluded for blast radius. It is included now
 * because the sync is append-only (upstream-only keys are added, divergent
 * keys are reported FYI and never overwritten), so the real radius is "a
 * package you may not use appears in your manifest" — whereas the cost of
 * excluding it is that the `cli` component, which is synced wholesale and
 * imports several packages declared only here, ships code without the package
 * and leaves `bun sync` crashing on import in every downstream repo.
 *
 * `lint-staged` is included for the same reason: `.husky/pre-commit` is synced
 * and shells out to `bunx lint-staged`, whose config lives in package.json and
 * otherwise never travels with the hook that depends on it.
 */
export type PackageJsonSection = 'scripts' | 'devDependencies' | 'dependencies' | 'lint-staged';

export interface PackageJsonSpec {
  /** Repo-relative file path, e.g. 'package.json' */
  path: string
  /** Sections to sync within the file. Top-level keys outside this list stay byte-identical. */
  sections: PackageJsonSection[]
}

export interface PackageJsonKeyDrift {
  localValue: string
  upstreamValue: string
  /** Upstream's value at the last sync (the lock's `lastSyncedSha`), when the clone holds it. */
  cursorValue?: string
}

export interface PackageJsonSectionDelta {
  /** Keys present upstream but absent locally — SAFE APPEND candidates. */
  upstreamOnlyKeys: Record<string, string>
  /** Keys present in both but with different values — FYI only, NEVER overwritten. */
  localOverrideKeys: Record<string, PackageJsonKeyDrift>
  /** FYI only — local-only keys absent upstream. NEVER removed. */
  localOnlyKeys: string[]
  /** Keys previously appended (from state.packageJsonSync[file][section].appliedKeys). */
  alreadyApplied: string[]
}

export interface PackageJsonDelta {
  file: string
  /** Per-section delta. Keyed by section name (e.g. 'scripts', 'devDependencies'). */
  sections: Record<string, PackageJsonSectionDelta>
}

export interface PackageJsonKeyOption {
  /** The exact key name (value submitted by multiselect). */
  value: string
  /** Display label, e.g. `"test:smoke" → "playwright test --project=smoke-ui --project=smoke-api"`. */
  label: string
  /** Whether the key is checked by default in the multiselect. */
  checked: boolean
}

// ============================================================================
// PHASE A — forward-declared skeletons for Phase B integration.
// Not consumed by any Phase A code path; included so call-sites and external
// consumers can compile against the final surface area today.
// ============================================================================

export interface ScopeOption {
  name: string
  changedCount: number
  divergedCount: number
}

/**
 * Stats passed to `pickScopeStrategy` so the sink can show line-delta totals
 * alongside the file count for the scope.
 */
export interface ScopeStats {
  changedCount: number
  divergedCount: number
  addedTotal: number
  removedTotal: number
}

export type ScopeStrategy = 'all' | 'pick' | 'skip';

export interface FileOption {
  entry: DeltaEntry
  label: string
}

export interface IgnoreLineOption {
  /** The exact ignore-pattern line (value submitted by multiselect). */
  value: string
  /** Display label (typically the same as `value`). */
  label: string
  /** Whether the line is checked by default in the multiselect. */
  checked: boolean
}

export interface PairedDiff {
  templateDiff: string
  localDiff: string
}

/**
 * Skeleton sink the TUI binds in Phase B. In Phase A this only exists for type-checking
 * — `runUpdate` is not yet exported from core, so no Phase A code passes a real sink.
 */
export interface ReportSink {
  phase: (n: 1 | 2 | 3 | 4 | 5, label: string) => void
  /**
   * Sub-phase banner — used for Phase 4.5 (IGNORE LINES) and any future
   * intermediate phases that don't warrant a full numbered phase header.
   * Lighter visual weight than `phase`. No-op for non-TTY / auto mode is
   * the sink's choice.
   */
  subphase: (label: string) => void
  step: (msg: string) => void
  warn: (msg: string) => void
  error: (msg: string) => void
  spinner: () => { start: (m: string) => void, stop: (m?: string) => void }
  /**
   * Generic yes/no prompt used by the core for migration prompts (v5→v6, v6→v7)
   * and per-file diff-preview confirms (Fallback (b) per master plan §3.6).
   * Returns `false` on user cancel / Ctrl-C.
   */
  confirm: (message: string, defaultValue?: boolean) => Promise<boolean>
  pickScopes: (scopes: ScopeOption[]) => Promise<string[]>
  /**
   * Optional Phase-4 hook: per-scope strategy prompt. If implemented the core
   * asks per scope whether to accept all files, pick individually, or skip the
   * scope entirely — avoiding the long multiselect when users want a blanket
   * accept. Sinks that don't implement this fall back to the legacy pickFiles
   * flow (multiselect over every file in the scope).
   */
  pickScopeStrategy?: (scope: string, stats: ScopeStats) => Promise<ScopeStrategy>
  pickFiles: (scope: string, files: FileOption[]) => Promise<DeltaEntry[]>
  pickIgnoreLines: (file: string, lines: IgnoreLineOption[]) => Promise<string[]>
  /**
   * Optional Phase-4.5b hook: multiselect for new package.json keys per section.
   * If not implemented, the core auto-accepts ALL upstream-only keys (append-only
   * is safe — mirror of `--auto` policy for ignore-line append).
   */
  pickPackageJsonKeys?: (file: string, section: string, keys: PackageJsonKeyOption[]) => Promise<string[]>
  /**
   * Optional Phase-4.5b hook: resolve a single diverged package.json key (same
   * key present locally and upstream with different values). Returns:
   *   - 'theirs' → overwrite the local value with the upstream value
   *   - 'mine'   → keep the local value AND record it so it stops re-prompting
   *                (until the upstream value changes again)
   *   - 'skip'   → keep the local value, do NOT record (re-prompts next run)
   * If not implemented, the core keeps the local value (CI-safe default) and
   * only emits the FYI warn.
   */
  resolvePackageJsonKey?: (
    file: string,
    section: string,
    key: string,
    drift: { localValue: string, upstreamValue: string },
  ) => Promise<'theirs' | 'mine' | 'skip'>
  resolveDiverged: (entry: DeltaEntry, diff: PairedDiff) => Promise<Resolution>
  confirmDelete: (entry: DeltaEntry) => Promise<boolean>
  /**
   * Optional Phase-4 hook (Fallback (b) per master plan §3.6): after a
   * clean-fastforward or new-upstream file is selected, the core invokes this
   * to let the sink ask "show diff before applying?" and render the diff.
   */
  showDiff?: (entry: DeltaEntry, diff: PairedDiff) => Promise<void>
}

/**
 * Config injection contract (master plan §3.3). Wrapper builds one of these and
 * passes to `runUpdate` (Phase B+). In Phase A, the wrapper still uses the old
 * direct path and this interface is only here for forward compatibility.
 */
export interface UpdaterConfig {
  templateRepo: string
  cliVersion: string
  tempDir: string
  versionFile: string
  components: Component[]
  ignoreFiles: IgnoreFileSpec[]
  /**
   * Optional append-only sync targets for package.json (or any JSON file with
   * the same shape). Keyed by section. Empty / undefined = phase skipped.
   */
  packageJsonSpecs?: PackageJsonSpec[]
  deprecatedFiles: DeprecatedFile[]
  bootstrapOnlyPaths: string[]
  /**
   * Protected files whose `.test.*` sibling is held back while the project's
   * copy differs from upstream's (`testSiblingsToHoldBack`). The wrapper passes
   * the resolved watchlist.
   */
  holdTestSiblingsOf?: string[]
  /**
   * Boilerplate-only files (the boilerplate's own tests, snapshots, fixtures,
   * maintainer scripts) to REMOVE from a project that already holds upstream's
   * unedited copy (`cleanupBoilerplateCopies`). Unset in the boilerplate's own
   * checkout, where the cleanup is inert.
   */
  cleanupRepoOnly?: { paths: string[], patterns: RegExp[] }
  /**
   * Generated, per-repo files that live INSIDE a synced component but must NEVER
   * be synced (each repo regenerates its own). Matched by exact repo-relative
   * path. Excluded from every detection path — bootstrap, content reconcile, and
   * git-log delta — so they are never copied, overwritten, or deleted.
   * Example: `.agents/skills/REGISTRY.md` (built by `bun run skills:registry`
   * from the repo's own installed skill set, including local community skills).
   */
  excludePaths?: string[]
  /**
   * Paths that live in the template repo but must never reach a consumer project
   * — the boilerplate's OWN material rather than framework the consumer
   * inherits. Matched as a repo-relative path or as a directory prefix at a
   * segment boundary, so `docs/qa-standard` covers everything under it without
   * swallowing a sibling `docs/qa-standards`.
   *
   * Distinct from the two neighbours above, which both describe a file the
   * consumer DOES have:
   *   - `bootstrapOnlyPaths` ships once at scaffold, then the consumer owns it.
   *   - `excludePaths` exists in both repos; the sync just never overwrites it.
   *   - `repoOnlyPaths` never travels at all.
   *
   * The scaffold side is enforced separately by `TEMPLATE_EXCLUDES` in
   * `packages/create-agentic-qa/src/prepare.ts`; a sync-reachable entry
   * usually belongs in both, or `bun sync` re-delivers what the scaffold
   * pruned.
   */
  repoOnlyPaths?: string[]
  /**
   * On top of `repoOnlyPaths`, matched against the repo-relative path: upstream
   * paths no consumer receives that a prefix cannot name (a file NAME shape
   * spread across folders, such as the boilerplate's own unit tests). Applies
   * to every delivery route, the self-update of the updater included
   * (`isRepoOnlyForRun`).
   */
  repoOnlyPatterns?: RegExp[]
  /**
   * Extra repo-relative paths added to the sparse-checkout of the template
   * clone. Not synced — they exist so afterApply hooks can READ the upstream
   * copy (e.g. the protected-file drift watchlist). Without them the partial
   * clone omits those files and upstream-comparison hooks silently no-op.
   */
  sparseExtraPaths?: string[]
  agentsFrameworkFiles?: string[]
  /**
   * Optional component name (e.g. `'cli'`) whose files contain the updater itself.
   * When set, runUpdate performs a Phase 0 self-update: if any file under this
   * component differs from upstream, files are overwritten locally and the
   * process re-execs itself so the new code runs the rest of the flow. The
   * child sets `UPEX_UPDATER_REEXEC=1` to prevent infinite re-exec loops.
   */
  selfUpdateComponent?: string
  /**
   * Repo-relative path of the parity prompt the wrapper saves. Named by the
   * dirty-tree guard when it refuses a tree that still holds the previous
   * run's uncommitted output plus user edits, next to the suggested commit.
   */
  promptFile?: string
  hooks?: {
    afterApply?: (summary: RunSummary) => Promise<void>
    skillsResolver?: (templateDir: string) => string[]
    /**
     * Runs right before the process hands itself to another updater (the
     * self-update re-exec, or the upstream updater a `--dry-run` previews
     * with). The parent's event loop is blocked while the child runs, so a
     * live page must be handed over here: the hook stops what it serves and
     * returns the env the child needs to pick it up (installer-ui plan §6).
     */
    beforeReexec?: (info: { kind: 'self-update' | 'preview', from: string, to: string }) => Promise<Record<string, string>>
  }
}
