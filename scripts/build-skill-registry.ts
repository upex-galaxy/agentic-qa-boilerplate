#!/usr/bin/env bun
/**
 * build-skill-registry.ts — emits `.agents/skills/REGISTRY.md`.
 *
 * Token-saving cache for the Skill Resolver protocol. Scans
 * `.agents/skills/*\/SKILL.md`, extracts a "Compact Rules" block per
 * skill, and writes a single registry file the orchestrator pastes into every
 * subagent briefing under `## Project Standards (auto-resolved)`.
 *
 * Subagents trust the compact rules and DO NOT re-read full SKILL.md unless
 * the briefing explicitly says so. Protocol:
 *   `.agents/skills/agentic-qa-core/references/skill-resolver.md`.
 *
 * Extraction strategies (per skill):
 *   - frontmatter (authoritative): if the SKILL.md frontmatter carries a
 *     `compact_rules:` field, its rules are used VERBATIM — no extraction, no
 *     cap, no truncation. The author owns the block. Accepted shapes:
 *       compact_rules:            # YAML list — one string per rule
 *         - >-
 *           rule text ...
 *       compact_rules: |          # block scalar — one `- rule` per line
 *         - rule text ...
 *     (in the block-scalar shape each non-empty line is one rule; a leading
 *     `- ` is stripped).
 *   - A (body section): if the SKILL.md body contains a section literally
 *     titled `## Compact Rules` or `## Standards`, use the bullets from that
 *     section verbatim. Never capped, never truncated: the section is authored,
 *     and AGENTS.md §3 RULE REACHABILITY puts every binding rule there so the
 *     registry carries it into briefings. A cap here once dropped real rules
 *     from three skills while every check stayed green.
 *   - B (fallback): pick the first 15 bullets from any list in the body, or
 *     the first 15 non-empty lines of the first content section if no bullets.
 *     The cap applies to this blind scrape only (truncation appends a marker).
 *
 * Strategy B blocks are stamped LOW-CONFIDENCE. The scrape is blind: it takes
 * whichever bullets come first, so a dependency list, a table row, or half of a
 * prohibition whose governing sentence sits in the preceding paragraph all land
 * in the registry looking exactly like an authored rule — and from there go
 * into subagent briefings that AGENTS.md §3 calls authoritative. The marker is
 * the FIRST line of the emitted block (not only the trailing `Source:` footer)
 * so it survives a copy-paste of the block into a briefing. The fix for a
 * marked skill is to author a `## Compact Rules` section in it, which moves it
 * to Strategy A and drops the marker.
 *
 * Skill folders git ignores (T3 community skills installed on the machine) are
 * skipped, so the committed registry depends only on committed skills. A skill
 * `skills-lock.json` lists (a community skill `bunx skills add` installed,
 * committed or not) is skipped too; a missing lock skips nothing, an unreadable
 * one warns and skips nothing.
 *
 * Idempotency: re-running on an unchanged repo produces a byte-identical file.
 *
 * Cache invalidation rules (the script itself does NOT decide; it always
 * rebuilds when invoked. The orchestrator decides when to call us; the rules
 * live in `references/skill-resolver.md` §"Cache invalidation").
 *
 * Flags:
 *   --dry-run    Print what would be written; do not write the file.
 *   --verbose    Log each skill processed and which strategy applied.
 *   --help       Show usage.
 *
 * Exit codes:
 *   0 — registry written (or printed with --dry-run)
 *   1 — fatal error (no .agents/skills/, write failure, etc.)
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { relativePosix } from './lib/posix-path';

// -----------------------------------------------------------------------------
// Config
// -----------------------------------------------------------------------------

const REPO_ROOT = process.cwd();
const SKILLS_DIR = join(REPO_ROOT, '.agents', 'skills');
const CACHE_DIR = SKILLS_DIR;
const CACHE_FILE = join(CACHE_DIR, 'REGISTRY.md');
const SKILLS_LOCK_FILE = join(REPO_ROOT, 'skills-lock.json');

/** Cap for the Strategy B scrape only; authored blocks are never capped. */
const MAX_SCRAPED_RULES = 15;
const _MIN_RULES = 5; // informational; Strategy B may emit fewer.

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

type Strategy = 'frontmatter' | 'A' | 'B' | 'none';

interface SkillFrontmatter {
  name?: string
  description?: string
  phase?: string
  /** `metadata.kind` is the purpose axis (context / workflow / utility / core); `stage_owner` flags a stage-owning workflow skill. Both gated by `skills:check`. */
  metadata?: { kind?: string, stage_owner?: boolean }
  compact_rules?: unknown
}

interface SkillEntry {
  slug: string
  path: string
  frontmatter: SkillFrontmatter
  purpose: string
  rules: string[]
  readFullWhen: string
  strategy: Strategy
  truncated: boolean
}

// -----------------------------------------------------------------------------
// CLI
// -----------------------------------------------------------------------------

function printHelp(): void {
  console.log(`Usage: bun scripts/build-skill-registry.ts [--check] [--dry-run] [--verbose] [--help]

Builds the per-session skill registry consumed by the Skill Resolver protocol.
Scans .agents/skills/*/SKILL.md (skipping folders git ignores and skills
skills-lock.json lists), extracts
compact rules per skill, and writes .agents/skills/REGISTRY.md.

Flags:
  --check      Verify REGISTRY.md is in sync with current SKILL.md content.
               Exit 1 with a fix hint if stale; do not write. Volatile fields
               (the generated-at timestamp) are stripped before comparison.
  --dry-run    Print would-be output to stdout; do not write the file.
  --verbose    Log each skill processed and which extraction strategy applied.
  -h, --help   Show this help.

Exit code:
  0 — registry written successfully (or --check passes)
  1 — fatal error / --check found stale registry
`);
}

interface CliFlags {
  check: boolean
  dryRun: boolean
  verbose: boolean
}

function parseArgs(argv: string[]): CliFlags {
  if (argv.includes('-h') || argv.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  return {
    check: argv.includes('--check') || argv.includes('-c'),
    dryRun: argv.includes('--dry-run'),
    verbose: argv.includes('--verbose') || argv.includes('-v'),
  };
}

let VERBOSE = false;
function vlog(msg: string): void {
  if (VERBOSE) { console.log(`  ${msg}`); }
}

// -----------------------------------------------------------------------------
// Skill discovery
// -----------------------------------------------------------------------------

function listSkillDirs(): string[] {
  if (!existsSync(SKILLS_DIR)) {
    console.error(`FATAL: ${relative(REPO_ROOT, SKILLS_DIR)} not found.`);
    process.exit(1);
  }
  const entries = readdirSync(SKILLS_DIR, { withFileTypes: true });
  const dirs: string[] = [];
  for (const e of entries) {
    // Accept directories AND symlinks-to-directories (some skills are
    // symlinked from outside the repo, e.g. .agents/skills/playwright-cli ->
    // an external clone).
    if (!e.isDirectory() && !e.isSymbolicLink()) { continue; }
    const skillPath = join(SKILLS_DIR, e.name, 'SKILL.md');
    if (existsSync(skillPath)) { dirs.push(e.name); }
  }
  // The registry is committed, so it indexes only what a commit can carry: a
  // skill folder git ignores (a T3 community skill installed on this machine)
  // stays out, or the file would differ per machine and carry links that are
  // dead in the commit.
  const ignored = gitIgnored(dirs.map(slug => relativePosix(REPO_ROOT, join(SKILLS_DIR, slug))));
  const kept = dirs.filter(slug => !ignored.has(relativePosix(REPO_ROOT, join(SKILLS_DIR, slug))));
  for (const slug of dirs) {
    if (!kept.includes(slug)) { vlog(`[${slug}] skipped: ignored by git`); }
  }
  const community = lockedSkills();
  for (const slug of kept.filter(slug => community.has(slug))) { vlog(`[${slug}] skipped: listed in skills-lock.json`); }
  const own = kept.filter(slug => !community.has(slug));
  own.sort();
  return own;
}

/** Skill names `skills-lock.json` lists: community skills the skills CLI installed. */
function lockedSkills(): Set<string> {
  if (!existsSync(SKILLS_LOCK_FILE)) { return new Set(); }
  try {
    const lock = JSON.parse(readFileSync(SKILLS_LOCK_FILE, 'utf8')) as { skills?: unknown };
    if (lock.skills === null || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) { throw new Error('no "skills" object'); }
    return new Set(Object.keys(lock.skills));
  }
  catch (err) {
    console.error(`WARN: ${relative(REPO_ROOT, SKILLS_LOCK_FILE)} unreadable (${(err as Error).message}); indexing every skill.`);
    return new Set();
  }
}

/**
 * Paths git ignores, resolved from the repo root: the `git check-ignore` rule
 * `scripts/lint-docs.ts` applies to links. Tracked paths are never reported, so
 * a committed skill under an ignore pattern stays indexed. Empty outside a git
 * work tree. Paths go without a trailing slash: `dir/` on a symlink is a fatal
 * pathspec error that would end the whole batch.
 */
function gitIgnored(paths: string[]): Set<string> {
  if (paths.length === 0) { return new Set(); }
  const result = Bun.spawnSync(['git', 'check-ignore', '--stdin'], {
    cwd: REPO_ROOT,
    stdin: new TextEncoder().encode(`${paths.join('\n')}\n`),
    stdout: 'pipe',
    stderr: 'ignore',
  });
  return new Set(result.stdout.toString().split('\n').map(line => line.trim()).filter(Boolean));
}

// -----------------------------------------------------------------------------
// Frontmatter + body parsing
// -----------------------------------------------------------------------------

function splitFrontmatter(text: string): { frontmatter: SkillFrontmatter, body: string } {
  if (!text.startsWith('---\n')) {
    return { frontmatter: {}, body: text };
  }
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) {
    return { frontmatter: {}, body: text };
  }
  const fmRaw = text.slice(4, end);
  const body = text.slice(end + 5);
  let parsed: unknown;
  try { parsed = parseYaml(fmRaw); }
  catch { parsed = {}; }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { frontmatter: {}, body };
  }
  return { frontmatter: parsed, body };
}

/**
 * Strip the section delimiter prefix from a line so we can compare/extract.
 * Returns null when the line is not a bullet.
 */
function bulletText(line: string): string | null {
  // Match "- text" or "* text" or "1. text" with optional leading whitespace.
  // First char of captured text must be non-space to avoid super-linear backtracking
  // (otherwise the prior [ \t]+ and (.+) overlap on space chars).
  const m = line.match(/^[ \t]*(?:[-*]|\d+\.)[ \t]+(\S.*)$/);
  return m === null ? null : m[1].trim();
}

/**
 * Frontmatter-first: a `compact_rules:` frontmatter field is authoritative.
 * Accepted shapes (see header comment):
 *   - YAML list of strings → each item is one rule, used verbatim.
 *   - Block-scalar string  → each non-empty line is one rule; an optional
 *     leading `- ` is stripped.
 * Returns null when the field is absent or yields no rules — extraction
 * (Strategy A/B) then applies as usual. Never capped, never truncated: the
 * skill author owns the block.
 */
function rulesFromFrontmatter(fm: SkillFrontmatter): string[] | null {
  const raw = fm.compact_rules;
  if (raw === undefined || raw === null) { return null; }

  let rules: string[] = [];
  if (Array.isArray(raw)) {
    rules = raw
      .filter((r): r is string => typeof r === 'string')
      .map(r => r.trim())
      .filter(r => r.length > 0);
  }
  else if (typeof raw === 'string') {
    rules = raw
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .map(line => bulletText(line) ?? line);
  }

  return rules.length > 0 ? rules : null;
}

/**
 * Strategy A: explicit `## Compact Rules` or `## Standards` section near top.
 * Returns null if no such section exists.
 */
function extractStrategyA(body: string): string[] | null {
  const lines = body.split('\n');
  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '## Compact Rules' || line === '## Standards') {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) { return null; }

  const rules: string[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line.trim())) { break; } // next section
    const t = bulletText(line);
    if (t === null) { continue; }
    rules.push(t);
  }
  return rules;
}

/**
 * Strategy B: best-effort extraction.
 *   1. Try the first 15 bullets in the body.
 *   2. If no bullets at all, take the first 15 non-empty, non-heading lines
 *      from the first content section.
 */
function extractStrategyB(body: string): { rules: string[], truncated: boolean } {
  const lines = body.split('\n');
  const bullets: string[] = [];
  let truncated = false;

  for (const line of lines) {
    const t = bulletText(line);
    if (t === null) { continue; }
    if (bullets.length >= MAX_SCRAPED_RULES) { truncated = true; break; }
    bullets.push(t);
  }

  if (bullets.length > 0) { return { rules: bullets, truncated }; }

  // No bullets anywhere: fall back to first 15 non-empty, non-heading,
  // non-table-row lines.
  const lineFallback: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) { continue; }
    if (trimmed.startsWith('#')) { continue; }
    if (trimmed.startsWith('|')) { continue; }
    if (trimmed.startsWith('```')) { continue; }
    if (trimmed.startsWith('>')) { continue; }
    if (lineFallback.length >= MAX_SCRAPED_RULES) { truncated = true; break; }
    lineFallback.push(trimmed);
  }
  return { rules: lineFallback, truncated };
}

/**
 * Look for an explicit "Read full SKILL.md when:" line near the rules section
 * or anywhere in the body. Returns a default sentence if not found.
 */
function extractReadFullWhen(body: string): string {
  const m = body.match(/\*\*Read full SKILL\.md when\*\*:\s*([^\n]+)/i);
  if (m !== null) { return m[1].trim(); }
  return 'the compact rules above are insufficient (e.g. novel scenario, debugging, or the briefing tells you to load the full skill).';
}

/**
 * One-line purpose: take the first non-empty sentence from frontmatter
 * description, capped at ~140 chars.
 */
function distillPurpose(description: string | undefined): string {
  if (typeof description !== 'string' || description.trim().length === 0) {
    return '(no description in frontmatter)';
  }
  // Cut at first period followed by space, or hard cap at 140 chars.
  const trimmed = description.trim();
  const periodIdx = trimmed.search(/\.\s/);
  const first = periodIdx > 0 && periodIdx < 200 ? trimmed.slice(0, periodIdx + 1) : trimmed;
  if (first.length <= 140) { return first; }
  return `${first.slice(0, 137).trim()}...`;
}

// -----------------------------------------------------------------------------
// Per-skill processing
// -----------------------------------------------------------------------------

function processSkill(slug: string): SkillEntry {
  const skillPath = join(SKILLS_DIR, slug, 'SKILL.md');
  const text = readFileSync(skillPath, 'utf8');
  const { frontmatter, body } = splitFrontmatter(text);

  let strategy: Strategy = 'none';
  let rules: string[] = [];
  let truncated = false;

  const fmRules = rulesFromFrontmatter(frontmatter);
  if (fmRules !== null) {
    strategy = 'frontmatter';
    rules = fmRules;
    // Frontmatter rules are verbatim + uncapped: never truncated.
  }
  else {
    const a = extractStrategyA(body);
    if (a !== null && a.length > 0) {
      strategy = 'A';
      rules = a;
    }
    else {
      const b = extractStrategyB(body);
      if (b.rules.length > 0) {
        strategy = 'B';
        rules = b.rules;
        truncated = b.truncated;
      }
    }
  }

  const readFullWhen = extractReadFullWhen(body);
  const purpose = distillPurpose(frontmatter.description);

  vlog(`[${slug}] ${strategy === 'frontmatter' ? 'source=frontmatter' : `strategy=${strategy}`} rules=${rules.length}${truncated ? ' (truncated)' : ''}`);

  return {
    slug,
    // `/`-separated: this lands in the tracked REGISTRY.md, which
    // `skills:registry:check` compares as full text.
    path: relativePosix(REPO_ROOT, skillPath),
    frontmatter,
    purpose,
    rules,
    readFullWhen,
    strategy,
    truncated,
  };
}

// -----------------------------------------------------------------------------
// Render
// -----------------------------------------------------------------------------

/**
 * Banner stamped on every Strategy-B block, as its first line, so a block
 * pasted into a briefing carries its own warning even when the trailing
 * `Source: … · extraction strategy: B` footer is cropped.
 */
const LOW_CONFIDENCE_MARKER
  = '> ⚠ LOW-CONFIDENCE (extraction strategy B): bullets scraped without context — read the full SKILL.md before relying on any rule below.';

function renderEntry(entry: SkillEntry): string {
  const lines: string[] = [];
  lines.push(`## Skill: ${entry.slug}`);
  lines.push('');
  if (entry.strategy === 'B') {
    lines.push(LOW_CONFIDENCE_MARKER);
    lines.push('');
  }
  lines.push(`**Purpose**: ${entry.purpose}`);
  lines.push('');

  if (entry.rules.length === 0) {
    lines.push('**Compact Rules**: (none extracted — read full SKILL.md)');
  }
  else {
    lines.push('**Compact Rules**:');
    for (const r of entry.rules) {
      lines.push(`- ${r}`);
    }
    if (entry.truncated) {
      lines.push('- (truncated — read full SKILL.md for the rest)');
    }
  }
  lines.push('');
  lines.push(`**Read full SKILL.md when**: ${entry.readFullWhen}`);
  lines.push('');
  const strategyLabel = entry.strategy === 'frontmatter'
    ? 'source: frontmatter `compact_rules` (verbatim)'
    : `extraction strategy: ${entry.strategy}`;
  lines.push(`> Source: \`${entry.path}\` · phase: \`${entry.frontmatter.phase ?? 'unknown'}\` · kind: \`${entry.frontmatter.metadata?.kind ?? 'unknown'}\`${entry.frontmatter.metadata?.stage_owner ? ' · stage owner' : ''} · ${strategyLabel}`);
  return lines.join('\n');
}

function renderRegistry(entries: SkillEntry[]): string {
  const generated = new Date().toISOString();
  const header = [
    '# Skill Registry (auto-generated)',
    '',
    `> Generated: \`${generated}\``,
    '> Generator: `bun scripts/build-skill-registry.ts`',
    '> Protocol: `.agents/skills/agentic-qa-core/references/skill-resolver.md`',
    '',
    'This file is the per-session compact-rules cache for the Skill Resolver protocol.',
    'The orchestrator copies one or more `## Skill: <slug>` blocks below into every subagent briefing under `## Project Standards (auto-resolved)`.',
    'Subagents trust those compact rules and only read the full SKILL.md when explicitly instructed.',
    '',
    `Skills indexed: ${entries.length}`,
    '',
    '---',
    '',
  ].join('\n');

  const body = entries.map(renderEntry).join('\n\n---\n\n');
  return `${header}${body}\n`;
}

// -----------------------------------------------------------------------------
// Main
// -----------------------------------------------------------------------------

/**
 * Strip the volatile `Generated:` timestamp line so byte-level comparison in
 * `--check` mode ignores cosmetic drift from re-runs.
 */
function stripVolatile(text: string): string {
  return text.replace(/^> Generated: `[^`]+`\n/m, '> Generated: `<stripped>`\n');
}

function checkRegistry(freshOutput: string): number {
  const relPath = relative(REPO_ROOT, CACHE_FILE);
  if (!existsSync(CACHE_FILE)) {
    console.error(`❌ ${relPath} missing.`);
    console.error(`   Run: bun run skills:registry && git add ${relPath}`);
    return 1;
  }
  const existing = readFileSync(CACHE_FILE, 'utf8');
  if (stripVolatile(freshOutput) === stripVolatile(existing)) {
    console.log(`✅ ${relPath} is up to date.`);
    return 0;
  }
  console.error(`❌ ${relPath} is stale.`);
  console.error(`   Run: bun run skills:registry && git add ${relPath}`);
  return 1;
}

function main(): void {
  const flags = parseArgs(process.argv.slice(2));
  VERBOSE = flags.verbose;
  if (VERBOSE) { console.log(`[build-skill-registry] cwd=${REPO_ROOT}`); }

  const slugs = listSkillDirs();
  if (slugs.length === 0) {
    console.error(`FATAL: no SKILL.md found under ${relative(REPO_ROOT, SKILLS_DIR)}.`);
    process.exit(1);
  }

  const entries: SkillEntry[] = slugs.map(processSkill);
  const output = renderRegistry(entries);

  const summary = [
    `Indexed ${entries.length} skills`,
    `Source frontmatter: ${entries.filter(e => e.strategy === 'frontmatter').length}`,
    `Strategy A: ${entries.filter(e => e.strategy === 'A').length}`,
    `Strategy B: ${entries.filter(e => e.strategy === 'B').length}`,
    `No rules:   ${entries.filter(e => e.strategy === 'none').length}`,
    `Truncated:  ${entries.filter(e => e.truncated).length}`,
  ].join(' · ');

  if (flags.check) {
    process.exit(checkRegistry(output));
  }

  if (flags.dryRun) {
    console.log(`[dry-run] would write: ${relative(REPO_ROOT, CACHE_FILE)}`);
    console.log('---');
    console.log(output);
    console.log('---');
    console.log(summary);
    process.exit(0);
  }

  try {
    if (!existsSync(CACHE_DIR)) { mkdirSync(CACHE_DIR, { recursive: true }); }
    writeFileSync(CACHE_FILE, output, 'utf8');
  }
  catch (err) {
    console.error(`FATAL: cannot write ${relative(REPO_ROOT, CACHE_FILE)}: ${(err as Error).message}`);
    process.exit(1);
  }

  console.log(summary);
  if (VERBOSE) { console.log(`[build-skill-registry] wrote ${relative(REPO_ROOT, CACHE_FILE)}`); }
  // Touch statSync to satisfy linter that this import is used in some configs.
  void statSync;
  process.exit(0);
}

main();
