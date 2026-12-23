#!/usr/bin/env bun
/**
 * Setup doctor — read-only health check for the agentic-qa-boilerplate setup.
 *
 * Outputs a structured report (human-readable by default, JSON with --json)
 * describing what's wired correctly and what still needs action. Designed for
 * AI agents driving the setup: parse the JSON, take action on each
 * pending_actions entry, then re-run until status === "ok".
 *
 * Usage:
 *   bun run setup:doctor              # human-readable summary
 *   bun run setup:doctor --json       # machine-readable JSON
 *   bun run setup:doctor --preflight  # alias of `bun cli/preflight.ts --for setup --gate`
 *
 * --preflight mode: an alias of the setup gate in `cli/preflight.ts` (Bun
 * recent enough, dependencies installed, `bun install` run when they are
 * missing). The full pre-run checklist runs inside `bun setup` itself.
 *
 * Exit code:
 *   0 if status === "ok"     (full mode) or preflight passes
 *   1 if status === "needs-action"  or preflight blocker hit
 *
 * Side effects: this script never edits files or installs anything. One
 * exception: the skill drift section asks `bunx skills ls`, which may fetch
 * the skills CLI into Bun's cache.
 */

import type { CompatibilityCheck, CompatibilityErrorGroup } from './lib/agent-compatibility.ts';
import type { HarnessLevelVerdict } from './lib/harness-level-mcps.ts';
import type { Harness } from './lib/harness-selection.ts';
import type { IssueTracker } from './lib/issue-tracker.ts';
import type { BunxRunner, DeclaredSkill, SkillScope } from './lib/user-skills-update.ts';
import type { GateContext, VarSpec } from './lib/variables-manifest.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import { dirname, join, resolve } from 'node:path';
import { commitsBehind } from '../.agents/hooks/personality-reinject.mjs';
import {
  declaredMcpIds,
  validateHookCompatibility,
  validateMcpParity,
} from './lib/agent-compatibility-contracts.ts';
import {
  checkAgentCompatibility,
  claudeMdShadows,
  describeAliasStatus,
  groupCompatibilityErrors,
  missingHarnessFiles,
  validateCanonicalSources,
} from './lib/agent-compatibility.ts';
import { changedDefaults, classifyProjectYaml, describeChangedDefault, projectDelta, SCHEMA_FILE, SCHEMA_SOURCE } from './lib/agents-schema.ts';
import {
  formatInstanceMismatchWarning,
  resolveAtlassianInstance,
} from './lib/atlassian-instance.ts';
import { contextMapAdvice, contextMapStatuses } from './lib/context-maps.ts';
import { CORE_SCHEMA_FILE, neutralizeRetiredKeys, PROJECT_SCHEMA_FILE, removeRetiredEnvLines, RETIRED_KEYS, retiredEnvKeysIn } from './lib/env-schema.ts';
// Canonical variable manifest (source of truth — D1). Imports only `node:fs`,
// so it is safe to load statically here without breaking the dependency-free
// `--preflight` contract (no third-party deps pulled in).
import { PILLOW_INSTALL, pythonPreflight } from './lib/evidence-page/python.ts';
import {
  check as checkHarnessEnv,
  CLAUDE_LOCAL_SETTINGS,
  OPENCODE_SECRET_DIR,
} from './lib/harness-env.ts';
import { harnessLevelMcpReport } from './lib/harness-level-mcps.ts';
import { declaredHarnesses, HARNESS_LABEL } from './lib/harness-selection.ts';
import { ISSUE_TRACKERS, issueTrackerOf } from './lib/issue-tracker.ts';
import { hintText, installHint } from './lib/os-hints.ts';
import { playwrightBrowsersInstalled } from './lib/playwright-cache.ts';
import { readTmsCli, tmsContradictions } from './lib/tms-modality.ts';
import { defaultRunner, devLinkedDestinations, normalizeSource, parseListJson, skillsDirs } from './lib/user-skills-update.ts';
import { gateIsOn, varsFor } from './lib/variables-manifest.ts';
import { checkoutRoots } from './lib/worktree.ts';

// `tui` pulls third-party deps (boxen/cli-table3/figures/picocolors). It is
// imported lazily inside main() so `--preflight` loads only node built-ins and
// runs safely on a fresh clone before `bun install`.
let tui!: typeof import('./lib/tui.ts');

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '..');
const ENV_PATH = join(REPO_ROOT, '.env');
const MCP_PATH = join(REPO_ROOT, '.mcp.json');
const OPENCODE_PATH = join(REPO_ROOT, 'opencode.jsonc');
const NODE_MODULES_VARLOCK = join(REPO_ROOT, 'node_modules', 'varlock');
// Env vars surfaced by doctor.
//
// Source of truth = `VAR_MANIFEST` (D1) via `varsFor('local')` — resolved at the
// point of use in `runDoctor` rather than a separate hand-maintained list (which
// used to drift from the installer). Every `.env`-routed var is reported with
// its SCOPE and its consumer; `VAR_HINTS` adds a where-to-get-it pointer and
// falls back to the manifest's own `obtainHint`.
//
// Exit code policy (ADR-0005): the doctor exits 1 for NO credential of any
// scope. A missing CORE var behind a switch that is ON is a WARNING (it does
// not flip `status`); a missing project / tooling var is an informational row.
// Only a core var that is unconditionally required with no default could block,
// and today none exists: TEST_ENV has a default.

const VAR_HINTS: Record<string, { hint: string, where: string }> = {
  TEST_ENV: {
    hint: 'Default test environment for the runner',
    where: 'The names config/variables.ts declares (envDataMap)',
  },
  LOCAL_USER_EMAIL: {
    hint: 'Email for the local test user',
    where: 'A test account in your local dev environment',
  },
  LOCAL_USER_PASSWORD: {
    hint: 'Password for the local test user',
    where: 'A test account in your local dev environment',
  },
  STAGING_USER_EMAIL: {
    hint: 'Email for the staging test user',
    where: 'A test account in your staging environment',
  },
  STAGING_USER_PASSWORD: {
    hint: 'Password for the staging test user',
    where: 'A test account in your staging environment',
  },
  ATLASSIAN_EMAIL: {
    hint: 'Email used to log in to Atlassian',
    where: 'Your Atlassian account email',
  },
  ATLASSIAN_API_TOKEN: {
    hint: 'Atlassian API token for acli / MCP',
    where: 'https://id.atlassian.com/manage-profile/security/api-tokens',
  },
  API_BASE_URL: {
    hint: 'Backend API base URL for OpenAPI MCP (project-bound — fill once the target backend is reachable)',
    where: 'e.g. https://api.yourapp.com/v1',
  },
  OPENAPI_SPEC_PATH: {
    hint: 'Path or URL to the OpenAPI/Swagger spec (project-bound)',
    where: 'e.g. https://api.yourapp.com/openapi.json (or a local file path)',
  },
};

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

type PendingActionType = 'credential' | 'shell_command';

/**
 * One `.env`-routed variable, with the scope that decides how its absence is
 * reported (ADR-0005). `verdict` is what the row says; `gate_on` is whether
 * the feature behind a gated var is switched on right now (null = no gate).
 */
export interface EnvVarRow {
  name: string
  status: 'set' | 'missing'
  scope: VarSpec['scope']
  feature_gate: VarSpec['featureGate'] | null
  gate_on: boolean | null
  used_by: string
  verdict: EnvVarVerdict
}

export type EnvVarVerdict = 'set' | 'missing-required' | 'missing-gated' | 'missing-optional';

/**
 * Pure classifier behind the Env vars table and the pending / warning lists.
 *
 *   - `missing-required`  a CORE var, no gate (or gate on), `required: true`,
 *                         no default: the only verdict that may block. Today no
 *                         manifest entry reaches it.
 *   - `missing-gated`     a CORE var whose switch is ON (Jira host set, Xray
 *                         sync on): a WARNING, never `needs-action`.
 *   - `missing-optional`  everything else: a project example, a tooling var,
 *                         or a core var whose switch is off. Informational.
 */
export function envVarVerdict(spec: VarSpec, isSet: boolean, ctx: GateContext): EnvVarVerdict {
  if (isSet) { return 'set'; }
  if (spec.scope !== 'core') { return 'missing-optional'; }
  const on = gateIsOn(spec, ctx);
  if (!on) { return 'missing-optional'; }
  if (spec.featureGate !== undefined) { return 'missing-gated'; }
  return spec.required === true && spec.defaultValue === undefined ? 'missing-required' : 'missing-optional';
}

export interface PendingAction {
  type: PendingActionType
  target: string
  hint: string
  where?: string
}

/** What setup this checkout lacks, as the worktree-aware fix list reads it. */
export interface CheckoutSetupState {
  /** A linked worktree, not the primary checkout. */
  linked: boolean
  envFile: boolean
  deps: boolean
  /** `.husky/_/` exists: without it `core.hooksPath` points at nothing and no git hook runs. */
  gitHooks: boolean
}

/**
 * The fix for missing setup, worktree-aware.
 *
 * In a linked worktree the answer is ONE command, `bun run worktree:provision`:
 * it copies the real `.env` from the primary and installs everything. The
 * primary-checkout answer (`cp .env.example .env`) is the one thing NOT to do
 * there: every MCP server reads the worktree's own `.env` through the `.env`
 * loader, and a template `.env` hands each of them empty values. Returns the
 * actions to add, and which generic ones they replace.
 */
export function checkoutSetupActions(state: CheckoutSetupState): { actions: PendingAction[], replaces: { envFile: boolean, deps: boolean, harnessEnv: boolean } } {
  const missing = [
    state.envFile ? null : '.env',
    state.deps ? null : 'node_modules/',
    state.gitHooks ? null : '.husky/_ (git hooks)',
  ].filter((m): m is string => m !== null);
  if (missing.length === 0) { return { actions: [], replaces: { envFile: false, deps: false, harnessEnv: false } }; }
  if (state.linked) {
    return {
      actions: [{
        type: 'shell_command',
        target: 'bun run worktree:provision',
        hint: `This is a linked worktree missing ${missing.join(', ')}. Provisioning copies .env and the other gitignored inputs from the primary checkout and installs dependencies and git hooks. Do not copy .env.example here: every MCP server reads this worktree's own .env, and a template one hands them empty values.`,
      }],
      replaces: { envFile: true, deps: true, harnessEnv: !state.envFile },
    };
  }
  if (!state.gitHooks && state.deps) {
    return {
      actions: [{
        type: 'shell_command',
        target: 'bun install',
        hint: '.husky/_ is missing, so no git hook runs and commits pass no gate. `bun install` recreates it (husky prepare).',
      }],
      replaces: { envFile: false, deps: false, harnessEnv: false },
    };
  }
  return { actions: [], replaces: { envFile: false, deps: false, harnessEnv: false } };
}

export interface AgentCompatibilityDiagnostic {
  /** Every file-verifiable part of the contract holds (alias, hooks, MCP parity, shim). */
  file_correct: boolean
  errors: string[]
  /** Printed, never failing (`CompatibilityCheck.warnings`). */
  warnings: string[]
  /** Errors bucketed per surface, so "alias pending" and "MCP drift" never read as one flat failure. */
  errors_by_surface: Array<{ group: CompatibilityErrorGroup, label: string, errors: string[] }>
  /** The alias on its own, whatever the verdict: `deferred` is expected right after the migration. */
  alias: CompatibilityCheck['alias']
  /**
   * The harnesses checked (`declaredHarnesses`, ADR-0012). A harness outside
   * this list is `not used`: its per-host flags below read `true` and no row
   * or action names its files.
   */
  harnesses: Harness[]
  /** One line per skipped harness (`CompatibilityCheck.notes`). */
  notes: string[]
  instructions: {
    agents_md: boolean
    /** No root `CLAUDE.md` hides `AGENTS.md` (absent, or one that imports it). */
    claude_md: boolean
    canonical_skills: boolean
    claude_alias: boolean
  }
  hooks: { claude: boolean, opencode: boolean, codex: boolean, pi: boolean, antigravity: boolean, copilot: boolean, ok: boolean }
  /** `expected_servers` is whatever the canonical MCP config declares, never a literal count. */
  mcp: { expected_servers: number, claude: boolean, opencode: boolean, codex: boolean, pi: boolean, antigravity: boolean, copilot: boolean, parity: boolean }
  /**
   * Pi's project trust gates `.agents/skills`, `.pi/mcp.json` and
   * `.pi/extensions`: without it a session gets `AGENTS.md` and nothing else.
   * Runtime state, read from Pi's own files and reported apart from file
   * correctness.
   */
  pi: {
    mcp_config_exists: boolean
    adapter_exists: boolean
    trust_status: PiTrustStatus
  }
  /**
   * Antigravity loads a project's `.agents/mcp_config.json` and hooks only in a
   * trusted workspace (`trustedWorkspaces` in
   * `~/.gemini/antigravity-cli/settings.json`). Runtime state, read-only,
   * reported apart from file correctness.
   */
  antigravity: {
    mcp_config_exists: boolean
    adapter_exists: boolean
    trust_status: AntigravityTrustStatus
  }
  /**
   * Copilot CLI loads a project's `.github/mcp.json` and hooks only in a
   * trusted folder (`trustedFolders` in `~/.copilot/config.json`). Runtime
   * state, read-only, reported apart from file correctness.
   */
  copilot: {
    mcp_config_exists: boolean
    adapter_exists: boolean
    trust_status: CopilotTrustStatus
  }
  codex: {
    config_exists: boolean
    cli_detected: boolean
    repository_configured: boolean
    desktop_uses_repository_config: true
    trust_required: true
    trust_status: CodexTrustStatus
  }
}

/**
 * One T3 community skill: declared in `cli/install.ts` PROJECT_LEVEL_SKILLS,
 * installed once at scaffold time, gitignored, and outside the updater's
 * surface — so nothing else in the repo would ever notice it aging.
 *
 * `current` / `outdated` compare the remote HEAD recorded when the installer
 * last installed it against the remote HEAD now. The other three states are
 * honest ignorance, never a green tick:
 *   `not-installed` — declared, absent on disk
 *   `untracked`     — installed before the installer recorded a baseline
 *   `unknown`       — the remote could not be reached (offline, private repo)
 */
export interface CommunitySkillRow {
  slug: string
  package: string
  installed: boolean
  recorded_ref: string | null
  available_ref: string | null
  status: 'current' | 'outdated' | 'not-installed' | 'untracked' | 'unknown'
}

interface DoctorReport {
  status: 'ok' | 'needs-action'
  repo_root: string
  platform: NodeJS.Platform
  shell: string
  is_tty: boolean
  env_file_exists: boolean
  env_vars: Record<string, 'set' | 'missing'>
  /** The same variables with scope, gate and consumer: the table the human report prints. */
  env_var_scopes: EnvVarRow[]
  /**
   * The Atlassian site host, resolved from `.agents/project.yaml`. Reported
   * apart from `env_vars` because it is NOT an env var — listing it there would
   * report `missing` forever on a correctly configured repo.
   */
  atlassian_host: { status: 'set' | 'missing' | 'not-used', value?: string, source?: 'project.yaml' | 'env' }
  issue_tracker: { value: string | null, tracker: IssueTracker, recognized: boolean, note: string | null }
  mcp_json_exists: boolean
  opencode_jsonc_exists: boolean
  agent_compatibility: AgentCompatibilityDiagnostic
  deps_installed: boolean
  /** `.husky/_/` exists, i.e. git hooks run in this checkout. */
  git_hooks_installed: boolean
  /** Linked worktree: the primary checkout's root; null in the primary itself. */
  worktree_of: string | null
  playwright_browsers: boolean
  /**
   * REPORTING ONLY. An outdated row never becomes a pending action and never
   * turns the overall status to `needs-action`: these skills are gitignored,
   * so an overwrite has no backup to restore from and a locally patched skill
   * would be destroyed unrecoverably. Showing the drift is worth doing;
   * offering to fix it from here is not.
   */
  community_skills: CommunitySkillRow[]
  skill_drift: SkillDriftRow[]
  /**
   * Whether a plaintext copy of an MCP credential is still on disk.
   *
   * Every MCP server reads `.env` itself through the `.env` loader (ADR-0011),
   * so the copies an older `bun run harness:env` generated
   * (`.claude/settings.local.json` env block, `.auth/opencode/`) are only a
   * leak surface the AI can read. A stale copy is a pending action
   * (`bun run harness:env` retires it); a copy a legacy host config still
   * reads, and a backup waiting for the human, are informational.
   *
   * `findings` carries variable NAMES and a verdict only — never a value.
   */
  harness_env: HarnessEnvDiagnostic
  /**
   * Which key paths upstream's `.agents/project.schema.yaml` declares that this
   * project's `.agents/project.yaml` does not have.
   *
   * NEVER a failure. Being behind upstream is not a broken repo, and the moment
   * an upstream key addition turns a project's own checks red, the project
   * learns to skip them. `bun sync` is where it becomes actionable; here it
   * is the answer to "why is my project behaving oddly".
   */
  project_schema: ProjectSchemaDiagnostic
  /**
   * The developer's `.env` against the committed varlock schema
   * (`.env.schema` + `.env.core.schema`), plus which varlock is reachable.
   * The verdict comes from `varlock load --agent`, whose output is redacted:
   * `errors` carries varlock's own diagnostic lines, item NAMES only.
   */
  env_schema: EnvSchemaDiagnostic
  /**
   * Upstream commits this project lacks, from one cached `gh api` compare of
   * `templateCommit` in `.template/boilerplate.lock.json` with upstream `main`.
   * `null` when it cannot be known (no lock, no `gh`, offline). Never a failure.
   */
  upstream_update: { behind: number | null }
  /**
   * MCP servers this boilerplate no longer commits because they run at harness
   * level (web search, Postman): whether this machine's user-level configs
   * declare them. `not detectable` is honest ignorance (a claude.ai connector
   * writes no file), never a failure. Reporting only.
   */
  harness_level_mcps: { verdicts: HarnessLevelVerdict[], sources: string[] }
  /**
   * Python 3.9+ with Pillow, which only the evidence pages (`/evidence-artifact`)
   * need. Reporting only: a missing one is an Optional warning, never `status`.
   */
  evidence_builder: { ready: boolean, detail: string | null }
  /**
   * The orchestrator `/sprint-conductor` requires (every other skill treats it as
   * optional): the CLI named in `orchestration.orchestrator_cli`, and whether its
   * runtime answers. Information only, never a warning and never `status`.
   */
  orchestrator: { cli: string | null, state: OrchestratorState }
  orchestration_skill_installed: boolean
  jq_installed: boolean
  pending_actions: PendingAction[]
  /**
   * OPTIONAL items, reported and never blocking: they do not turn `status` to
   * `needs-action` (a feature-gated variable, the OpenAPI spec, a compatibility
   * warning). A correct fresh install must be able to go green without them.
   */
  warnings: PendingAction[]
}

export interface EnvSchemaDiagnostic {
  /** Both schema files present at the repo root. */
  schema_present: boolean
  /**
   * `standalone`: a `varlock` binary on PATH (what an MCP server can call).
   * `devDependency`: only `node_modules/varlock` (what the gates run via bunx).
   * `missing`: neither.
   */
  binary: 'standalone' | 'devDependency' | 'missing'
  binary_version: string | null
  /** `skipped` when the schema or the devDependency is absent. */
  validation: 'ok' | 'invalid' | 'skipped'
  /** Resolved item count on `ok`; names only ever reach this report. */
  items: number
  /** varlock's redacted diagnostic lines on `invalid`. */
  errors: string[]
}

export interface HarnessEnvDiagnostic {
  /** false when at least one blocking finding stands. */
  ok: boolean
  /** One line: how many stale copies remain, or that none does. */
  summary: string
  /** The MCP credential names the configs declare, for the record. Never their values. */
  allowlist: string[]
  findings: Array<{ surface: string, kind: string, names: string[], detail: string, blocking: boolean }>
}

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

function tryRun(binary: string, args: string[]): { ok: boolean, stdout: string } {
  try {
    const stdout = execFileSync(binary, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout };
  }
  catch {
    return { ok: false, stdout: '' };
  }
}

function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) { continue; }
    const eq = line.indexOf('=');
    if (eq <= 0) { continue; }
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith('\'') && value.endsWith('\''))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

// LINT.IfChange(openapi-spec-source)
/**
 * Whether the OpenAPI MCP can find its spec, checked BEFORE a harness starts it.
 *
 * `@ivotoby/openapi-mcp-server` `fetch`es a value that starts with `http://` or
 * `https://` and reads EVERYTHING else as a file against its own working
 * directory. It exits at start, before the MCP handshake, when that file is not
 * there or the URL does not answer. Every host then shows a dead server and
 * nothing says why, so the doctor probes the source itself. A file path
 * resolves against the repo root, the directory the documented contract names;
 * a harness started from a subdirectory resolves it there instead, which is why
 * the docs ask for a repo-root-relative path and a launch from the root. A URL
 * gets one GET with a short timeout: an unreachable backend reads exactly like a
 * broken MCP. A value that starts with `/` and is no file is almost always the
 * API route alone (`/api/openapi`), which the server reads as a file and fails
 * on with `ENOENT`, so it gets its own hint.
 *
 * Returns null when there is nothing to report: no value (the env row already
 * says so), an existing file, or a URL that answered 2xx. Never returns or
 * prints the value itself beyond the file path or the URL's host, and never
 * reads another variable's value.
 */
export async function probeOpenApiSpec(
  value: string | undefined,
  root: string,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
  timeoutMs = 3000,
): Promise<PendingAction | null> {
  const spec = value?.trim() ?? '';
  if (spec === '') { return null; }
  const sync: Pick<PendingAction, 'type' | 'target'> = { type: 'shell_command', target: 'bun run api:sync' };
  if (/^https?:\/\//i.test(spec)) {
    let host = spec;
    try { host = new URL(spec).host; }
    catch { /* keep the raw value for the message */ }
    try {
      const response = await fetchImpl(spec, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) { return null; }
      return { ...sync, hint: `OPENAPI_SPEC_PATH is a URL on ${host} that answered ${response.status}: the OpenAPI MCP exits at start without its spec. Fix the URL, or sync the spec to a local file and point OPENAPI_SPEC_PATH at it.` };
    }
    catch {
      return { ...sync, hint: `OPENAPI_SPEC_PATH is a URL on ${host} that did not answer within ${timeoutMs / 1000} s (backend down, VPN, proxy): the OpenAPI MCP exits at start without its spec. Sync it to a local file and point OPENAPI_SPEC_PATH at it.` };
    }
  }
  if (existsSync(resolve(root, spec))) { return null; }
  if (spec.startsWith('/')) {
    return { ...sync, hint: `OPENAPI_SPEC_PATH is ${spec}, which is no file here and looks like an API route: the OpenAPI MCP fetches only values that start with http:// or https:// and reads anything else as a file, so it exits at start. Put the full spec URL (the origin of API_BASE_URL followed by the route), or a file path relative to the repo root written by the sync.` };
  }
  return { ...sync, hint: `OPENAPI_SPEC_PATH points at ${spec}, which does not exist here (a gitignored file is missing from every fresh worktree): the OpenAPI MCP exits at start without it. Run the sync to create it.` };
}
// LINT.ThenChange(docs/core/setup/openapi.html, .agents/skills/agentic-qa-core/references/api-testing-doctrine.md, .env.example)

export function diagnoseAgentCompatibility(
  root: string,
  options: { platform?: NodeJS.Platform, codexCliDetected?: boolean, codexTrustStatus?: CodexTrustStatus } = {},
): AgentCompatibilityDiagnostic {
  const platform = options.platform ?? process.platform;
  const compatibility = checkAgentCompatibility(root, platform);
  const harnesses = compatibility.harnesses;
  const uses = (harness: Harness): boolean => harnesses.includes(harness);
  const canonicalErrors = validateCanonicalSources(root, harnesses);
  const hookErrors = validateHookCompatibility(root, harnesses);
  const mcpErrors = validateMcpParity(root, { harnesses });
  let expectedServers = 0;
  try { expectedServers = declaredMcpIds(root, harnesses).length; }
  catch { /* mcpErrors already carries the canonical MCP config diagnostics */ }

  const hasHookError = (needle: string): boolean => hookErrors.some(error => error.includes(needle));
  const hasMcpError = (needle: string): boolean => mcpErrors.some(error => error.includes(needle));
  const codexConfigExists = existsSync(join(root, '.codex', 'config.toml'));
  const codexHooksExist = existsSync(join(root, '.codex', 'hooks.json'));
  const claudeMdError = canonicalErrors.some(error => error.includes('CLAUDE.md'));
  const agentsError = canonicalErrors.some(error => error.includes('Canonical instructions'));
  const skillsError = canonicalErrors.some(error => error.includes('Canonical skills'));

  return {
    file_correct: compatibility.ok,
    errors: [...new Set(compatibility.errors)],
    warnings: compatibility.warnings,
    errors_by_surface: groupCompatibilityErrors([...new Set(compatibility.errors)]),
    alias: compatibility.alias,
    harnesses,
    notes: compatibility.notes,
    instructions: {
      agents_md: !agentsError,
      claude_md: !claudeMdError,
      canonical_skills: !skillsError,
      claude_alias: compatibility.alias.status === 'valid' || compatibility.alias.status === 'not-used',
    },
    hooks: {
      claude: !uses('claude') || !hasHookError('.claude/settings.json'),
      opencode: !uses('opencode') || (!hasHookError('opencode.jsonc') && !hasHookError('.opencode/plugins')),
      codex: !uses('codex') || (codexHooksExist && !hasHookError('.codex/hooks.json') && !hasHookError('.codex/config.toml')),
      pi: !uses('pi') || (!hasHookError('.pi/extensions') && !hasHookError('Pi adapter')),
      antigravity: !uses('antigravity') || (!hasHookError('.agents/hooks') && !hasHookError('Antigravity adapter')),
      copilot: !uses('copilot') || (!hasHookError('.github/hooks') && !hasHookError('Copilot adapter')),
      ok: hookErrors.length === 0,
    },
    mcp: {
      expected_servers: expectedServers,
      claude: !uses('claude') || !hasMcpError('.mcp.json'),
      opencode: !uses('opencode') || !hasMcpError('opencode.jsonc'),
      codex: !uses('codex') || (codexConfigExists && !hasMcpError('.codex/config.toml')),
      pi: !uses('pi') || !hasMcpError('.pi/mcp.json'),
      antigravity: !uses('antigravity') || !hasMcpError('.agents/mcp_config.json'),
      copilot: !uses('copilot') || !hasMcpError('.github/mcp.json'),
      parity: mcpErrors.length === 0,
    },
    pi: {
      mcp_config_exists: existsSync(join(root, '.pi', 'mcp.json')),
      adapter_exists: existsSync(join(root, '.pi', 'extensions', 'agentic-qa.js')),
      trust_status: uses('pi') ? piTrustStatus(root) : 'unknown',
    },
    antigravity: {
      mcp_config_exists: existsSync(join(root, '.agents', 'mcp_config.json')),
      adapter_exists: existsSync(join(root, '.agents', 'hooks.json')),
      trust_status: uses('antigravity') ? antigravityTrustStatus(root) : 'unknown',
    },
    copilot: {
      mcp_config_exists: existsSync(join(root, '.github', 'mcp.json')),
      adapter_exists: existsSync(join(root, '.github', 'hooks', 'agentic-qa.json')),
      trust_status: uses('copilot') ? copilotTrustStatus(root) : 'unknown',
    },
    codex: {
      config_exists: codexConfigExists,
      // Not probed when Codex is not in use: the binary is irrelevant there.
      cli_detected: uses('codex') && (options.codexCliDetected ?? tryRun('codex', ['--version']).ok),
      repository_configured: codexConfigExists && codexHooksExist,
      desktop_uses_repository_config: true,
      trust_required: true,
      trust_status: uses('codex') ? (options.codexTrustStatus ?? codexTrustStatus(root)) : 'unknown',
    },
  };
}

export type CodexTrustStatus = 'trusted' | 'project-untrusted' | 'hooks-untrusted' | 'unknown';

interface CodexTrustConfig {
  projects?: Record<string, { trust_level?: string }>
  hooks?: { state?: Record<string, { enabled?: boolean, trusted_hash?: string }> }
}

/**
 * Whether Codex would run this checkout's hooks, from Codex's own
 * `config.toml` (`$CODEX_HOME`, else `~/.codex`), read only. The project must
 * be trusted (`[projects."<path>"] trust_level = "trusted"`) and every hook
 * reviewed (`[hooks.state."<hooks.json path>:<event>:<group>:<hook>"]` with a
 * `trusted_hash`); `codex exec` skips an untrusted hook without a word. A
 * linked worktree runs the primary checkout's `.codex/hooks.json` (measured on
 * Codex 0.171), so both are looked up there. A hook edited after it was
 * trusted still reads as trusted here: Codex compares a hash this check does
 * not compute, and asks again in the interactive review.
 */
export function codexTrustStatus(root: string, env: Record<string, string | undefined> = process.env, home: string = homedir(), primaryRoot: string | null = checkoutRoots(root)?.primaryRoot ?? null): CodexTrustStatus {
  const codexHome = env.CODEX_HOME && env.CODEX_HOME.trim() !== '' ? env.CODEX_HOME : join(home, '.codex');
  let config: CodexTrustConfig;
  try { config = Bun.TOML.parse(readFileSync(join(codexHome, 'config.toml'), 'utf8')) as CodexTrustConfig; }
  catch { return 'unknown'; }
  let project = primaryRoot ?? resolve(root);
  try { project = realpathSync(project); }
  catch { /* keep the resolved path */ }
  if (config.projects?.[project]?.trust_level !== 'trusted') { return 'project-untrusted'; }
  const hooksPath = join(project, '.codex', 'hooks.json');
  let hooks: Record<string, unknown>;
  try { hooks = (JSON.parse(readFileSync(hooksPath, 'utf8')) as { hooks?: Record<string, unknown> }).hooks ?? {}; }
  catch { return 'unknown'; }
  const state = config.hooks?.state ?? {};
  for (const [event, groups] of Object.entries(hooks)) {
    const snake = event.replace(/(?<=[a-z])(?=[A-Z])/g, '_').toLowerCase();
    for (const [group, entry] of (Array.isArray(groups) ? groups : []).entries()) {
      for (const index of ((entry as { hooks?: unknown[] })?.hooks ?? []).keys()) {
        const record = state[`${hooksPath}:${snake}:${group}:${index}`];
        if (!record?.trusted_hash || record.enabled === false) { return 'hooks-untrusted'; }
      }
    }
  }
  return 'trusted';
}

export type PiTrustStatus = 'trusted' | 'declined' | 'ask' | 'unknown';

/**
 * What Pi would decide for this folder when a session opens: the closest saved
 * decision in `trust.json` for the folder or a parent, else `defaultProjectTrust`
 * in `settings.json`, whose default is to ask. Pi's own order; an extension or
 * `--approve` can still override it at launch. Reads those two files and starts nothing.
 */
export function piTrustStatus(root: string, env: Record<string, string | undefined> = process.env, home: string = homedir()): PiTrustStatus {
  const agentDir = env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR.trim() !== '' ? env.PI_CODING_AGENT_DIR : join(home, '.pi', 'agent');
  const readJson = (file: string): Record<string, unknown> | null => {
    try { return JSON.parse(readFileSync(join(agentDir, file), 'utf8')) as Record<string, unknown>; }
    catch { return null; }
  };
  const decisions = readJson('trust.json') ?? {};
  let canonical = resolve(root);
  try { canonical = realpathSync(canonical); }
  catch { /* keep the resolved path */ }
  for (let directory = canonical; ; directory = dirname(directory)) {
    const decision = decisions[directory];
    if (decision === true) { return 'trusted'; }
    if (decision === false) { return 'declined'; }
    if (dirname(directory) === directory) { break; }
  }
  const settings = readJson('settings.json');
  if (settings === null) { return existsSync(agentDir) ? 'ask' : 'unknown'; }
  if (settings.defaultProjectTrust === 'always') { return 'trusted'; }
  if (settings.defaultProjectTrust === 'never') { return 'declined'; }
  return 'ask';
}

export type AntigravityTrustStatus = 'trusted' | 'untrusted' | 'unknown';

/**
 * Whether Antigravity would load this folder's project MCP and hooks: the
 * folder or a parent is listed in `trustedWorkspaces` of
 * `~/.gemini/antigravity-cli/settings.json` (antigravity.google/docs,
 * 2026-12-18; the file's exact shape is UNVERIFIED against a live Antigravity,
 * so anything unreadable is `unknown`, never `untrusted`). Read only; starts
 * nothing.
 */
export function antigravityTrustStatus(root: string, home: string = homedir()): AntigravityTrustStatus {
  let settings: Record<string, unknown>;
  try { settings = JSON.parse(readFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')) as Record<string, unknown>; }
  catch { return 'unknown'; }
  const workspaces = settings.trustedWorkspaces;
  if (!Array.isArray(workspaces)) { return 'unknown'; }
  let canonical = resolve(root);
  try { canonical = realpathSync(canonical); }
  catch { /* keep the resolved path */ }
  const trusted = workspaces.filter((workspace): workspace is string => typeof workspace === 'string').map(workspace => resolve(workspace));
  for (let directory = canonical; ; directory = dirname(directory)) {
    if (trusted.includes(directory)) { return 'trusted'; }
    if (dirname(directory) === directory) { break; }
  }
  return 'untrusted';
}

function antigravityTrustRow(status: AntigravityTrustStatus): string {
  if (status === 'trusted') { return tui.statusIcon('ok'); }
  const why = {
    untrusted: 'workspace not trusted: Antigravity loads no project MCP or hooks; trust it when `agy` asks on first run',
    unknown: 'Antigravity has no readable settings on this machine yet',
  }[status];
  return `${tui.statusIcon('warn')} ${why}`;
}

export type CopilotTrustStatus = 'trusted' | 'untrusted' | 'unknown';

/**
 * Whether Copilot CLI would load this folder's project MCP and hooks: the
 * folder or a parent is listed in `trustedFolders` of `~/.copilot/config.json`
 * (docs.github.com, 2026-12-18; the file's exact shape is UNVERIFIED against a
 * live Copilot, so anything unreadable is `unknown`, never `untrusted`).
 * Read only; starts nothing.
 */
export function copilotTrustStatus(root: string, home: string = homedir()): CopilotTrustStatus {
  let config: Record<string, unknown>;
  try { config = JSON.parse(readFileSync(join(home, '.copilot', 'config.json'), 'utf8')) as Record<string, unknown>; }
  catch { return 'unknown'; }
  const folders = config.trustedFolders;
  if (!Array.isArray(folders)) { return 'unknown'; }
  let canonical = resolve(root);
  try { canonical = realpathSync(canonical); }
  catch { /* keep the resolved path */ }
  const trusted = folders.filter((folder): folder is string => typeof folder === 'string').map(folder => resolve(folder));
  for (let directory = canonical; ; directory = dirname(directory)) {
    if (trusted.includes(directory)) { return 'trusted'; }
    if (dirname(directory) === directory) { break; }
  }
  return 'untrusted';
}

function copilotTrustRow(status: CopilotTrustStatus): string {
  if (status === 'trusted') { return tui.statusIcon('ok'); }
  const why = {
    untrusted: 'folder not trusted: Copilot loads no project MCP or hooks; trust it when Copilot asks on first run',
    unknown: 'Copilot has no readable config on this machine yet',
  }[status];
  return `${tui.statusIcon('warn')} ${why}`;
}

function codexTrustRow(status: CodexTrustStatus): string {
  if (status === 'trusted') { return tui.statusIcon('ok'); }
  const why = {
    'project-untrusted': 'project not trusted: Codex loads no project config or hooks; trust it when Codex asks on start',
    'hooks-untrusted': 'hooks not reviewed: `codex exec` skips them silently; run `codex` here and pick "Trust all and continue"',
    'unknown': 'Codex has no config on this machine yet',
  }[status];
  return `${tui.statusIcon('warn')} ${why}`;
}

function piTrustRow(status: PiTrustStatus): string {
  if (status === 'trusted') { return tui.statusIcon('ok'); }
  const why = {
    declined: 'declined: Pi loads AGENTS.md here and nothing else',
    ask: 'not decided: print and RPC modes skip the project\'s resources; run /trust inside Pi',
    unknown: 'Pi has no config on this machine yet',
  }[status];
  return `${tui.statusIcon('warn')} ${why}`;
}

// ----------------------------------------------------------------------------
// Preflight (blocker-only gate for `bun setup`)
// ----------------------------------------------------------------------------

/**
 * Run the generator's `--check` and shape it for the report.
 *
 * Wrapped in a try so a broken config can never take the whole doctor down: the
 * doctor's job is to TELL you what is wrong, and a doctor that crashes on the
 * thing it was meant to diagnose is useless. A throw becomes one blocking
 * finding naming the module, not a stack trace.
 */
export interface ProjectSchemaDiagnostic {
  /** Key paths the schema declares and this project lacks, grouped by block. */
  gaps: Array<{ block: string, paths: string[], wholeBlock: boolean }>
  /** Blocks silenced through `updater.schema_exempt`. */
  exempt: string[]
  /**
   * Methodology values this project changed from upstream's default, one
   * `<path>: yours <x>, upstream default <y>` line each. Listed, never a failure.
   */
  changed_defaults: string[]
  /** Set when nothing could be compared: a parse failure, or no schema on disk. */
  note: string | null
  /**
   * True when `.agents/project.yaml` is the boilerplate maintainers' own copy
   * in a repo that is not the boilerplate (GitHub "Use this template"). A
   * warning, never a failure: `bun run agents:setup` is the fix.
   */
  copied_template: boolean
}

function gitOrigin(): string | null {
  try {
    return execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  }
  catch { return null; }
}

/**
 * Same try-wrapping as the harness-env diagnostic, for the same reason: a
 * doctor that crashes on the thing it was meant to diagnose is useless.
 */
function projectSchemaDiagnostic(): ProjectSchemaDiagnostic {
  const sourcePath = join(REPO_ROOT, SCHEMA_SOURCE);
  const schemaPath = join(REPO_ROOT, SCHEMA_FILE);
  if (!existsSync(sourcePath)) { return { gaps: [], exempt: [], changed_defaults: [], note: `${SCHEMA_SOURCE} not found`, copied_template: false }; }
  const sourceText = readFileSync(sourcePath, 'utf8');
  const copied_template = classifyProjectYaml(sourceText, gitOrigin()) === 'copied-template';
  if (!existsSync(schemaPath)) { return { gaps: [], exempt: [], changed_defaults: [], note: `${SCHEMA_FILE} not found — run \`bun sync\` to receive it`, copied_template }; }
  try {
    const schemaText = readFileSync(schemaPath, 'utf8');
    const delta = projectDelta(sourceText, schemaText);
    const changed_defaults = changedDefaults(sourceText, schemaText).changed.map(describeChangedDefault);
    return { gaps: delta.gaps, exempt: delta.exempt, changed_defaults, note: delta.error, copied_template };
  }
  catch (err) {
    return { gaps: [], exempt: [], changed_defaults: [], note: `the schema comparison threw: ${(err as Error).message}`, copied_template };
  }
}

function harnessEnvDiagnostic(): HarnessEnvDiagnostic {
  try {
    const result = checkHarnessEnv(REPO_ROOT);
    return {
      ok: result.ok,
      summary: result.summary,
      allowlist: result.allowlist.all,
      findings: result.findings,
    };
  }
  catch (err) {
    return {
      ok: false,
      summary: 'the harness-env check could not run',
      allowlist: [],
      findings: [{
        surface: 'claude',
        kind: 'check-failed',
        names: [],
        detail: `harness-env check threw: ${(err as Error).message}`,
        blocking: true,
      }],
    };
  }
}

/**
 * Runs `bunx varlock load --agent` at the repo root. `--agent` is the mode
 * built for exactly this consumer: JSON, sensitive values redacted. Stdout is
 * parsed for the item COUNT and discarded; the redacted stderr lines are kept
 * as the diagnosis when the load fails. Skipped when the schema or the pinned
 * devDependency is absent, so a repo synced to this doctor but not to this
 * package.json is not told its env is broken.
 */
// The SGR escape (`ESC [ ... m`) built from its code point: a literal control
// character in a regex trips `no-control-regex`, and that rule is right that a
// reader cannot see it.
const ANSI_SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function envSchemaDiagnostic(): EnvSchemaDiagnostic {
  const schemaPresent = existsSync(join(REPO_ROOT, PROJECT_SCHEMA_FILE)) && existsSync(join(REPO_ROOT, CORE_SCHEMA_FILE));
  const devDep = existsSync(join(REPO_ROOT, 'node_modules', 'varlock', 'package.json'));

  let binary: EnvSchemaDiagnostic['binary'] = 'missing';
  let binaryVersion: string | null = null;
  // `bun run setup:doctor` prepends node_modules/.bin to PATH, so a bare probe
  // would find the devDependency's shim and call it "standalone". The question
  // is what a harness-spawned MCP server finds, and that PATH has no
  // node_modules/.bin in it, so strip every such segment before probing.
  const pathSep = process.platform === 'win32' ? ';' : ':';
  const binMarker = join('node_modules', '.bin');
  const harnessPath = (process.env.PATH ?? '').split(pathSep).filter(seg => !seg.includes(binMarker)).join(pathSep);
  // A global npm/bun install on Windows is a `varlock.cmd` shim, which a
  // shell-less spawn does not resolve without the extension. Documented path,
  // not measured on Windows.
  const candidates = process.platform === 'win32' ? ['varlock', 'varlock.cmd'] : ['varlock'];
  for (const name of candidates) {
    const probe = spawnSync(name, ['--version'], { encoding: 'utf8', env: { ...process.env, PATH: harnessPath }, stdio: ['ignore', 'pipe', 'pipe'] });
    if (!probe.error && probe.status === 0) {
      binary = 'standalone';
      binaryVersion = (probe.stdout ?? '').trim() || null;
      break;
    }
  }
  if (binary === 'missing' && devDep) {
    binary = 'devDependency';
    try {
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'node_modules', 'varlock', 'package.json'), 'utf8')) as { version?: string };
      binaryVersion = pkg.version ?? null;
    }
    catch {
      binaryVersion = null;
    }
  }

  const base: EnvSchemaDiagnostic = { schema_present: schemaPresent, binary, binary_version: binaryVersion, validation: 'skipped', items: 0, errors: [] };
  if (!schemaPresent || !devDep) { return base; }

  // A retired key still in `.env` is no longer declared, and an undeclared
  // EMPTY key fails varlock: neutralize them so this verdict is about the
  // declared items. The cleanup itself is offered before the report
  // (`offerRetiredEnvCleanup`) and repeated in the warnings when declined.
  const retiredInFile = existsSync(ENV_PATH) ? retiredEnvKeysIn(readFileSync(ENV_PATH, 'utf8')) : [];
  const run = spawnSync('bunx', ['varlock', 'load', '--agent'], {
    cwd: REPO_ROOT,
    env: neutralizeRetiredKeys(process.env, retiredInFile),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (run.error) {
    return { ...base, validation: 'invalid', errors: [`could not run bunx varlock: ${run.error.message}`] };
  }
  if (run.status !== 0) {
    const lines = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
      .split(/\r?\n/)
      // Strip ANSI so the JSON report stays readable; varlock has already redacted values.
      .map(l => l.replace(ANSI_SGR, '').trim())
      .filter(l => l !== '' && !l.startsWith('💥') && !l.startsWith('🚨'));
    return { ...base, validation: 'invalid', errors: lines.slice(0, 20) };
  }
  let items = 0;
  try {
    items = Object.keys(JSON.parse(run.stdout) as Record<string, unknown>).filter(name => !retiredInFile.includes(name)).length;
  }
  catch {
    // A non-JSON success is still a success; the count is informational.
  }
  return { ...base, validation: 'ok', items };
}

/**
 * `--preflight`: an alias of the setup gate (`cli/preflight.ts --for setup
 * --gate`, node:* only), kept for the scripts and docs that still call it.
 * `bun setup` calls the gate directly: this file statically imports modules
 * that need `node_modules`, so on a fresh clone it cannot load before
 * `bun install` (analysis §8 #3).
 */
async function runPreflight(): Promise<never> {
  const { runSetupGate } = await import('./preflight.ts');
  const env = process.env;
  const lang = (env.LC_ALL || env.LC_MESSAGES || env.LANG || '').toLowerCase().startsWith('en') ? 'en' : 'es';
  process.exit(await runSetupGate({ cwd: REPO_ROOT, lang }));
}

// ----------------------------------------------------------------------------
// Main check
// ----------------------------------------------------------------------------

/**
 * `git ls-remote` is one round trip and no clone, but it still talks to the
 * network inside a command people run to diagnose a broken setup. Cap it, and
 * treat every failure as `unknown`.
 */
export type OrchestratorState = 'not-configured' | 'not-installed' | 'unreachable' | 'ready';

/**
 * The orchestrator CLI the project names (`orchestration.orchestrator_cli`), or
 * null when it names none. On Linux outside an Orca terminal a bare `orca` is the
 * GNOME screen reader, so the Orca CLI is probed as `orca-ide` there (the same
 * rule as the agent-orchestration gate).
 */
export function orchestratorCli(yamlText: string, platform: string, env: Record<string, string | undefined>): string | null {
  const m = yamlText.match(/^[ \t]+orchestrator_cli:[ \t]*['"]?([^\s'"#]*)/m);
  const cli = m?.[1] ?? '';
  if (cli === '') { return null; }
  if (cli === 'orca' && platform === 'linux' && !env.ORCA_TERMINAL_HANDLE && !env.ORCA_APP_VERSION) { return 'orca-ide'; }
  return cli;
}

/** The agent-orchestration gate: the binary, then `status --json` with the NESTED `result.runtime.reachable`. */
export function userSkillInstalled(home: string, slug: string, exists: (path: string) => boolean = existsSync): boolean {
  return [join(home, '.agents', 'skills', slug, 'SKILL.md'), join(home, '.claude', 'skills', slug, 'SKILL.md')].some(exists);
}

export function jqInstalled(spawn: typeof spawnSync = spawnSync): boolean {
  const probe = spawn('jq', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return !probe.error && probe.status === 0;
}

export function jqWarning(installed: boolean, platform: string): PendingAction | null {
  if (installed) { return null; }
  const target = hintText(installHint('jq', { platform, has: bin => spawnSync(platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore' }).status === 0 }));
  return { type: 'shell_command', target, hint: 'Only for the JSON pipelines of the /acli skill (acli ... --json | jq); missing jq never blocks.' };
}

export function orchestratorState(cli: string | null, spawn: typeof spawnSync = spawnSync): OrchestratorState {
  if (cli === null) { return 'not-configured'; }
  const r = spawn(cli, ['status', '--json'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') { return 'not-installed'; }
  try {
    const parsed = JSON.parse(String(r.stdout ?? '')) as { result?: { runtime?: { reachable?: unknown } } };
    return parsed.result?.runtime?.reachable === true ? 'ready' : 'unreachable';
  }
  catch { return 'unreachable'; }
}

export type GitRunner = (args: string[]) => { ok: boolean, stdout: string };

export function readOnlyGit(args: string[], env: Record<string, string | undefined> = process.env): { ok: boolean, stdout: string } {
  const clean: Record<string, string | undefined> = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
  clean.GIT_TERMINAL_PROMPT = '0';
  try {
    const stdout = execFileSync('git', ['--no-optional-locks', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      env: clean as NodeJS.ProcessEnv,
    });
    return { ok: true, stdout };
  }
  catch {
    return { ok: false, stdout: '' };
  }
}

export function oneLsRemotePerSource(git: GitRunner): GitRunner {
  const seen = new Map<string, ReturnType<GitRunner>>();
  return (args) => {
    if (args[0] !== 'ls-remote') { return git(args); }
    const key = args.join(' ');
    const result = seen.get(key) ?? git(args);
    seen.set(key, result);
    return result;
  };
}

/**
 * The verdict for one T3 skill. Ignorance never reads as `current`: a skill
 * that is absent, was installed before the baseline existed, or whose remote
 * could not be reached each get their own state.
 */
export function communitySkillStatus(
  installed: boolean,
  recordedRef: string | null,
  availableRef: string | null,
): CommunitySkillRow['status'] {
  if (!installed) { return 'not-installed'; }
  if (recordedRef === null) { return 'untracked'; }
  if (availableRef === null) { return 'unknown'; }
  return availableRef === recordedRef ? 'current' : 'outdated';
}

/**
 * Loaded lazily: `cli/install.ts` pulls third-party prompt dependencies, and
 * `--preflight` must keep loading node built-ins only (it runs before
 * `bun install`). `runDoctor` is never reached in preflight mode.
 */
async function readInstallRefs(): Promise<InstallRefs> {
  try {
    const raw = await readFile(join(REPO_ROOT, '.template', 'installer.state.json'), 'utf8');
    return (JSON.parse(raw) as { communitySkillRefs?: InstallRefs }).communitySkillRefs ?? {};
  }
  catch {
    // No installer state (fresh clone, or an install predating the baseline):
    // every row reads `untracked`, which is the truthful answer.
    return {};
  }
}

async function collectCommunitySkills(git: GitRunner, recorded: InstallRefs): Promise<CommunitySkillRow[]> {
  const { PROJECT_LEVEL_SKILLS, remoteHeadRef } = await import('./install.ts');

  const rows: CommunitySkillRow[] = [];
  for (const item of PROJECT_LEVEL_SKILLS) {
    const slug = item.skill && item.skill !== '*' ? item.skill : item.package.split('/').slice(-1)[0];
    const installed = existsSync(join(REPO_ROOT, '.agents', 'skills', slug, 'SKILL.md'));
    const recordedRef = recorded[slug]?.ref ?? null;
    const availableRef = installed && recordedRef !== null
      ? remoteHeadRef(item.package, (_binary, args) => git(args))
      : null;

    const status = communitySkillStatus(installed, recordedRef, availableRef);

    rows.push({ slug, package: item.package, installed, recorded_ref: recordedRef, available_ref: availableRef, status });
  }
  return rows;
}

type InstallRefs = Record<string, { ref?: string | null } | undefined>;

export interface SkillDriftRow {
  skill: string
  scope: SkillScope
  source: string | null
  state: 'dev-link' | 'matches' | 'source-moved' | 'modified' | 'not-installed' | 'unknown' | 'no-source'
  detail: string
}

export interface SkillDriftOptions {
  root: string
  home: string
  env: Record<string, string | undefined>
  global: ReadonlyArray<DeclaredSkill>
  project: ReadonlyArray<DeclaredSkill>
  installRefs: InstallRefs
  git: GitRunner
  bunx: BunxRunner
}

interface SkillsLock {
  path: string
  skills: Record<string, { source?: string, commit?: string } | undefined>
  readable: boolean
}

function readSkillsLock(path: string): SkillsLock {
  if (!existsSync(path)) { return { path, skills: {}, readable: true }; }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { skills?: SkillsLock['skills'] };
    return { path, skills: parsed.skills ?? {}, readable: true };
  }
  catch { return { path, skills: {}, readable: false }; }
}

// Mirrors `sanitizeName` of the skills CLI 1.9.1: the folder name it derives from a skill name.
function sanitizeSkillName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 255) || 'unnamed-skill';
}

function describeDevLink(path: string, git: GitRunner): string {
  let target: string;
  try { target = realpathSync(path); }
  catch { return `${path} -> ${readlinkSync(path)} (target missing)`; }
  const head = git(['-C', target, 'rev-parse', '--abbrev-ref', 'HEAD']);
  if (!head.ok) { return `${path} -> ${target} (not a git checkout, or no commit yet)`; }
  const branch = head.stdout.trim() === 'HEAD' ? 'detached HEAD' : `branch ${head.stdout.trim()}`;
  const ahead = git(['-C', target, 'rev-list', '--count', '@{upstream}..HEAD']);
  return `${path} -> ${target} (${branch}, ${ahead.ok ? `${ahead.stdout.trim()} unpushed commit(s)` : 'no upstream, unpushed commits unknown'})`;
}

async function modifiedProjectSkills(root: string, bunx: BunxRunner): Promise<Set<string> | null> {
  try {
    const ls = await bunx(['skills', 'ls', '--json'], root, 30_000);
    if (ls.code !== 0) { return null; }
    return new Set(parseListJson(ls.stdout).filter(row => row.status === 'modified').map(row => row.name));
  }
  catch { return null; }
}

export async function skillDrift(o: SkillDriftOptions): Promise<SkillDriftRow[]> {
  const { remoteHeadRef } = await import('./install.ts');
  const short = (ref: string): string => ref.slice(0, 8);
  const globalLock = readSkillsLock(o.env.XDG_STATE_HOME
    ? join(o.env.XDG_STATE_HOME, 'skills', '.skill-lock.json')
    : join(o.home, '.agents', '.skill-lock.json'));
  const scopes = [
    { scope: 'global' as const, declared: o.global, base: o.home, lock: globalLock },
    { scope: 'project' as const, declared: o.project, base: o.root, lock: readSkillsLock(join(o.root, 'skills-lock.json')) },
  ];
  const rows: SkillDriftRow[] = [];
  let modified: Set<string> | null | undefined;

  for (const { scope, declared, base, lock } of scopes) {
    const dirs = Object.values(skillsDirs(scope, base, o.env));
    for (const item of declared) {
      const named = item.skill && item.skill !== '*'
        ? [item.skill]
        : Object.keys(lock.skills).filter(name => normalizeSource(lock.skills[name]?.source ?? '') === normalizeSource(item.package));
      if (named.length === 0) { rows.push({ skill: item.package, scope, source: item.package, state: 'unknown', detail: 'whole-package entry with no skill of it in the lock' }); }
      for (const skill of named) {
        const row = (state: SkillDriftRow['state'], detail: string): number => rows.push({ skill, scope, source: item.package, state, detail });
        const links = devLinkedDestinations(skill, scope, base, o.env);
        if (links.length > 0) { row('dev-link', links.map(path => describeDevLink(path, o.git)).join('; ')); continue; }
        if (!dirs.some(dir => existsSync(join(dir, skill, 'SKILL.md')))) { row('not-installed', 'declared, no installed copy'); continue; }

        const entry = lock.skills[skill];
        const recorded = entry?.commit ?? (scope === 'project' ? o.installRefs[skill]?.ref : null) ?? null;
        const verdict = ((): [SkillDriftRow['state'], string] => {
          if (!lock.readable) { return ['unknown', `lock file unreadable: ${lock.path}`]; }
          if (entry?.source && normalizeSource(entry.source) !== normalizeSource(item.package)) { return ['unknown', `installed from ${entry.source}, not the declared source`]; }
          if (recorded === null) { return ['unknown', entry ? 'the lock entry records no commit' : 'no lock entry, so no commit recorded at install']; }
          const head = remoteHeadRef(item.package, (_binary, args) => o.git(args));
          if (head === null) { return ['unknown', `source unreachable, remote HEAD not read (installed ${short(recorded)})`]; }
          return head === recorded
            ? ['matches', `installed from the current source HEAD (${short(recorded)})`]
            : ['source-moved', `the source repo moved since install (${short(recorded)} -> ${short(head)}), not necessarily this skill's folder`];
        })();
        if (scope === 'global') { row(...verdict); continue; }
        if (modified === undefined) { modified = await modifiedProjectSkills(o.root, o.bunx); }
        if (modified?.has(skill)) { row('modified', `edited since install (skills ls); ${verdict[1]}`); }
        else { row(verdict[0], modified === null ? `${verdict[1]}; local edits not checked` : verdict[1]); }
      }
    }
  }

  if (!globalLock.readable) {
    rows.push({ skill: '(undeclared skills)', scope: 'global', source: null, state: 'unknown', detail: `not listed, lock file unreadable: ${globalLock.path}` });
    return rows;
  }
  const seen = new Set([...o.global, ...o.project].flatMap(item => item.skill ?? []).concat(Object.keys(globalLock.skills)).map(sanitizeSkillName));
  for (const dir of Object.values(skillsDirs('global', o.home, o.env))) {
    let names: string[] = [];
    try { names = readdirSync(dir).sort(); }
    catch { continue; }
    for (const skill of names) {
      const key = sanitizeSkillName(skill);
      if (seen.has(key) || !existsSync(join(dir, skill, 'SKILL.md'))) { continue; }
      seen.add(key);
      rows.push({ skill, scope: 'global', source: null, state: 'no-source', detail: join(dir, skill) });
    }
  }
  return rows;
}

async function collectSkillDrift(git: GitRunner, installRefs: InstallRefs): Promise<SkillDriftRow[]> {
  try {
    const { PROJECT_LEVEL_SKILLS, USER_LEVEL_SKILLS } = await import('./install.ts');
    return await skillDrift({
      root: REPO_ROOT,
      home: homedir(),
      env: process.env,
      global: USER_LEVEL_SKILLS,
      project: PROJECT_LEVEL_SKILLS,
      installRefs,
      git,
      bunx: defaultRunner,
    });
  }
  catch (err) {
    return [{ skill: '(all)', scope: 'global', source: null, state: 'unknown', detail: `drift check failed: ${(err as Error).message}` }];
  }
}

export async function runDoctor(): Promise<DoctorReport> {
  const git = oneLsRemotePerSource(readOnlyGit);
  const installRefs = await readInstallRefs();
  const agentCompatibility = diagnoseAgentCompatibility(REPO_ROOT);
  const report: DoctorReport = {
    status: 'ok',
    repo_root: REPO_ROOT,
    platform: process.platform,
    shell: process.env.SHELL ?? '',
    is_tty: Boolean(process.stdin.isTTY),
    env_file_exists: existsSync(ENV_PATH),
    env_vars: {},
    env_var_scopes: [],
    atlassian_host: { status: 'missing' },
    issue_tracker: { value: null, tracker: 'jira', recognized: true, note: null },
    mcp_json_exists: existsSync(MCP_PATH),
    opencode_jsonc_exists: existsSync(OPENCODE_PATH),
    agent_compatibility: agentCompatibility,
    deps_installed: existsSync(NODE_MODULES_VARLOCK),
    git_hooks_installed: existsSync(join(REPO_ROOT, '.husky', '_')),
    worktree_of: ((): string | null => {
      const roots = checkoutRoots(REPO_ROOT);
      return roots?.linked === true ? roots.primaryRoot : null;
    })(),
    playwright_browsers: playwrightBrowsersInstalled(),
    community_skills: await collectCommunitySkills(git, installRefs),
    skill_drift: await collectSkillDrift(git, installRefs),
    harness_env: harnessEnvDiagnostic(),
    project_schema: projectSchemaDiagnostic(),
    env_schema: envSchemaDiagnostic(),
    upstream_update: { behind: commitsBehind(REPO_ROOT) },
    harness_level_mcps: harnessLevelMcpReport(),
    evidence_builder: ((): { ready: boolean, detail: string | null } => {
      const detail = pythonPreflight();
      return { ready: detail === null, detail };
    })(),
    orchestrator: ((): { cli: string | null, state: OrchestratorState } => {
      const yamlPath = join(REPO_ROOT, '.agents', 'project.yaml');
      const cli = orchestratorCli(existsSync(yamlPath) ? readFileSync(yamlPath, 'utf8') : '', process.platform, process.env);
      return { cli, state: orchestratorState(cli) };
    })(),
    orchestration_skill_installed: userSkillInstalled(homedir(), 'agent-orchestration'),
    jq_installed: jqInstalled(),
    pending_actions: [],
    warnings: [],
  };

  const setup = checkoutSetupActions({
    linked: report.worktree_of !== null,
    envFile: report.env_file_exists,
    deps: report.deps_installed,
    gitHooks: report.git_hooks_installed,
  });
  report.pending_actions.push(...setup.actions);

  // .env presence
  if (!report.env_file_exists && !setup.replaces.envFile) {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'cp .env.example .env',
      hint: 'Create .env from the template; then fill in the vars below.',
    });
  }

  // env vars — manifest-driven (D1), classified by scope (ADR-0005). Every
  // `.env`-routed var is a row with its scope, gate and consumer. Only
  // `missing-required` (a core var with no gate, no default) can block, and no
  // manifest entry reaches it today; a core var whose switch is on becomes a
  // WARNING; a project or tooling var is informational. DBHUB_* rows are
  // included: they are project examples like any other, and hiding them made a
  // dbhub that would not connect look like a database problem.
  const envValues = report.env_file_exists
    ? parseEnvFile(await readFile(ENV_PATH, 'utf8'))
    : {};
  const projectYamlPath = join(REPO_ROOT, '.agents', 'project.yaml');
  const reading = issueTrackerOf(existsSync(projectYamlPath) ? readFileSync(projectYamlPath, 'utf8') : '');
  const onJira = reading.tracker === 'jira';
  report.issue_tracker = {
    value: reading.raw,
    tracker: reading.tracker,
    recognized: reading.recognized,
    note: reading.recognized ? null : `\`${reading.raw}\` is not one of ${ISSUE_TRACKERS.join(' | ')}, so the Jira path stays on. ${/github/i.test(reading.raw ?? '') ? 'Did you mean github? ' : ''}Write jira to keep it, or github / none to switch.`,
  };
  let atlassianHostSet = false;
  try { atlassianHostSet = resolveAtlassianInstance().baseUrl.length > 0; }
  catch { atlassianHostSet = false; }
  const gateCtx: GateContext = { env: envValues, atlassianHostSet };
  for (const spec of varsFor('local').filter(sp => onJira || !sp.name.startsWith('ATLASSIAN_'))) {
    const v = spec.name;
    const value = envValues[v];
    const isSet = value !== undefined && value.trim().length > 0;
    const verdict = envVarVerdict(spec, isSet, gateCtx);
    report.env_vars[v] = isSet ? 'set' : 'missing';
    report.env_var_scopes.push({
      name: v,
      status: isSet ? 'set' : 'missing',
      scope: spec.scope,
      feature_gate: spec.featureGate ?? null,
      gate_on: spec.featureGate === undefined ? null : gateIsOn(spec, gateCtx),
      used_by: spec.usedBy,
      verdict,
    });
    const action: PendingAction = {
      type: 'credential',
      target: v,
      hint: VAR_HINTS[v]?.hint ?? spec.obtainHint ?? spec.note,
      where: VAR_HINTS[v]?.where ?? spec.obtainHint,
    };
    if (verdict === 'missing-required') { report.pending_actions.push(action); }
    else if (verdict === 'missing-gated') {
      report.warnings.push({ ...action, hint: `${action.hint} (the ${spec.featureGate} switch is on, so the code behind it will fail by name without this)` });
    }
  }

  // Atlassian host — a yaml field, NOT an env var. Checking `process.env` here
  // would be worse than useless: the variable's absence is the desired state,
  // and its PRESENCE is the bug (a stale copy inherited from the parent shell is
  // exactly what pointed the sync scripts and the TMS provider at a dead site).
  if (!onJira) {
    report.atlassian_host = { status: 'not-used' };
  }
  else {
    try {
      const instance = resolveAtlassianInstance();
      report.atlassian_host = { status: 'set', value: instance.baseUrl, source: instance.source };
      const warning = formatInstanceMismatchWarning(instance);
      if (warning !== null) {
        report.pending_actions.push({
          type: 'shell_command',
          target: 'unset ATLASSIAN_URL',
          hint: warning,
        });
      }
      else if (instance.source === 'env') {
        report.pending_actions.push({
          type: 'shell_command',
          target: 'bun run agents:setup',
          hint: 'Atlassian host is coming from an ATLASSIAN_URL env var, not from '
            + '.agents/project.yaml. That fallback exists for a repo that has not been set up '
            + 'yet; write the host to the yaml so it is versioned and cannot go stale.',
        });
      }
    }
    catch {
      report.atlassian_host = { status: 'missing' };
      report.pending_actions.push({
        type: 'shell_command',
        target: 'bun run agents:setup',
        hint: 'Atlassian host not set. Fill `issue_tracker.atlassian_url` in '
          + '.agents/project.yaml — it is the source of truth for every jira:sync-* script, for '
          + '`acli --site`, and for the Jira-Direct TMS provider that writes results back to '
          + 'issues. Read it back with `bun run --silent jira:url`.',
      });
    }
  }

  // Warn about legacy JIRA_* credential keys that no longer have any effect.
  // The repo collapsed all Atlassian credentials onto the ATLASSIAN_* family;
  // these names are no longer read by any consumer. acli and
  // scripts/sync-jira-*.ts read ATLASSIAN_* directly; the Atlassian MCP server
  // is opt-in via .agents/skills/agentic-qa-core/references/mcp-atlassian-optin.md.
  const LEGACY_JIRA_CRED_KEYS = ['JIRA_URL', 'JIRA_USER', 'JIRA_API_TOKEN', 'JIRA_BASE_URL', 'JIRA_EMAIL'] as const;
  const legacyPresent = LEGACY_JIRA_CRED_KEYS.filter(
    k => envValues[k] !== undefined && envValues[k].trim().length > 0,
  );
  if (legacyPresent.length > 0) {
    tui.log.warn(
      `Found legacy credential keys in .env that are no longer used: ${legacyPresent.join(', ')}.\n`
      + '       Atlassian credentials now come from ATLASSIAN_EMAIL / ATLASSIAN_API_TOKEN; the site\n'
      + '       host lives in .agents/project.yaml -> issue_tracker.atlassian_url.\n'
      + '       Move any unique value into the ATLASSIAN_* counterpart and delete the legacy line.',
    );
  }
  // Keys the manifest retired (web search / Postman moved to harness level, the
  // resend CLI logs in on its own, the legacy API token). The schema no longer
  // declares them; an interactive run already offered to delete the lines
  // (`offerRetiredEnvCleanup`), so what is left here was declined or never
  // asked (non-interactive, --json).
  const retiredPresent = RETIRED_KEYS.filter(k => envValues[k.name] !== undefined).map(k => k.name);
  if (retiredPresent.length > 0) {
    report.warnings.push({
      type: 'shell_command',
      target: `delete from .env: ${retiredPresent.join(', ')}`,
      hint: 'Nothing in the repo reads these any more. Web search and Postman are MCP servers you connect at harness level (see the doctor section below); the resend CLI keeps its own login; the curl token lives in .auth/tokens.env. The schema no longer declares them, so an EMPTY one fails a bare `bunx varlock load`: delete the lines, or run `bun run setup:doctor` in a terminal and accept the cleanup.',
    });
  }

  // OpenAPI spec source: a missing file or a dead URL kills the OpenAPI MCP
  // before its handshake, on every host, with no message of its own.
  const openApiSpec = await probeOpenApiSpec(envValues.OPENAPI_SPEC_PATH, REPO_ROOT);
  if (openApiSpec !== null) { report.warnings.push(openApiSpec); }

  // Context maps: a delivered skill whose map was never generated.
  // Informational (a warning, never a pending action): its generator writes it,
  // and the old `.context/` markdown it replaces is kept as input.
  for (const status of contextMapStatuses(REPO_ROOT)) {
    const advice = contextMapAdvice(status);
    if (advice === null) { continue; }
    report.warnings.push({
      type: 'shell_command',
      target: status.skill.generator,
      hint: advice.replace(/`/g, ''),
    });
  }

  // Jira manifest baseline - is this project's `work_types:` set behind upstream's?
  // `jira:sync-workflows` catalogs ONLY what `.agents/jira-required.yaml` declares, so a
  // manifest missing a work type upstream has added regenerates a truncated
  // `jira-workflows.json`, exits 0, and drops every transition on that type into the
  // unmapped-status fallback for good.
  //
  // WARN-ONLY and never a pending_action: a project may legitimately not use a work type.
  // Shelled out rather than imported because `cli/` is import-closed and may not reach into
  // `scripts/` (AGENTS.md 4.5); the baseline lives in
  // `scripts/lib/jira-required-baseline.ts` so it travels as ordinary synced code.
  if (existsSync(join(process.cwd(), '.agents', 'jira-required.yaml'))) {
    const baseline = tryRun('bun', ['run', '--silent', 'jira:baseline', '--json']);
    if (baseline.ok) {
      try {
        const parsed = JSON.parse(baseline.stdout) as { missingLocally?: string[] };
        const missing = parsed.missingLocally ?? [];
        if (missing.length > 0) {
          tui.log.warn(
            `.agents/jira-required.yaml is behind the upstream baseline: ${missing.join(', ')}.\n`
            + '       jira:sync-workflows catalogs only the work types the manifest declares, so\n'
            + '       transitions on those resolve through the unmapped-status fallback.\n'
            + '       Not an error if this project does not use them. Detail: `bun run jira:baseline`.',
          );
        }
      }
      catch {
        // Malformed output is not a doctor failure. The standalone command reports it.
      }
    }
  }

  // node_modules / varlock
  if (!report.deps_installed && !setup.replaces.deps) {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'bun install',
      hint: 'Install project dependencies including varlock (needed by the MCP .env loader and the test scripts).',
    });
  }

  // playwright browsers
  if (!report.playwright_browsers) {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'bun run pw:install',
      hint: 'Install Playwright Chromium binary used by /playwright-cli + E2E tests.',
    });
  }

  // The evidence builder's interpreter: optional, only /evidence-artifact uses it.
  if (!report.evidence_builder.ready) {
    report.warnings.push({
      type: 'shell_command',
      target: PILLOW_INSTALL,
      hint: `Only for the evidence pages (/evidence-artifact): ${report.evidence_builder.detail}.`,
    });
  }

  const jqMissing = jqWarning(report.jq_installed, process.platform);
  if (jqMissing !== null) { report.warnings.push(jqMissing); }

  // The TMS modality is ONE answer: `testing.tms_cli` in the yaml and TMS_PROVIDER / AUTO_SYNC in `.env` must agree.
  if (existsSync(projectYamlPath)) {
    for (const problem of tmsContradictions(readTmsCli(readFileSync(projectYamlPath, 'utf8')), { ...envValues, TMS_PROVIDER: envValues.TMS_PROVIDER ?? process.env.TMS_PROVIDER, AUTO_SYNC: envValues.AUTO_SYNC ?? process.env.AUTO_SYNC })) {
      report.warnings.push({ type: 'shell_command', target: 'bun setup', hint: `${problem}. Run bun setup to answer the TMS question once; it writes both.` });
    }
  }

  // .mcp.json / opencode.jsonc presence, only for a harness in use: a project
  // that dropped one deleted its config on purpose (ADR-0012).
  const harnessInUse = (harness: Harness): boolean => agentCompatibility.harnesses.includes(harness);
  if (!report.mcp_json_exists && harnessInUse('claude')) {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'git restore .mcp.json',
      hint: '.mcp.json is missing. Restore from git — it is the committed Claude Code config.',
    });
  }
  if (!report.opencode_jsonc_exists && harnessInUse('opencode')) {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'git restore opencode.jsonc',
      hint: 'opencode.jsonc is missing. Restore from git — it is the committed OpenCode config.',
    });
  }

  if (!report.harness_env.ok && !setup.replaces.harnessEnv) {
    const blocking = report.harness_env.findings.filter(f => f.blocking);
    report.pending_actions.push({
      type: 'shell_command',
      target: 'bun run harness:env',
      hint: 'A plaintext copy of an MCP credential is still on disk, readable by any agent, '
        + 'although every MCP server now reads .env through the .env loader. The command deletes a copy '
        + `.env reproduces and backs up the rest, naming them: ${
          blocking.map(f => `${f.kind} (${f.names.join(', ')})`).join('; ')}`,
      where: `${CLAUDE_LOCAL_SETTINGS} + ${OPENCODE_SECRET_DIR}/`,
    });
  }

  // The env schema verdict. Only an INVALID load is an action: a missing
  // standalone binary is reported in its section and never required: the MCP
  // `.env` loader runs `bunx -p varlock@<pin>`.
  if (report.env_schema.validation === 'invalid') {
    report.pending_actions.push({
      type: 'shell_command',
      target: 'bunx varlock load',
      hint: 'Your .env does not satisfy the committed env schema (.env.schema + .env.core.schema). '
        + 'The command prints what is missing with sensitive values redacted; fill .env and re-run doctor.',
      where: report.env_schema.errors[0],
    });
  }

  // A contract a project cannot satisfy by syncing (a bootstrap-only file
  // upstream improved later): a warning that names the file and the fix.
  for (const warning of agentCompatibility.warnings) {
    report.warnings.push({ type: 'shell_command', target: 'bun run agents:compat:check', hint: warning });
  }

  // Claude Code reads AGENTS.md only while no CLAUDE.md or CLAUDE.local.md sits
  // in the checkout or above it: a stray one silently drops the instructions.
  if (agentCompatibility.harnesses.includes('claude')) {
    for (const shadow of claudeMdShadows(REPO_ROOT)) {
      report.warnings.push({
        type: 'shell_command',
        target: shadow,
        hint: 'Claude Code reads this file INSTEAD of AGENTS.md (code.claude.com/docs/en/memory). Move or delete it, or import AGENTS.md from it with an `@AGENTS.md` line.',
      });
    }
  }

  if (!agentCompatibility.file_correct) {
    report.pending_actions.push({
      type: 'shell_command',
      target: missingHarnessFiles(agentCompatibility.errors).length > 0 && declaredHarnesses(REPO_ROOT).source !== 'boilerplate' ? 'bun sync' : 'bun run agents:compat',
      hint: `Repair generated compatibility artifacts, then restore any canonical/config files still reported by doctor: ${agentCompatibility.errors.join('; ')}`,
    });
  }

  if (report.pending_actions.length > 0) {
    report.status = 'needs-action';
  }
  return report;
}

// ----------------------------------------------------------------------------
// Output formatters
// ----------------------------------------------------------------------------

function printHuman(report: DoctorReport): void {
  const statusLabel = report.status === 'ok' ? 'OK' : 'needs action';

  tui.section(`Setup doctor — ${statusLabel}`);

  tui.kv([
    { k: 'Platform', v: report.platform },
    { k: 'Shell', v: report.shell || '(unset)' },
    { k: 'TTY', v: report.is_tty ? 'yes' : 'no (running non-interactive)' },
  ]);

  process.stdout.write('\n');

  // File + dep checks as a table
  const compat = report.agent_compatibility;
  const inUse = (harness: Harness): boolean => compat.harnesses.includes(harness);
  const notUsed = `${tui.statusIcon('ok')} not used`;
  const hostList = (hosts: { claude: boolean, opencode: boolean, codex: boolean, pi: boolean, antigravity: boolean, copilot: boolean }): string =>
    compat.harnesses.map(host => `${host}:${hosts[host] ? 'ok' : 'FAIL'}`).join(' ');
  const fileRow = (exists: boolean, harness: Harness): string =>
    !inUse(harness) ? notUsed : exists ? tui.statusIcon('ok') : tui.statusIcon('fail');
  const harnessCount = `${compat.harnesses.length} harness${compat.harnesses.length === 1 ? '' : 'es'}`;
  const checks: string[][] = [
    ['.env file', report.env_file_exists ? tui.statusIcon('ok') : tui.statusIcon('fail')],
    ['Harnesses in use', compat.harnesses.map(h => HARNESS_LABEL[h]).join(', ')],
    ['.mcp.json', fileRow(report.mcp_json_exists, 'claude')],
    ['opencode.jsonc', fileRow(report.opencode_jsonc_exists, 'opencode')],
    [inUse('claude') ? 'AGENTS.md (no CLAUDE.md hiding it)' : 'AGENTS.md', compat.instructions.agents_md && compat.instructions.claude_md ? tui.statusIcon('ok') : tui.statusIcon('fail')],
    [inUse('claude') ? 'Canonical .agents/skills + Claude alias' : 'Canonical .agents/skills', compat.instructions.canonical_skills && compat.instructions.claude_alias ? tui.statusIcon('ok') : tui.statusIcon('fail')],
    [`Hook adapters (${compat.harnesses.map(h => HARNESS_LABEL[h]).join('/')})`, compat.hooks.ok ? tui.statusIcon('ok') : `${tui.statusIcon('fail')} ${hostList(compat.hooks)}`],
    [`MCP parity (${compat.mcp.expected_servers} servers x ${harnessCount})`, compat.mcp.parity ? tui.statusIcon('ok') : `${tui.statusIcon('fail')} ${hostList(compat.mcp)}`],
  ];
  if (inUse('codex')) {
    checks.push(
      ['Codex repository config', compat.codex.repository_configured ? tui.statusIcon('ok') : tui.statusIcon('fail')],
      ['Codex CLI executable', compat.codex.cli_detected ? tui.statusIcon('ok') : `${tui.statusIcon('warn')} not found; Desktop remains configured`],
      ['Codex project and hook trust', codexTrustRow(compat.codex.trust_status)],
    );
  }
  else {
    checks.push(['Codex', notUsed]);
  }
  if (inUse('pi')) {
    checks.push(
      ['Pi MCP registry and adapter', compat.pi.mcp_config_exists && compat.pi.adapter_exists ? tui.statusIcon('ok') : tui.statusIcon('fail')],
      ['Pi project trust', piTrustRow(compat.pi.trust_status)],
    );
  }
  else {
    checks.push(['Pi', notUsed]);
  }
  if (inUse('antigravity')) {
    checks.push(
      ['Antigravity MCP registry and adapter', compat.antigravity.mcp_config_exists && compat.antigravity.adapter_exists ? tui.statusIcon('ok') : tui.statusIcon('fail')],
      ['Antigravity workspace trust', antigravityTrustRow(compat.antigravity.trust_status)],
    );
  }
  else {
    checks.push(['Antigravity', notUsed]);
  }
  if (inUse('copilot')) {
    checks.push(
      ['Copilot MCP registry and adapter', compat.copilot.mcp_config_exists && compat.copilot.adapter_exists ? tui.statusIcon('ok') : tui.statusIcon('fail')],
      ['Copilot folder trust', copilotTrustRow(compat.copilot.trust_status)],
    );
  }
  else {
    checks.push(['Copilot', notUsed]);
  }
  checks.push(
    ['node_modules', report.deps_installed ? tui.statusIcon('ok') : tui.statusIcon('fail')],
    ['Git hooks (.husky/_)', report.git_hooks_installed ? tui.statusIcon('ok') : `${tui.statusIcon('fail')} no hook runs`],
    ['Playwright browsers', report.playwright_browsers ? tui.statusIcon('ok') : tui.statusIcon('warn')],
  );
  // The host is shown by VALUE, not as a set/missing tick. Reading which site
  // the repo is about to write to is the entire point — a green check that says
  // "configured" is exactly what let a dead instance go unnoticed.
  const hostRow = ((): string => {
    const host = report.atlassian_host;
    if (host.status === 'not-used') { return `${tui.statusIcon('info')} not used (issue_tracker: ${report.issue_tracker.tracker})`; }
    if (host.status !== 'set') { return tui.statusIcon('fail'); }
    const fromYaml = host.source === 'project.yaml';
    const icon = tui.statusIcon(fromYaml ? 'ok' : 'warn');
    const note = fromYaml ? '' : ' (from ATLASSIAN_URL env — not versioned)';
    return `${icon} ${host.value}${note}`;
  })();
  checks.push(['Atlassian host (.agents/project.yaml)', hostRow]);
  checks.push(['Issue tracker (.agents/project.yaml)', report.issue_tracker.note !== null ? `${tui.statusIcon('warn')} ${report.issue_tracker.note}` : `${tui.statusIcon('ok')} ${report.issue_tracker.value === null ? 'jira (unset)' : report.issue_tracker.tracker}`]);
  checks.push(['Evidence builder (Python 3.9+ and Pillow)', report.evidence_builder.ready ? tui.statusIcon('ok') : `${tui.statusIcon('warn')} optional, see below`]);
  checks.push(['jq (/acli JSON pipelines)', report.jq_installed ? tui.statusIcon('ok') : `${tui.statusIcon('warn')} optional, see below`]);
  const orca = report.orchestrator;
  const orcaText: Record<OrchestratorState, string> = {
    'not-configured': 'no orchestration.orchestrator_cli in .agents/project.yaml',
    'not-installed': `${orca.cli} not installed`,
    'unreachable': `${orca.cli} installed, runtime not reachable (open the app)`,
    'ready': `${orca.cli} ready`,
  };
  checks.push(['Orca (only for /sprint-conductor)', `${tui.statusIcon(orca.state === 'ready' ? 'ok' : 'info')} ${orcaText[orca.state]}`]);
  checks.push(['agent-orchestration skill (~/.agents or ~/.claude)', report.orchestration_skill_installed ? tui.statusIcon('ok') : `${tui.statusIcon('info')} not installed: run \`bun setup --sync-skills\``]);
  if (report.worktree_of !== null) {
    checks.push(['Linked worktree of', `${tui.statusIcon('info')} ${report.worktree_of}`]);
  }
  process.stdout.write(`${tui.table(['Check', 'Status'], checks)}\n`);

  // Env vars as a table, by scope (ADR-0005). A FAIL icon is reserved for the
  // one verdict that blocks; a gated core var whose switch is on is a warning;
  // everything else missing is information with its scope and consumer.
  tui.section('Env vars (scope decides who validates: core = framework, tooling = elsewhere, project = your app)');
  const icons: Record<EnvVarVerdict, string> = {
    'set': tui.statusIcon('ok'),
    'missing-required': tui.statusIcon('fail'),
    'missing-gated': tui.statusIcon('warn'),
    'missing-optional': tui.statusIcon('info'),
  };
  const labels: Record<EnvVarVerdict, string> = {
    'set': 'set',
    'missing-required': 'missing (required)',
    'missing-gated': 'missing (switch on)',
    'missing-optional': 'missing (optional)',
  };
  const envRows = report.env_var_scopes.map(row => [
    row.name,
    icons[row.verdict],
    labels[row.verdict],
    row.scope,
    row.feature_gate === null ? '-' : `${row.feature_gate}: ${row.gate_on ? 'on' : 'off'}`,
    row.used_by,
  ]);
  process.stdout.write(`${tui.table(['Variable', 'Status', 'Value', 'Scope', 'Gate', 'Used by'], envRows)}\n`);

  // Servers that left the project config because they run at harness level.
  // Its own section and never a check row: a claude.ai connector is invisible
  // to a file read, so "not detectable" must never look like "missing".
  tui.section('MCP servers provided at harness level (not in .mcp.json by design)');
  for (const verdict of report.harness_level_mcps.verdicts) {
    const icon = tui.statusIcon(verdict.state === 'provided elsewhere' ? 'ok' : 'info');
    process.stdout.write(`  ${icon} ${verdict.id}${verdict.capability ? ` (${verdict.capability})` : ''}: ${verdict.state}${verdict.hosts.length > 0 ? ` (${verdict.hosts.join(', ')})` : ''}\n`);
    process.stdout.write(`    ${verdict.detail}\n`);
  }
  process.stdout.write(`  read: ${report.harness_level_mcps.sources.length > 0 ? report.harness_level_mcps.sources.join(', ') : '(no user-level config found)'}\n\n`);

  // Plaintext MCP credential copies. Its own section because it is
  // per-VARIABLE and per-file: an exit code says a copy remains, it does not say
  // WHICH credential sits in WHICH file.
  tui.section('Plaintext MCP credential copies (MCP servers read .env through the .env loader)');
  process.stdout.write(`  ${tui.statusIcon(report.harness_env.ok ? 'ok' : 'fail')} ${report.harness_env.summary}\n`);
  process.stdout.write(`  MCP credentials declared: ${report.harness_env.allowlist.join(', ') || '(none)'}\n`);
  for (const finding of report.harness_env.findings) {
    const icon = tui.statusIcon(finding.blocking ? 'fail' : 'warn');
    process.stdout.write(`  ${icon} ${finding.kind}: ${finding.names.join(', ') || '-'}\n`);
    process.stdout.write(`    ${finding.detail}\n`);
  }
  if (!report.harness_env.ok) {
    process.stdout.write('  Fix: bun run harness:env  (retires the copies; values are never printed by it or by this report)\n');
  }
  process.stdout.write('\n');

  // Env schema (varlock). Its own section because it carries three different
  // facts — is the schema there, which varlock can run, does the developer's
  // .env satisfy it — and the last one is the diagnosis Rule #10 lacked: a
  // missing credential named BEFORE an MCP server dies on it. Nothing here
  // prints a value; `--agent` redacts and this report keeps only names.
  tui.section('Env schema (varlock: .env.schema + .env.core.schema)');
  const es = report.env_schema;
  const binaryNote = es.binary === 'standalone'
    ? `standalone binary${es.binary_version ? ` ${es.binary_version}` : ''}`
    : es.binary === 'devDependency'
      ? `devDependency${es.binary_version ? ` ${es.binary_version}` : ''} (enough: the MCP .env loader runs it through bunx)`
      : 'not found; run bun install (devDependency) or see bun setup for the standalone binary';
  process.stdout.write(`  ${tui.statusIcon(es.schema_present ? 'ok' : 'fail')} schema files ${es.schema_present ? 'present' : 'missing (bun run vars:schema)'}\n`);
  process.stdout.write(`  ${tui.statusIcon(es.binary === 'missing' ? 'fail' : 'ok')} varlock: ${binaryNote}\n`);
  if (es.validation === 'ok') {
    process.stdout.write(`  ${tui.statusIcon('ok')} .env satisfies the schema (${es.items} items resolved, values redacted)\n`);
  }
  else if (es.validation === 'invalid') {
    process.stdout.write(`  ${tui.statusIcon('fail')} .env does not satisfy the schema:\n`);
    for (const line of es.errors) { process.stdout.write(`    ${line}\n`); }
    process.stdout.write('  Fix: fill the named items in .env, then: bunx varlock load --agent\n');
  }
  else {
    process.stdout.write(`  ${tui.statusIcon('warn')} validation skipped (schema or devDependency absent)\n`);
  }
  process.stdout.write('\n');

  if (report.upstream_update.behind) {
    tui.section('Boilerplate updates');
    process.stdout.write(`  ${tui.statusIcon('warn')} this project is ${report.upstream_update.behind} commit${report.upstream_update.behind === 1 ? '' : 's'} behind the boilerplate it syncs from. Run \`bun sync\` when it suits.\n\n`);
  }

  // Project schema gap. Its own section and NOT a check row, for the same
  // reason the community-skills block is not one: nothing here is a failure,
  // and it must never push the report to `needs action`. It answers a
  // different question from the checks above — not "is something broken" but
  // "has upstream moved and am I still on the old shape".
  if (report.project_schema.note !== null || report.project_schema.gaps.length > 0 || report.project_schema.changed_defaults.length > 0 || report.project_schema.copied_template) {
    tui.section('Project config vs upstream schema (.agents/project.yaml)');
    if (report.project_schema.copied_template) {
      process.stdout.write(`  ${tui.statusIcon('warn')} .agents/project.yaml is the boilerplate maintainers' own copy (GitHub "Use this template"): their project, Jira and push authorization\n`);
      process.stdout.write('  Fix: bun run agents:setup  (replaces it with the blank template after one confirm)\n');
    }
    if (report.project_schema.note !== null) {
      process.stdout.write(`  ${tui.statusIcon('warn')} ${report.project_schema.note}\n`);
    }
    else if (report.project_schema.gaps.length > 0) {
      const total = report.project_schema.gaps.reduce((n, g) => n + g.paths.length, 0);
      process.stdout.write(`  ${tui.statusIcon('warn')} upstream declares ${total} key path(s) this project does not have\n`);
      for (const gap of report.project_schema.gaps) {
        process.stdout.write(`  ${gap.block}${gap.wholeBlock ? ' (whole block)' : ''}: ${gap.paths.join(', ')}\n`);
      }
      process.stdout.write('  Fix: bun sync  (offers to insert them, one prompt per block, insert-only)\n');
    }
    if (report.project_schema.changed_defaults.length > 0) {
      process.stdout.write(`  ${tui.statusIcon('warn')} ${report.project_schema.changed_defaults.length} methodology value(s) differ from upstream's default (yours is kept; listed so each change is deliberate)\n`);
      for (const line of report.project_schema.changed_defaults) { process.stdout.write(`  ${line}\n`); }
      process.stdout.write(`  Each key is documented in ${SCHEMA_FILE}.\n`);
    }
    if (report.project_schema.exempt.length > 0) {
      process.stdout.write(`  silenced via updater.schema_exempt: ${report.project_schema.exempt.join(', ')}\n`);
    }
    process.stdout.write('\n');
  }

  // T3 community skills. Deliberately its own section and NOT a check row:
  // nothing here is a failure, and an outdated skill must not push the report
  // to `needs action` (see DoctorReport.community_skills for why there is no
  // reinstall path).
  if (report.community_skills.length > 0) {
    tui.section('Community skills (T3 — installed once, gitignored, reported only)');
    const shortRef = (ref: string | null): string => ref === null ? '-' : ref.slice(0, 8);
    const icon = (status: CommunitySkillRow['status']): string =>
      tui.statusIcon(status === 'current' ? 'ok' : status === 'outdated' || status === 'not-installed' ? 'warn' : 'warn');
    const note: Record<CommunitySkillRow['status'], string> = {
      'current': 'up to date with upstream',
      'outdated': 'upstream has moved since install',
      'not-installed': 'declared but absent — run bun setup',
      'untracked': 'installed before the baseline existed; re-run bun setup to start tracking',
      'unknown': 'remote unreachable — no verdict',
    };
    const rows = report.community_skills.map(skill => [
      skill.slug,
      `${icon(skill.status)} ${skill.status}`,
      shortRef(skill.recorded_ref),
      shortRef(skill.available_ref),
      note[skill.status],
    ]);
    process.stdout.write(`${tui.table(['Skill', 'Status', 'Installed', 'Available', 'Note'], rows)}\n`);
    process.stdout.write('  Updating one is a manual decision: these live outside git, so an overwrite has no backup.\n\n');
  }

  if (report.skill_drift.length > 0) {
    tui.section('Skill drift (installed copy against its declared source, reported only)');
    for (const row of report.skill_drift.filter(r => r.state !== 'no-source')) {
      const icon = tui.statusIcon(row.state === 'matches' ? 'ok' : row.state === 'dev-link' ? 'info' : 'warn');
      process.stdout.write(`  ${icon} ${row.skill} (${row.scope}) ${row.state}: ${row.detail}\n`);
    }
    const noSource = report.skill_drift.filter(r => r.state === 'no-source').map(r => r.skill);
    if (noSource.length > 0) { process.stdout.write(`  ${tui.statusIcon('info')} no source (user level, not declared here and no lock entry): ${noSource.join(', ')}\n`); }
    process.stdout.write('  Local edits are checked for project copies only.\n\n');
  }

  if (compat.errors.length > 0) {
    tui.section('Cross-harness compatibility errors');
    // The alias line stands on its own: right after the migration it is
    // deferred on purpose, and that must not read as one more broken contract.
    process.stdout.write(`  ${tui.statusIcon(compat.alias.status === 'valid' || compat.alias.status === 'not-used' ? 'ok' : compat.alias.status === 'deferred' ? 'warn' : 'fail')} ${describeAliasStatus(compat.alias)}\n`);
    for (const bucket of compat.errors_by_surface) {
      process.stdout.write(`  [${bucket.group}] ${bucket.label}\n`);
      for (const error of bucket.errors) {
        process.stdout.write(`    ${tui.statusIcon('fail')} ${error}\n`);
      }
    }
    process.stdout.write('  Generated artifacts: bun run agents:compat. Canonical/config files: fix by hand, then re-run doctor.\n\n');
  }

  if (report.pending_actions.length > 0) {
    tui.section('Pending actions');
    for (const action of report.pending_actions) {
      process.stdout.write(`  ${tui.statusIcon('warn')} [${action.type}] ${action.target}\n`);
      process.stdout.write(`    ${action.hint}\n`);
      if (action.where) {
        process.stdout.write(`    -> ${action.where}\n`);
      }
    }
    process.stdout.write('\nFor AI agents: bun run setup:doctor --json  (machine-readable)\n');
  }

  // Optional items. Their own section, after the verdict, so a green install
  // reads as green: nothing here changes `status` or the exit code.
  if (report.warnings.length > 0) {
    tui.section('Optional (warnings; never block the verdict)');
    for (const warning of report.warnings) {
      process.stdout.write(`  ${tui.statusIcon('warn')} [${warning.type}] ${warning.target}\n`);
      process.stdout.write(`    ${warning.hint}\n`);
      if (warning.where) {
        process.stdout.write(`    -> ${warning.where}\n`);
      }
    }
  }

  if (report.pending_actions.length === 0) {
    process.stdout.write('\n');
    process.stdout.write(`${tui.successBox(['All file checks green. Open the agent: claude  /  opencode  /  codex (or its desktop app)  /  pi  /  agy  /  copilot', 'Codex Desktop uses the same repository configuration; approve repository trust before hooks run.'])}\n`);
  }
}

// ----------------------------------------------------------------------------
// Entry
// ----------------------------------------------------------------------------

/**
 * Offer to delete the `.env` lines that assign a retired key (`RETIRED_KEYS`),
 * one confirmation for all of them. Interactive runs only: a non-interactive
 * one reports them in the warnings and never edits a file. Names are printed,
 * values never.
 */
async function offerRetiredEnvCleanup(): Promise<void> {
  if (!existsSync(ENV_PATH)) { return; }
  const text = await readFile(ENV_PATH, 'utf8');
  const present = retiredEnvKeysIn(text);
  if (present.length === 0) { return; }
  const answer = await tui.confirm({
    message: `.env still sets ${present.length} retired key(s) nothing reads any more (${present.join(', ')}). Delete those lines?`,
    initialValue: true,
  });
  if (tui.isCancel(answer) || answer !== true) { return; }
  const { text: next, removed } = removeRetiredEnvLines(text);
  await writeFile(ENV_PATH, next, { mode: 0o600 });
  process.stdout.write(`  ${tui.statusIcon('ok')} Deleted from .env: ${removed.join(', ')}\n`);
}

async function main(): Promise<void> {
  if (process.argv.includes('--preflight')) {
    await runPreflight(); // never returns
    return;
  }

  // Full mode needs the TUI (boxen/cli-table3/figures/picocolors). Load it lazily
  // here — NOT at module top — so `--preflight` stays dependency-free and runs on
  // a fresh clone before `bun install`.
  tui = await import('./lib/tui.ts');

  const asJson = process.argv.includes('--json');
  try {
    // Before the report, so the validation it runs sees the cleaned file.
    if (!asJson && process.stdin.isTTY) { await offerRetiredEnvCleanup(); }
    const report = await runDoctor();
    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
    else {
      printHuman(report);
    }
    process.exit(report.status === 'ok' ? 0 : 1);
  }
  catch (err) {
    const msg = (err as Error).message ?? String(err);
    // Exit 2 = doctor internal error (distinct from 1 = needs-action). In --json
    // mode emit a JSON envelope so agent consumers don't choke on a bare string.
    if (asJson) {
      process.stdout.write(`${JSON.stringify({ status: 'error', error: msg }, null, 2)}\n`);
    }
    else {
      process.stderr.write(`Doctor failed: ${msg}\n`);
    }
    process.exit(2);
  }
}

if (import.meta.main) { void main(); }
