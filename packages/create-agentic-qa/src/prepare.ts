import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CliError } from './errors.ts';
import { log } from './log.ts';

/**
 * Project-name sanitization rules:
 * - lowercase
 * - replace non [a-z0-9._-] with '-'
 * - collapse repeated '-'
 * - trim leading/trailing '-'
 * - clamp to 214 chars (npm pkg name limit)
 */
export function sanitizeProjectName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 214);
}

export async function scrubGitHistory(projectDir: string): Promise<void> {
  const gitDir = join(projectDir, '.git');
  if (existsSync(gitDir)) {
    await rm(gitDir, { recursive: true, force: true });
    log.dim('  Removed inherited .git history.');
  }
}

export async function rewritePackageJson(projectDir: string, projectName: string): Promise<void> {
  const pkgPath = join(projectDir, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new CliError('BOOTSTRAP', `package.json missing at ${pkgPath}.`);
  }
  const raw = await readFile(pkgPath, 'utf8');
  const pkg = JSON.parse(raw) as Record<string, unknown>;

  pkg.name = projectName;
  pkg.version = '0.1.0';
  pkg.description = '';
  if (pkg.author === '') { delete pkg.author; }
  if (pkg.keywords && Array.isArray(pkg.keywords) && pkg.keywords.length === 0) {
    delete pkg.keywords;
  }
  // Drop "main" if it points at a non-existent default entrypoint.
  if (pkg.main === 'index.js' && !existsSync(join(projectDir, 'index.js'))) {
    delete pkg.main;
  }

  await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  log.dim(`  Wrote package.json (name=${projectName}, version=0.1.0).`);
}

/**
 * Patch top-level keys in `.agents/project.yaml`. We do regex line edits rather
 * than full YAML parsing to keep this package zero-dep and to preserve comments.
 *
 * Updates supported:
 *   - project.project_name (always set if found)
 *   - project.project_key  (only if projectKey provided)
 *
 * Field names must match `.agents/project.yaml` exactly. A miss is reported,
 * never swallowed: this function used to target a field called `name`, which
 * the template does not have, so every scaffold left `project_name: null`
 * while the CLI logged that it had written the name.
 */
export async function rewriteProjectYaml(projectDir: string, opts: {
  projectName: string
  projectKey?: string
}): Promise<void> {
  const yamlPath = join(projectDir, '.agents', 'project.yaml');
  if (!existsSync(yamlPath)) {
    // Boilerplate ships .agents/project.yaml; if missing the template is older
    // than expected — surface a non-fatal warning.
    log.warn('  .agents/project.yaml not found in template; skipping rename.');
    return;
  }

  let content = await readFile(yamlPath, 'utf8');
  const written: string[] = [];
  const missed: string[] = [];

  for (const [field, value] of [
    ['project_name', opts.projectName],
    ...(opts.projectKey ? [['project_key', opts.projectKey]] : []),
  ] as Array<[string, string]>) {
    const next = replaceYamlField(content, field, value);
    if (next === null) { missed.push(field); }
    else {
      content = next;
      written.push(`${field}=${value}`);
    }
  }

  await writeFile(yamlPath, content, 'utf8');

  if (written.length > 0) {
    log.dim(`  Wrote .agents/project.yaml (${written.join(', ')}).`);
  }
  for (const field of missed) {
    log.warn(`  .agents/project.yaml has no \`${field}:\` field — left unset. Fill it in manually.`);
  }
}

/**
 * Replace the value of a top-level field inside the `project:` map of the YAML.
 * Matches the first occurrence of `^  <field>: <anything>$`.
 *
 * Returns `null` when the field is absent, so the caller can report the miss
 * rather than silently reporting success.
 */
function replaceYamlField(content: string, field: string, value: string): string | null {
  const pattern = new RegExp(`^(\\s{2}${escapeReg(field)}:)\\s*.*$`, 'm');
  if (!pattern.test(content)) { return null; }
  return content.replace(pattern, `$1 ${value}`);
}

function escapeReg(s: string): string {
  return s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

/**
 * The index where a YAML comment starts on `line`, or -1. A `#` opens a comment
 * only at the start of the line or after whitespace, and never inside a quoted
 * scalar; a quote opens a scalar only where a token can start, so the
 * apostrophe in `it's` is not one.
 */
function commentStart(line: string): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') { i += 1; continue; }
      if (ch === quote) {
        // `''` inside a single-quoted scalar is an escaped quote, not the end.
        if (quote === '\'' && line[i + 1] === '\'') { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    const prev = i === 0 ? ' ' : line[i - 1];
    if ((ch === '"' || ch === '\'') && /[\s[{,:]/.test(prev)) { quote = ch; continue; }
    if (ch === '#' && /\s/.test(prev)) { return i; }
  }
  return -1;
}

/**
 * YAML text with every comment removed and its values untouched: whole-line
 * comments dropped, trailing comments cut with the whitespace before them,
 * block scalars (`>` / `|`) passed through verbatim, blank lines kept only as
 * one separator before each top-level key. TWIN of `stripYamlComments` in
 * the boilerplate's `cli/lib/agents-schema.ts` (this package has no `yaml`
 * dependency, so it cannot import that one): a test there keeps the two
 * byte-identical in behaviour on the real schema.
 */
export function stripYamlComments(text: string): string {
  const out: string[] = [];
  let scalarIndent = -1;
  let pendingBlanks = 0;
  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;
    if (scalarIndent >= 0) {
      if (line.trim() === '') { pendingBlanks += 1; continue; }
      if (indent > scalarIndent) {
        for (; pendingBlanks > 0; pendingBlanks -= 1) { out.push(''); }
        out.push(line);
        continue;
      }
      scalarIndent = -1;
    }
    pendingBlanks = 0;
    const cut = commentStart(line);
    const kept = (cut === -1 ? line : line.slice(0, cut)).trimEnd();
    if (kept.trim() === '') { continue; }
    if (indent === 0 && /^[\w"']/.test(kept) && out.length > 0) { out.push(''); }
    out.push(kept);
    if (/:\s*[|>][-+\d]*$/.test(kept) || /^\s*-\s+[|>][-+\d]*$/.test(kept)) { scalarIndent = indent; }
  }
  return `${out.join('\n')}${text.endsWith('\n') ? '\n' : ''}`;
}

/**
 * The header a CONSUMER's `.agents/project.yaml` opens with.
 *
 * The schema's own banner addresses the boilerplate's maintainers, and the
 * copy a project edits every week is values only (ADR-0025): the seed swaps the
 * banner for this one and strips every comment.
 */
const CONSUMER_YAML_HEADER = `# Project configuration read by AI agents. VALUES ONLY: every key is documented in
# .agents/project.schema.yaml, the template this file was seeded from. Edit by hand or
# run \`bun run agents:setup\`. \`bun run agents:schema --project\` lists keys added upstream.
`;

/**
 * Seed a scaffolded `.agents/project.yaml` from `.agents/project.schema.yaml`.
 *
 * THIS is the decoupling. What travels to a new project is upstream's
 * TEMPLATE, not the maintainer's filled file — so the scaffold no longer has
 * to hunt down this repo's provenance field by field and hope it found all of
 * them. It did not: the old reset cleared the two `meta.*_source` stamps and
 * the divergence list, and left `git_strategy.description` narrating this
 * repo's admin-bypass push flow, plus a `require_pr_reviews` comment citing
 * this repo's GitHub ruleset by id, in every project ever created.
 *
 * The schema is already blanked, already carries `strategy_source: inherited`,
 * and already ships the safe `confirm` / `admin_bypass: false` pair rather
 * than this repo's standing push authorization.
 *
 * Returns false when the template predates the schema, so the caller can fall
 * back to the old field-by-field reset.
 */
export async function seedProjectYamlFromSchema(projectDir: string): Promise<boolean> {
  const schemaPath = join(projectDir, '.agents', 'project.schema.yaml');
  const yamlPath = join(projectDir, '.agents', 'project.yaml');
  if (!existsSync(schemaPath) || !existsSync(yamlPath)) { return false; }

  const schema = await readFile(schemaPath, 'utf8');
  // Drop the schema's banner: its leading comment run, plus the blank line
  // after it. Every other comment goes with `stripYamlComments`.
  const lines = schema.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('#')) { i += 1; }
  while (i < lines.length && lines[i].trim() === '') { i += 1; }
  if (i === 0 || i >= lines.length) { return false; } // not the shape we emit — leave it alone.

  await writeFile(yamlPath, `${CONSUMER_YAML_HEADER}\n${stripYamlComments(lines.slice(i).join('\n'))}`, 'utf8');
  log.dim('  Seeded .agents/project.yaml from the upstream schema (no maintainer values travel).');
  return true;
}

/** The boilerplate's own reading of its git strategy: never in a scaffolded project. */
const PROJECT_GIT_HEADING = '## Git Strategy (this repository)';

/** The section that starts at `heading` and runs to the next `## ` heading, removed. */
function withoutSection(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.trim() === heading);
  if (start === -1) { return text; }
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) { end += 1; }
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * Seed a scaffolded `.agents/instructions/agent-project.md` from upstream's generic
 * stub, `.agents/instructions/agent-project.md.template`.
 *
 * Twin of `seedProjectYamlFromSchema`, for the same reason: the extracted
 * `agent-project.md` is the BOILERPLATE's own overlay and carries its own
 * exceptions (its Git Strategy, a push flow no other repo has). What a new
 * project gets is the stub. A stub that itself carries that section is
 * refused (the boilerplate's `instructions:check` should never let one ship);
 * then, as for a template tagged before the stub existed, the section is cut
 * from the extracted file instead, so it never travels either way.
 *
 * Returns false when it fell back to the cut.
 */
export async function seedProjectInstructionsFromTemplate(projectDir: string): Promise<boolean> {
  const dir = join(projectDir, '.agents', 'instructions');
  const templatePath = join(dir, 'agent-project.md.template');
  const projectPath = join(dir, 'agent-project.md');
  if (existsSync(templatePath)) {
    const stub = await readFile(templatePath, 'utf8');
    if (!stub.split('\n').some(l => l.trim() === PROJECT_GIT_HEADING)) {
      await writeFile(projectPath, stub, 'utf8');
      log.dim('  Seeded .agents/instructions/agent-project.md from the generic stub (no boilerplate exceptions travel).');
      return true;
    }
    log.warn('The agent-project.md stub carries the boilerplate\'s own Git Strategy section; cutting it from agent-project.md instead.');
  }
  if (existsSync(projectPath)) {
    const own = await readFile(projectPath, 'utf8');
    const cut = withoutSection(own, PROJECT_GIT_HEADING);
    if (cut !== own) { await writeFile(projectPath, cut, 'utf8'); }
  }
  return false;
}

/**
 * Reset the git-strategy PROVENANCE in a freshly scaffolded `.agents/project.yaml`.
 *
 * FALLBACK ONLY since `seedProjectYamlFromSchema` landed: a template tagged
 * before `.agents/project.schema.yaml` existed still needs this. It is kept
 * rather than deleted because scaffolding from an older tag is a thing people
 * do, and a silent half-reset there would be worse than the incomplete reset
 * this always was.
 *
 * The boilerplate repo ships its `git_strategy:` block with the maintainer's own
 * provenance stamps: `meta.strategy_source: chosen`, `meta.policy_source:
 * accepted`, a `meta.policy_verified` date, and a `policy.accepted_divergences`
 * list whose entries name THIS repo's GitHub ruleset — all of which are false in
 * any other repository. The strategy itself (`solo-main`) and the policy VALUES
 * are kept as a sane shipped default; only the "someone decided and verified
 * this" claims are reset. With `strategy_source: inherited`, git-flow-master's
 * bootstrap offer fires on the consumer's first git action and they define
 * their own strategy explicitly.
 *
 * Same regex-line-edit pattern as the project_name rewrite: zero-dep, preserves
 * comments and formatting, and a template without the block (older tag) is a
 * silent no-op per field.
 */
export async function resetGitStrategyMeta(projectDir: string): Promise<void> {
  const yamlPath = join(projectDir, '.agents', 'project.yaml');
  if (!existsSync(yamlPath)) { return; } // older template — rewriteProjectYaml already warned.

  let content = await readFile(yamlPath, 'utf8');
  if (!/^git_strategy:/m.test(content)) { return; } // template predates the block.

  const reset: string[] = [];
  for (const [field, value] of [
    ['strategy_source', 'inherited'],
    ['policy_source', 'declared'],
    ['policy_verified', 'null'],
  ] as Array<[string, string]>) {
    const next = resetYamlLeafValue(content, field, value);
    if (next !== null) {
      content = next;
      reset.push(`${field}=${value}`);
    }
  }

  const withoutDivergences = removeYamlBlock(content, 'accepted_divergences');
  if (withoutDivergences !== content) {
    content = withoutDivergences;
    reset.push('accepted_divergences removed');
  }

  await writeFile(yamlPath, content, 'utf8');
  if (reset.length > 0) {
    log.dim(`  Reset git_strategy provenance (${reset.join(', ')}).`);
  }
}

/**
 * Replace a scalar leaf's VALUE anywhere in the YAML (first occurrence),
 * preserving indentation and any trailing `#` comment. Returns null when the
 * field is absent.
 */
function resetYamlLeafValue(content: string, field: string, value: string): string | null {
  const pattern = new RegExp(`^([ \\t]*${escapeReg(field)}:)[^#\\n]*(#.*)?$`, 'm');
  if (!pattern.test(content)) { return null; }
  // Function replacer: a `$` inside the preserved comment must stay literal.
  return content.replace(pattern, (_m, head: string, comment?: string) =>
    `${head} ${value}${comment ? ` ${comment}` : ''}`);
}

/**
 * Remove a mapping key, its indented body, and the contiguous same-indent
 * comment header immediately above it. Returns the content unchanged when the
 * key is absent.
 */
function removeYamlBlock(content: string, field: string): string {
  const lines = content.split('\n');
  const keyRe = new RegExp(`^[ \\t]*${escapeReg(field)}:`);
  const keyIdx = lines.findIndex(l => keyRe.test(l));
  if (keyIdx === -1) { return content; }
  const indent = lines[keyIdx].match(/^[ \t]*/)![0];

  // Contiguous comment header at the same indent (documents the removed key).
  let start = keyIdx;
  while (start - 1 >= 0 && lines[start - 1].startsWith(`${indent}#`)) { start -= 1; }

  // Body: every line more indented than the key (blank lines tolerated).
  let end = keyIdx;
  for (let i = keyIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') { continue; }
    const leading = line.match(/^[ \t]*/)![0];
    if (leading.length > indent.length) { end = i; continue; }
    break;
  }

  return [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n');
}

export function initGitRepo(projectDir: string): void {
  // `git init -b <branch>` needs git >= 2.28 (Jul 2020). Ubuntu 20.04 ships
  // 2.25, Debian 10 ships 2.20, Catalina's CLT ship 2.24 — on those it exits
  // with "unknown switch `b`" and the caller's rollback deletes the whole
  // freshly scaffolded project over a branch name. Init plain, then point HEAD
  // at main via symbolic-ref, which every git version understands.
  const initRes = spawnSync('git', ['init'], { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'] });
  if (initRes.status !== 0) {
    throw new CliError('BOOTSTRAP', 'git init failed.', initRes.stderr.toString());
  }

  // Before the first commit HEAD is an unborn ref, so this just renames the
  // branch the initial commit will land on. Non-fatal: a repo on `master` is
  // still a working repo.
  const headRes = spawnSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], {
    cwd: projectDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (headRes.status !== 0) {
    log.warn('  Could not set the default branch to main; continuing on git\'s default.');
  }

  const addRes = spawnSync('git', ['add', '.'], { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'] });
  if (addRes.status !== 0) {
    throw new CliError('BOOTSTRAP', 'git add failed.', addRes.stderr.toString());
  }

  const commitRes = spawnSync(
    'git',
    ['commit', '-m', 'chore: initial commit from agentic-qa-boilerplate', '--no-verify'],
    { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (commitRes.status !== 0) {
    // Most likely: no git user.email/name configured. Surface a clear hint.
    throw new CliError(
      'BOOTSTRAP',
      'git commit failed.',
      `Stderr: ${commitRes.stderr.toString().trim()}\nHint: configure your git identity:\n  git config --global user.email "you@example.com"\n  git config --global user.name "Your Name"`,
    );
  }
  log.dim('  git init + initial commit done.');
}

// Paths committed in the template repo but never wanted in a freshly
// bootstrapped project (e.g. the CLI source itself). Hardcoded here — adding
// or removing an entry requires republishing @upex/create-agentic-qa.
export const TEMPLATE_EXCLUDES = [
  'packages',
  // The boilerplate's own release history, versioned against the boilerplate
  // and the create-agentic-qa npm package. A fresh consumer project starts its
  // own history at 0.1.0 and would only be confused by ours.
  'CHANGELOG.md',
  // Boilerplate-only docs-hub workflows: they build/publish the KATA Academy,
  // homepage and decks that live under packages/ (already excluded above). A
  // consumer project has none of that content — its Allure workflows publish to
  // gh-pages on their own; Pages setup for consumers is driven by the
  // regression-testing skill (references/github-pages-setup.md).
  '.github/workflows/pages.yml',
  '.github/workflows/pages-squash.yml',
  // The MCP manifest check: boilerplate maintenance, so its workflow, script and
  // manifest (scripts/mcp-manifest*, listed below) never reach a project.
  '.github/workflows/mcp-manifest.yml',
  // Jira catalogs are cached from the boilerplate's source workspace and must
  // not travel to a new project (otherwise `jira:sync-fields` errors with
  // "already populated" on first install).
  '.agents/jira-fields.json',
  '.agents/jira-workflows.json',
  // Same reason: the link-type ids are the source site's (`exists_in_workspace`
  // is THAT workspace's answer). The installer writes the `{}` placeholder and
  // `jira:sync-link-types` fills it from the project's own site.
  '.agents/jira-link-types.json',
  // The maintainers' evidence signer: a project gets its own user's key from bun run edd signers.
  '.agents/edd/allowed_signers',
  // The boilerplate's own worker and audit reports. Framework documentation
  // travels; our working notes about evolving the framework do not. Mirrored in
  // `repoOnlyPaths` (cli/update-boilerplate.ts) so `bun sync` cannot
  // re-deliver what this prunes.
  'docs/reports',
  // Opt-in testing capabilities (`capabilities:` in `.agents/project.yaml`): a fresh project
  // declares none, so neither the folders nor their skills ship. `bun sync` delivers a capability
  // once the project lists it (cli/lib/capability-selection.ts).
  'capabilities',
  '.agents/skills/data-quality-testing',
  '.agents/skills/performance-testing',
  '.agents/skills/mobile-testing',
  '.agents/skills/security-testing',
  // The boilerplate's own test fixtures and maintainer-only scripts under cli/
  // and scripts/. Mirrors BOILERPLATE_TEST_PATHS (cli/lib/boilerplate-only.ts);
  // a test there holds the two lists equal.
  'cli/lib/behaviour-coverage/fixtures',
  'cli/lib/evidence-page/fixtures/recorded',
  'cli/lib/fixtures/ui-up-dry-run.journal.json',
  'cli/lib/fixtures/ui-up-dry-run.transcript.json',
  'cli/lib/sprint-source/fixtures/demo/snapshot.json',
  'cli/lib/sprint-source/fixtures/recorded',
  'cli/sprint-board/fixtures',
  'cli/sprint-board/test-fixtures.ts',
  'scripts/lib/fixtures/git-policy-plan',
  'scripts/lib/heavy-e2e.ts',
  'scripts/lib/ui-up-transcript.ts',
  'scripts/mcp-manifest-check.ts',
  'scripts/mcp-manifest.json',
  'scripts/ui-record-up.ts',
  'scripts/ui-replay.ts',
  'scripts/ui-setup-fixture.ts',
  'scripts/ui-up-fixture.ts',
] as const;

/**
 * Repo-relative file paths the scaffold prunes at any depth: the boilerplate's
 * own unit tests and snapshots under `cli/` and `scripts/`, and the skills'
 * tests (they verify THIS repo; in a project the test runner picks them up). `scripts/api-login.test.ts`
 * stays: it guards the project's own `scripts/api-login.project.ts`. Mirrors
 * BOILERPLATE_TEST_PATTERNS (cli/lib/boilerplate-only.ts).
 */
export const TEMPLATE_EXCLUDE_PATTERNS: readonly RegExp[] = [
  /^(?!scripts\/api-login\.test\.ts$)(?:cli|scripts)\/.*\.test\.[cm]?[jt]s$/,
  /^(?:cli|scripts)\/(?:.*\/)?__snapshots__\//,
  /^\.agents\/skills\/[^/]+\/.*\.test\.[cm]?[jt]s$/,
];

/** Every file below `dir` (repo-relative, POSIX separators); empty when it is missing. */
function filesUnder(projectDir: string, dir: string): string[] {
  const abs = join(projectDir, dir);
  if (!existsSync(abs)) { return []; }
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { out.push(...filesUnder(projectDir, rel)); }
    else { out.push(rel); }
  }
  return out;
}

/**
 * Directories the consumer keeps, but from which the boilerplate's own content is
 * pruned. Unlike TEMPLATE_EXCLUDES the folder survives — what goes is the
 * boilerplate-authored material inside it.
 */
const TEMPLATE_EXCLUDE_MATCHES: Array<{ dir: string, match: RegExp, why: string }> = [
  {
    dir: '.context/ADR',
    // A real ADR is `ADR-<digits>-<slug>.md`. The shipped template is literally
    // `ADR-NNNN-template.md`, so anchoring on a digit keeps the template (and the
    // README) while dropping every decision we recorded about OUR boilerplate.
    match: /^ADR-\d+-.*\.md$/,
    why: 'boilerplate-owned architecture decisions',
  },
];

/** One Index row of `.context/ADR/README.md`: `| [ADR-0001](./ADR-0001-slug.md) | ...`. */
const ADR_INDEX_ROW = /^\|\s*\[ADR-\d+\]\(\.\/(ADR-\d+-[^)\s]+\.md)\)/;

/**
 * The ADR README with every Index row whose decision file is gone removed. The
 * prune above drops our recorded ADRs but the README's Index still linked each
 * one, and `docs:check` on the project's first push reported every row as a
 * dead link. The table header stays; when no row is left, one placeholder row
 * says how the first one gets there. Text without a pruned row is returned as is.
 */
export function pruneAdrIndex(text: string, exists: (file: string) => boolean): string {
  const lines = text.split('\n');
  const kept = lines.filter((line) => {
    const m = line.match(ADR_INDEX_ROW);
    return m === null || exists(m[1]);
  });
  if (kept.length === lines.length) { return text; }
  if (!kept.some(line => ADR_INDEX_ROW.test(line))) {
    const header = kept.findIndex(line => /^\|\s*ADR\s*\|/.test(line));
    if (header >= 0 && /^\|\s*-{3,}/.test(kept[header + 1] ?? '')) {
      kept.splice(header + 2, 0, '| — | No decision recorded yet: copy the template above to record the first one | — | — | — |');
    }
  }
  return kept.join('\n');
}

/**
 * Delete every path in TEMPLATE_EXCLUDES from the freshly extracted project.
 * These are bootstrap-only artifacts (CLI source, internal tooling) that must
 * never reach a consumer project.
 */
export async function pruneBootstrapExcludes(projectDir: string): Promise<void> {
  let pruned = 0;
  for (const rel of TEMPLATE_EXCLUDES) {
    const abs = join(projectDir, rel);
    if (existsSync(abs)) {
      await rm(abs, { recursive: true, force: true });
      pruned++;
    }
  }

  // The boilerplate's own unit tests and snapshots, at any depth.
  for (const rel of ['cli', 'scripts', '.agents/skills'].flatMap(dir => filesUnder(projectDir, dir))) {
    if (!TEMPLATE_EXCLUDE_PATTERNS.some(re => re.test(rel))) { continue; }
    await rm(join(projectDir, rel), { force: true });
    pruned++;
  }

  // Directories the project keeps, minus the boilerplate's own content inside them.
  for (const { dir, match } of TEMPLATE_EXCLUDE_MATCHES) {
    const abs = join(projectDir, dir);
    if (!existsSync(abs)) { continue; }
    for (const name of readdirSync(abs)) {
      if (!match.test(name)) { continue; }
      await rm(join(abs, name), { recursive: true, force: true });
      pruned++;
    }
  }

  // The ADR index must not link the decisions just pruned.
  const adrDir = join(projectDir, '.context', 'ADR');
  const adrIndex = join(adrDir, 'README.md');
  if (existsSync(adrIndex)) {
    const text = await readFile(adrIndex, 'utf8');
    const next = pruneAdrIndex(text, file => existsSync(join(adrDir, file)));
    if (next !== text) { await writeFile(adrIndex, next, 'utf8'); }
  }

  log.dim(`  Pruned ${pruned} template artifact path(s).`);
}
