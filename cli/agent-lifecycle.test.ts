import type { ReportSink } from './lib/updater-types.ts';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { communitySkillStatus, diagnoseAgentCompatibility } from './doctor.ts';
import {
  addCommunitySkill,
  agentsWithFilesHere,
  buildCommunitySkillArgs,
  communityStepSummary,
  detectAgents,
  discoverRequiredEnvVars,
  ENGRAM_ANTIGRAVITY_MANUAL,
  ENGRAM_COPILOT_MANUAL,
  ENGRAM_PI_MANUAL,
  ENGRAM_PLUGIN_COMMANDS,
  engramAntigravityNotice,
  engramCopilotNotice,
  engramPiNotice,
  engramSetupArgs,
  failureReason,
  harnessOfAgent,
  mergedHarnesses,
  migrateAgentIds,
  offerEngramClaudePlugin,
  parseAgentsEnv,
  partitionDeclinedSkills,
  pendingUserSkills,
  PROJECT_LEVEL_SKILLS,
  PROJECT_SKILL_DESTINATION,
  remoteHeadRef,
  repairRepositoryCompatibility,
  skipDevLinkedSkill,
  USER_LEVEL_SKILLS,
} from './install.ts';
import { declaredMcpIds } from './lib/agent-compatibility-contracts.ts';
import {
  claudeSkillsAliasPlan,
  repairClaudeSkillsAlias,
} from './lib/agent-compatibility.ts';
import { isMaintainerCopy, isSchemaOwner } from './lib/agents-schema.ts';
import { COMPONENTS, makeAgentCompatibilityHook } from './update-boilerplate.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'agent lifecycle '));
  temporaryRoots.push(root);
  return root;
}

/**
 * Full `ReportSink` whose only live member is `step`, which records into
 * `steps`. Every other member throws instead of no-opping: the compatibility
 * hook is only allowed to report progress, so a call to `warn`, `confirm`, or
 * any picker is a behavioral regression the test must fail on, not swallow.
 */
function recordingSink(steps: string[]): ReportSink {
  const forbidden = (member: string) => (): never => {
    throw new Error(`makeAgentCompatibilityHook must not call sink.${member}()`);
  };
  return {
    phase: forbidden('phase'),
    subphase: forbidden('subphase'),
    step: message => steps.push(message),
    warn: forbidden('warn'),
    error: forbidden('error'),
    spinner: forbidden('spinner'),
    confirm: forbidden('confirm'),
    pickScopes: forbidden('pickScopes'),
    pickFiles: forbidden('pickFiles'),
    pickIgnoreLines: forbidden('pickIgnoreLines'),
    resolveDiverged: forbidden('resolveDiverged'),
    confirmDelete: forbidden('confirmDelete'),
  };
}

function copyPath(root: string, relativePath: string): void {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(join(REPO_ROOT, relativePath), destination, { recursive: true });
}

/**
 * A project on one harness deletes the other harnesses' files (ADR-0012), so
 * the fixture copies what this checkout has, and a test that reads a dropped
 * harness skips.
 */
const HAS_CODEX = existsSync(join(REPO_ROOT, '.codex/hooks.json')) && existsSync(join(REPO_ROOT, '.codex/config.toml'));
const HAS_CLAUDE = existsSync(join(REPO_ROOT, '.claude/settings.json'));
const HAS_ALL_HARNESSES = HAS_CODEX && existsSync(join(REPO_ROOT, 'opencode.jsonc')) && existsSync(join(REPO_ROOT, '.mcp.json'));
/**
 * The boilerplate's own checkout: the package name AND the maintainer sentinel
 * (the same test `contractsEnforced` makes). A downstream project declares its
 * own MCP servers, so an assertion on the boilerplate's exact set skips there.
 */
const yamlPath = join(REPO_ROOT, '.agents/project.yaml');
const MAINTAINER_CHECKOUT = isSchemaOwner(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
  && existsSync(yamlPath) && isMaintainerCopy(readFileSync(yamlPath, 'utf8'));

function compatibilityFixture(): string {
  const root = temporaryRoot();
  for (const path of [
    'AGENTS.md',
    '.agents/skills/project-context/SKILL.md',
    '.agents/hooks/personality-reinject.mjs',
    '.agents/hooks/secret-block.mjs',
    '.agents/hooks/secret-block-antigravity.mjs',
    '.agents/hooks/secret-block.mjs',
    '.claude/settings.json',
    '.opencode/plugins/personality-reinject.js',
    '.pi/extensions/agentic-qa.js',
    '.codex/hooks.json',
    '.codex/config.toml',
    '.mcp.json',
    'opencode.jsonc',
    '.pi/mcp.json',
    '.agents/mcp_config.json',
    '.agents/hooks.json',
    '.github/mcp.json',
    '.github/hooks/agentic-qa.json',
  ].filter(path => existsSync(join(REPO_ROOT, path)))) { copyPath(root, path); }
  return root;
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root) { rmSync(root, { recursive: true, force: true }); }
  }
});

describe('installer Codex lifecycle', () => {
  test('parses Codex, deduplicates agents, and migrates legacy state values', () => {
    expect(parseAgentsEnv('codex,claude-code,codex,unknown,opencode')).toEqual([
      'codex',
      'claude-code',
      'opencode',
    ]);
    expect(migrateAgentIds(['claude-code', 'opencode'])).toEqual(['claude-code', 'opencode']);
    expect(migrateAgentIds(['codex', 'unknown'])).toEqual(['codex']);
  });

  test('distinguishes Codex CLI detection from Desktop repository configuration', async () => {
    const root = temporaryRoot();
    mkdirSync(join(root, '.codex'), { recursive: true });
    writeFileSync(join(root, '.codex/config.toml'), '[shell_environment_policy]\ninherit = "core"\n');
    const detected = await detectAgents({
      home: join(root, 'home'),
      root,
      binaryExists: binary => binary === 'codex',
    });

    expect(detected).toEqual({
      claudeCode: false,
      opencode: false,
      codexCli: true,
      codexConfigured: true,
      pi: false,
      antigravity: false,
      copilot: false,
    });
  });

  test('detects Antigravity by its agy binary or by ~/.gemini/antigravity-cli, and only then', async () => {
    const root = temporaryRoot();
    const base = { root, binaryExists: () => false };
    expect((await detectAgents({ ...base, home: join(root, 'home') })).antigravity).toBe(false);
    expect((await detectAgents({ ...base, home: join(root, 'home'), binaryExists: binary => binary === 'agy' })).antigravity).toBe(true);
    mkdirSync(join(root, 'home', '.gemini', 'antigravity-cli'), { recursive: true });
    expect((await detectAgents({ ...base, home: join(root, 'home') })).antigravity).toBe(true);
  });

  test('Antigravity is an agent id of its own, mapped to its own harness', () => {
    expect(parseAgentsEnv('antigravity,claude-code,antigravity')).toEqual(['antigravity', 'claude-code']);
    expect(migrateAgentIds(['antigravity', 'unknown', 'pi'])).toEqual(['antigravity', 'pi']);
    expect(harnessOfAgent('antigravity')).toBe('antigravity');
    expect(mergedHarnesses(['claude'], ['claude-code', 'antigravity'])).toEqual(['claude', 'antigravity']);
  });

  test('detects Copilot CLI by its binary or by ~/.copilot, and only then', async () => {
    const root = temporaryRoot();
    const base = { root, binaryExists: () => false };
    expect((await detectAgents({ ...base, home: join(root, 'home') })).copilot).toBe(false);
    expect((await detectAgents({ ...base, home: join(root, 'home'), binaryExists: binary => binary === 'copilot' })).copilot).toBe(true);
    mkdirSync(join(root, 'home', '.copilot'), { recursive: true });
    expect((await detectAgents({ ...base, home: join(root, 'home') })).copilot).toBe(true);
  });

  test('Copilot CLI is an agent id of its own, mapped to its own harness', () => {
    expect(parseAgentsEnv('copilot,claude-code,copilot')).toEqual(['copilot', 'claude-code']);
    expect(migrateAgentIds(['copilot', 'unknown', 'pi'])).toEqual(['copilot', 'pi']);
    expect(harnessOfAgent('copilot')).toBe('copilot');
    expect(mergedHarnesses(['claude'], ['claude-code', 'copilot'])).toEqual(['claude', 'copilot']);
  });

  test('keeps project skills in the canonical store only, never the every-agent fan-out, and maps global skills to every harness', () => {
    const item = { package: 'owner/repo', skill: 'example' };
    expect(PROJECT_SKILL_DESTINATION).toBe('.agents/skills');
    expect(buildCommunitySkillArgs(item, 'project', ['claude-code', 'opencode', 'codex']))
      .toEqual(['skills', 'add', 'owner/repo', '--skill', 'example', '--agent', 'universal', '--yes']);
    expect(buildCommunitySkillArgs({ package: 'owner/all', skill: '*' }, 'project', ['codex']))
      .toEqual(['skills', 'add', 'owner/all', '--agent', 'universal', '--yes']);
    expect(buildCommunitySkillArgs(item, 'global', ['claude-code', 'opencode', 'codex']))
      .toEqual([
        'skills',
        'add',
        'owner/repo',
        '--skill',
        'example',
        '--global',
        '--agent',
        'claude-code',
        '--agent',
        'opencode',
        '--agent',
        'codex',
        '--yes',
      ]);
  });

  const agentFlags = (args: string[]): string[] => args.filter((_, index) => args[index - 1] === '--agent');

  test('maps each installer agent to the IDs the skills CLI accepts', () => {
    const item = { package: 'owner/repo', skill: 'example' };
    expect(agentFlags(buildCommunitySkillArgs(item, 'global', ['copilot']))).toEqual(['github-copilot']);
    expect(agentFlags(buildCommunitySkillArgs(item, 'global', ['antigravity']))).toEqual(['antigravity', 'antigravity-cli']);
    expect(agentFlags(buildCommunitySkillArgs(item, 'global', ['claude-code', 'opencode', 'codex', 'pi', 'antigravity', 'copilot'])))
      .toEqual(['claude-code', 'opencode', 'codex', 'pi', 'antigravity', 'antigravity-cli', 'github-copilot']);
    expect(agentFlags(buildCommunitySkillArgs(item, 'global', ['copilot', 'copilot']))).toEqual(['github-copilot']);
  });

  test('a user-level install with no agent never calls the skills CLI', async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };

    const skipped = await addCommunitySkill({ package: 'owner/repo', skill: 'plain' }, 'global', [], run, temporaryRoot(), {});
    expect(skipped).toEqual({ devLinks: [], result: null });
    expect(calls).toEqual([]);
  });

  test('a rejected agent ID is the reported failure reason, not the list of valid ones', () => {
    expect(failureReason('Invalid agents: copilot\nValid agents: aider-desk, amp, antigravity\n')).toBe('Invalid agents: copilot');
  });

  test('a symlinked skill is not passed to `skills add`', async () => {
    const home = temporaryRoot();
    const checkout = temporaryRoot();
    mkdirSync(join(home, '.agents/skills'), { recursive: true });
    symlinkSync(checkout, join(home, '.agents/skills/linked'), 'dir');
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };

    const skipped = await addCommunitySkill({ package: 'owner/repo', skill: 'linked' }, 'global', ['codex'], run, home, {});
    expect(skipped).toEqual({ devLinks: [join(home, '.agents/skills/linked')], result: null });
    expect(calls).toEqual([]);

    await addCommunitySkill({ package: 'owner/repo', skill: 'plain' }, 'global', ['codex'], run, home, {});
    expect(calls).toEqual([['skills', 'add', 'owner/repo', '--skill', 'plain', '--global', '--agent', 'codex', '--yes']]);
  });

  test('a skipped development link is named, recorded as skipped and counted', () => {
    const state: Parameters<typeof skipDevLinkedSkill>[0] = { skills: {} };
    const warnings: string[] = [];
    const link = '/home/u/.codeium/windsurf/skills/linked';

    skipDevLinkedSkill(state, 'community:global:owner/repo@linked', 'owner/repo@linked', [link], { warn: message => warnings.push(message) });
    expect(state.skills).toEqual({ 'community:global:owner/repo@linked': 'skipped' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^owner\/repo@linked: .*(development link|enlace de desarrollo).*`skills add`/);
    expect(warnings[0]).toEndWith(link);

    expect(communityStepSummary(2, 1, 3, 'your user').status).toBe('ok');
    expect(communityStepSummary(2, 1, 3, 'your user').note).toMatch(/^2 (of|de) 3 .* 1 (skipped, development link|omitida\(s\) por enlace de desarrollo)$/);
    expect(communityStepSummary(1, 1, 3, 'your user').status).toBe('warn');
    expect(communityStepSummary(3, 0, 3, 'your user').note).toEndWith('your user');
  });

  test('the Pi Engram line is owed to every run with a Pi agent, a mixed one included', () => {
    expect(engramPiNotice(['claude-code', 'pi'])).toContain(ENGRAM_PI_MANUAL);
    expect(engramPiNotice(['pi'])).toContain(ENGRAM_PI_MANUAL);
    expect(engramPiNotice(['claude-code', 'codex'])).toBeNull();
    expect(engramPiNotice(['copilot'])).toBeNull();
  });

  test('the Copilot Engram line is owed to every run with a Copilot agent, and only to those', () => {
    expect(engramCopilotNotice(['claude-code', 'copilot'])).toContain(ENGRAM_COPILOT_MANUAL);
    expect(engramCopilotNotice(['copilot'])).toContain('~/.copilot/mcp-config.json');
    expect(engramCopilotNotice(['claude-code', 'codex', 'pi'])).toBeNull();
    expect(JSON.parse(ENGRAM_COPILOT_MANUAL)).toEqual({ mcpServers: { engram: { type: 'local', command: 'engram', args: ['mcp', '--tools=agent'], tools: ['*'] } } });
  });

  test('the Antigravity Engram line is owed to every run with an Antigravity agent, and only to those', () => {
    expect(engramAntigravityNotice(['claude-code', 'antigravity'])).toContain(ENGRAM_ANTIGRAVITY_MANUAL);
    expect(engramAntigravityNotice(['antigravity'])).toContain('~/.gemini/config/mcp_config.json');
    expect(engramAntigravityNotice(['claude-code', 'codex', 'pi'])).toBeNull();
    expect(engramPiNotice(['antigravity'])).toBeNull();
  });

  test('wires Engram per agent with engram setup, slim protocol on Claude Code only', () => {
    expect(ENGRAM_PI_MANUAL).toContain('--exposure deferred');
    expect(engramSetupArgs('claude-code')).toEqual(['setup', 'claude-code', '--protocol=slim']);
    expect(engramSetupArgs('opencode')).toEqual(['setup', 'opencode']);
    expect(engramSetupArgs('codex')).toEqual(['setup', 'codex']);
  });

  describe('offerEngramClaudePlugin', () => {
    function fakeClaude(results: Record<string, boolean> = {}) {
      const calls: string[][] = [];
      const run = (args: string[]) => {
        calls.push(args);
        return { ok: results[args.join(' ')] ?? true, stderr: 'boom' };
      };
      return { calls, run };
    }
    const yes = async () => true;

    test('installs the marketplace then the plugin after a yes', async () => {
      const claude = fakeClaude();
      const outcome = await offerEngramClaudePlugin({ nonInteractive: false, hasClaude: () => true, confirm: yes, run: claude.run });
      expect(outcome).toBe('installed');
      expect(claude.calls).toEqual(ENGRAM_PLUGIN_COMMANDS);
    });

    test('never runs the binary in non-interactive mode, nor asks', async () => {
      const claude = fakeClaude();
      let asked = false;
      const outcome = await offerEngramClaudePlugin({ nonInteractive: true, hasClaude: () => true, confirm: async () => { asked = true; return true; }, run: claude.run });
      expect(outcome).toBe('skipped-non-interactive');
      expect(asked).toBe(false);
      expect(claude.calls).toEqual([]);
    });

    test('runs nothing when declined or when the claude CLI is missing', async () => {
      const claude = fakeClaude();
      expect(await offerEngramClaudePlugin({ nonInteractive: false, hasClaude: () => true, confirm: async () => false, run: claude.run })).toBe('declined');
      expect(await offerEngramClaudePlugin({ nonInteractive: false, hasClaude: () => false, confirm: yes, run: claude.run })).toBe('no-claude-cli');
      expect(claude.calls).toEqual([]);
    });

    test('an already-registered marketplace does not block the install; a failed install is reported, never thrown', async () => {
      const marketplaceFails = fakeClaude({ 'plugin marketplace add Gentleman-Programming/engram': false });
      expect(await offerEngramClaudePlugin({ nonInteractive: false, hasClaude: () => true, confirm: yes, run: marketplaceFails.run })).toBe('installed');
      const installFails = fakeClaude({ 'plugin install engram@engram': false });
      expect(await offerEngramClaudePlugin({ nonInteractive: false, hasClaude: () => true, confirm: yes, run: installFails.run })).toBe('failed');
    });
  });

  test.skipIf(!HAS_ALL_HARNESSES || !MAINTAINER_CHECKOUT)('discovers the MCP environment contracts from the loader filter on every host, and exposes launch guidance', async () => {
    // Each server names what it reads in its `.env` loader's `--filter`, the
    // same list on every host: the six DBHUB_* dbhub.toml interpolates,
    // the OpenAPI pair. None is core scope (project or
    // tooling), so the installer defers them to `bun run setup:doctor` instead
    // of prompting. No remote server's key appears: those run at harness level.
    const expected = [
      'API_BASE_URL',
      'DBHUB_DATABASE',
      'DBHUB_HOST',
      'DBHUB_PASSWORD',
      'DBHUB_PORT',
      'DBHUB_TYPE',
      'DBHUB_USER',
      'OPENAPI_SPEC_PATH',
    ];
    expect(await discoverRequiredEnvVars(['codex'], REPO_ROOT)).toEqual(expected);
    expect(await discoverRequiredEnvVars(['claude-code'], REPO_ROOT)).toEqual(expected);
    expect(await discoverRequiredEnvVars(['opencode'], REPO_ROOT)).toEqual(expected);
  });
});

describe('installer harness selection (ADR-0012)', () => {
  test('the selection is added to the declared list, never shrinks it', () => {
    expect(mergedHarnesses([], ['claude-code'])).toEqual(['claude']);
    expect(mergedHarnesses(['codex', 'claude'], ['claude-code', 'opencode'])).toEqual(['codex', 'claude', 'opencode']);
    expect(mergedHarnesses(['opencode'], [])).toEqual(['opencode']);
  });
});

describe('compatibility repair lifecycle', () => {
  test('constructs portable POSIX and Windows alias plans', () => {
    const root = temporaryRoot();
    expect(claudeSkillsAliasPlan(root, 'linux')).toMatchObject({
      target: '../.agents/skills',
      type: 'symlink',
    });
    expect(claudeSkillsAliasPlan(root, 'win32')).toMatchObject({
      target: join(root, '.agents', 'skills'),
      type: 'junction',
    });
  });

  test.skipIf(!HAS_CLAUDE)('refuses to replace a real Claude skills directory', () => {
    const root = compatibilityFixture();
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    writeFileSync(join(root, '.claude/skills/owned.txt'), 'preserve me\n');

    expect(() => repairClaudeSkillsAlias(root, 'linux')).toThrow('Refusing to replace');
    expect(readFileSync(join(root, '.claude/skills/owned.txt'), 'utf8')).toBe('preserve me\n');
  });

  test.skipIf(!HAS_CLAUDE)('reclaims the skills CLI per-skill symlink shim without losing a skill body', () => {
    // `bunx skills add` (project level) writes the body to .agents/skills/<slug>/ and then
    // creates .claude/skills/ as a REAL directory of per-skill symlinks. `bun setup`
    // installs community skills BEFORE repairing compatibility, so this is what a clean
    // clone actually looks like at repair time. Refusing here aborted the install.
    const root = compatibilityFixture();
    mkdirSync(join(root, '.agents/skills/playwright-cli'), { recursive: true });
    writeFileSync(join(root, '.agents/skills/playwright-cli/SKILL.md'), 'body\n');
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    symlinkSync('../../.agents/skills/playwright-cli', join(root, '.claude/skills/playwright-cli'), 'dir');

    expect(repairClaudeSkillsAlias(root, 'linux')).toMatchObject({
      target: '../.agents/skills',
      status: 'repaired',
    });
    // The body survives and is still reachable through the directory-level alias.
    expect(readFileSync(join(root, '.agents/skills/playwright-cli/SKILL.md'), 'utf8')).toBe('body\n');
    expect(readFileSync(join(root, '.claude/skills/playwright-cli/SKILL.md'), 'utf8')).toBe('body\n');
    expect(repairClaudeSkillsAlias(root, 'linux').status).toBe('valid');
  });

  test.skipIf(!HAS_CLAUDE)('still refuses a shim directory that also holds real content', () => {
    const root = compatibilityFixture();
    mkdirSync(join(root, '.agents/skills/playwright-cli'), { recursive: true });
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    symlinkSync('../../.agents/skills/playwright-cli', join(root, '.claude/skills/playwright-cli'), 'dir');
    writeFileSync(join(root, '.claude/skills/hand-written.md'), 'mine\n');

    expect(() => repairClaudeSkillsAlias(root, 'linux')).toThrow('Refusing to replace');
    expect(readFileSync(join(root, '.claude/skills/hand-written.md'), 'utf8')).toBe('mine\n');
  });

  test.skipIf(!HAS_CLAUDE)('refuses a symlink shim pointing outside the canonical skills store', () => {
    const root = compatibilityFixture();
    mkdirSync(join(root, 'elsewhere/rogue'), { recursive: true });
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    symlinkSync('../../elsewhere/rogue', join(root, '.claude/skills/rogue'), 'dir');

    expect(() => repairClaudeSkillsAlias(root, 'linux')).toThrow('Refusing to replace');
  });

  test.skipIf(!HAS_CLAUDE)('the updater hook reports a refused alias as a step and a broken contract, not as a thrown hook', async () => {
    const root = compatibilityFixture();
    mkdirSync(join(root, '.claude/skills/own'), { recursive: true });
    writeFileSync(join(root, '.claude/skills/own/SKILL.md'), 'mine\n');
    const steps: string[] = [];
    await makeAgentCompatibilityHook(recordingSink(steps), root)({ applied: [] } as never);
    expect(steps.at(-1)).toContain('no se pudo reparar: Refusing to replace');
    expect(steps.join('\n')).not.toContain('Compatibilidad lista');
  });

  test.skipIf(!HAS_CLAUDE)('installer and updater repairs are idempotent', async () => {
    const root = compatibilityFixture();
    const first = repairRepositoryCompatibility(root, 'linux');
    const second = repairRepositoryCompatibility(root, 'linux');
    expect(first.alias?.status).toBe('created');
    expect(second).toMatchObject({ shadowingCommandsMoved: [], alias: { status: 'valid' } });

    const steps: string[] = [];
    const hook = makeAgentCompatibilityHook(recordingSink(steps), root);
    await hook({ applied: [] } as never);
    await hook({ applied: [] } as never);
    expect(steps.at(-1)).toBe('Compatibilidad lista: alias valid.');
  });
});

describe('doctor and updater parity', () => {
  test.skipIf(!HAS_CLAUDE || !HAS_CODEX)('reports file correctness separately from Codex trust and CLI availability', () => {
    const root = compatibilityFixture();
    repairRepositoryCompatibility(root, 'linux');
    const diagnostic = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false, codexTrustStatus: 'hooks-untrusted' });

    expect(diagnostic.file_correct).toBe(true);
    expect(diagnostic.errors).toEqual([]);
    expect(diagnostic.errors_by_surface).toEqual([]);
    expect(diagnostic.alias.status).toBe('valid');
    // Derived from `.mcp.json`, never a literal count: a downstream project
    // with more servers passes unchanged.
    expect(diagnostic.mcp).toMatchObject({ expected_servers: declaredMcpIds(root).length, parity: true });
    expect(diagnostic.codex).toMatchObject({
      cli_detected: false,
      repository_configured: true,
      desktop_uses_repository_config: true,
      trust_required: true,
      trust_status: 'hooks-untrusted',
    });
  });

  test.skipIf(!HAS_CLAUDE || !HAS_CODEX)('reports the Antigravity files and rows only for a project that uses Antigravity', () => {
    const root = compatibilityFixture();
    repairRepositoryCompatibility(root, 'linux');
    const used = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false });
    if (existsSync(join(root, '.agents/mcp_config.json'))) {
      expect(used.antigravity).toMatchObject({ mcp_config_exists: true, adapter_exists: true });
      expect(used.hooks.antigravity).toBe(true);
      expect(used.mcp.antigravity).toBe(true);
    }
    rmSync(join(root, '.agents/mcp_config.json'), { force: true });
    rmSync(join(root, '.agents/hooks.json'), { force: true });
    const dropped = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false });
    expect(dropped.antigravity).toMatchObject({ mcp_config_exists: false, adapter_exists: false, trust_status: 'unknown' });
    expect(dropped.hooks.antigravity).toBe(true);
    expect(dropped.mcp.antigravity).toBe(true);
    expect(dropped.harnesses).not.toContain('antigravity');
  });

  test.skipIf(!HAS_CLAUDE || !HAS_CODEX)('reports the Copilot files and rows only for a project that uses Copilot', () => {
    const root = compatibilityFixture();
    repairRepositoryCompatibility(root, 'linux');
    const used = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false });
    if (existsSync(join(root, '.github/mcp.json'))) {
      expect(used.copilot).toMatchObject({ mcp_config_exists: true, adapter_exists: true });
      expect(used.hooks.copilot).toBe(true);
      expect(used.mcp.copilot).toBe(true);
    }
    rmSync(join(root, '.github'), { recursive: true, force: true });
    const dropped = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false });
    expect(dropped.copilot).toMatchObject({ mcp_config_exists: false, adapter_exists: false, trust_status: 'unknown' });
    expect(dropped.hooks.copilot).toBe(true);
    expect(dropped.mcp.copilot).toBe(true);
    expect(dropped.harnesses).not.toContain('copilot');
  });

  test.skipIf(!HAS_CLAUDE || !HAS_CODEX)('reports a missing alias and grouped errors without throwing', () => {
    const root = compatibilityFixture();
    repairRepositoryCompatibility(root, 'linux');
    rmSync(join(root, '.claude/skills'));
    rmSync(join(root, '.codex/hooks.json'));

    const diagnostic = diagnoseAgentCompatibility(root, { platform: 'linux', codexCliDetected: false });
    expect(diagnostic.file_correct).toBe(false);
    expect(diagnostic.alias.status).toBe('missing');
    expect(diagnostic.instructions.claude_alias).toBe(false);
    expect(diagnostic.hooks.codex).toBe(false);
    expect(diagnostic.errors_by_surface.map(bucket => bucket.group)).toEqual(['alias', 'hooks']);
    expect(diagnostic.errors_by_surface[1].errors).toEqual(['Hook compatibility file missing: .codex/hooks.json']);
  });

  test('updater owns every canonical source and generated adapter family', () => {
    const paths = COMPONENTS.flatMap(component => component.paths);
    expect(paths).toContain('.agents/skills');
    expect(paths).toContain('.agents/hooks');
    // The alias wrappers are retired: harness command dirs are the project's own.
    expect(paths).not.toContain('.claude/commands');
    expect(paths).not.toContain('.opencode/commands');
    expect(paths).toContain('.opencode/plugins');
    expect(paths).toContain('.codex');
    // Since 8.2 `agent-root-config` delivers `.claude/settings.json` once and
    // then leaves it to the project (watchlist). `CLAUDE.md` is not shipped at all
    // (Claude Code reads AGENTS.md natively) and `.mcp.json` / `opencode.jsonc` are watchlisted
    // project registries, so no component may sync any of the three.
    const rootFiles = COMPONENTS.find(component => component.name === 'agent-root-config');
    expect(rootFiles).toMatchObject({ type: 'file-list', paths: ['.claude'], bootstrapOnly: true });
    expect(rootFiles?.files).toEqual(['settings.json']);
    const syncedFiles = COMPONENTS.flatMap(component => component.files ?? []);
    for (const never of ['CLAUDE.md', '.mcp.json', 'opencode.jsonc']) {
      expect(syncedFiles).not.toContain(never);
    }
  });
});

// ---------------------------------------------------------------------------
// T3 community skills. Installed once at scaffold time, gitignored, and
// outside the updater's surface — so without this reporting a project runs its
// scaffold-day copy forever with no signal. Reporting only: no reinstall path,
// because an overwrite of a gitignored skill has no backup to restore from.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// T4 user-level skills: a per-skill multiselect. An unchecked skill is stored as
// declined and stays out of every later offer, a forced re-run included.
// ---------------------------------------------------------------------------

describe('user-level skill selection', () => {
  test('a declined skill is held back; the rest are offered in list order', () => {
    const [first, second, ...rest] = USER_LEVEL_SKILLS;
    const { offered, declined } = partitionDeclinedSkills(USER_LEVEL_SKILLS, {
      [`community:global:${first.skill}`]: 'declined',
      [`community:global:${second.skill}`]: 'installed',
    });
    expect(declined).toEqual([first]);
    expect(offered).toEqual([second, ...rest]);
  });

  test('a project-level decline does not hide the user-level skill of the same slug', () => {
    const [first] = USER_LEVEL_SKILLS;
    const { declined } = partitionDeclinedSkills(USER_LEVEL_SKILLS, { [`community:project:${first.skill}`]: 'declined' });
    expect(declined).toEqual([]);
  });

  test('skills with no state entry or a failed one are pending', () => {
    const [first, second, third, ...rest] = USER_LEVEL_SKILLS;
    const pending = pendingUserSkills(USER_LEVEL_SKILLS, {
      [`community:global:${first.skill}`]: 'declined',
      [`community:global:${second.skill}`]: 'installed',
      [`community:global:${third.skill}`]: 'failed',
    });
    expect(pending).toEqual([third, ...rest]);
  });

  test('retired skills stay out of the user-level list', () => {
    const slugs = USER_LEVEL_SKILLS.map(item => item.skill);
    expect(slugs).not.toContain('bun');
    expect(slugs).not.toContain('brainstorming');
  });
});

describe('agentsWithFilesHere (nobody to ask)', () => {
  const repo = (files: string[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'agents-here-'));
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), '{}\n');
    }
    return root;
  };

  test('a detected agent whose harness has no file here is skipped', () => {
    expect(agentsWithFilesHere(['claude-code', 'pi'], repo(['.mcp.json']))).toEqual(['claude-code']);
  });

  test('a fresh scaffold has every file, so nothing is skipped', () => {
    expect(agentsWithFilesHere(['claude-code', 'pi'], repo(['.mcp.json', '.pi/mcp.json']))).toEqual(['claude-code', 'pi']);
  });

  test('Pi runtime state alone does not count', () => {
    expect(agentsWithFilesHere(['claude-code', 'pi'], repo(['.mcp.json', '.pi/loops/x.json']))).toEqual(['claude-code']);
  });

  test('Antigravity counts through its two files, never through the rest of .agents/', () => {
    expect(agentsWithFilesHere(['claude-code', 'antigravity'], repo(['.mcp.json', '.agents/skills/x/SKILL.md']))).toEqual(['claude-code']);
    expect(agentsWithFilesHere(['claude-code', 'antigravity'], repo(['.mcp.json', '.agents/mcp_config.json']))).toEqual(['claude-code', 'antigravity']);
  });

  test('Copilot counts through its two files, never through the rest of .github/', () => {
    expect(agentsWithFilesHere(['claude-code', 'copilot'], repo(['.mcp.json', '.github/workflows/build.yml']))).toEqual(['claude-code']);
    expect(agentsWithFilesHere(['claude-code', 'copilot'], repo(['.mcp.json', '.github/mcp.json']))).toEqual(['claude-code', 'copilot']);
  });

  test('a repo with no harness file keeps what was detected', () => {
    expect(agentsWithFilesHere(['pi'], repo([]))).toEqual(['pi']);
  });
});

describe('community skill version reporting', () => {
  const SHA = 'a'.repeat(40);
  const OTHER = 'b'.repeat(40);

  test('reads the remote HEAD from one ls-remote, no clone', () => {
    const calls: string[][] = [];
    const run = (binary: string, args: string[]): { ok: boolean, stdout: string } => {
      calls.push([binary, ...args]);
      return { ok: true, stdout: `${SHA}\tHEAD\n` };
    };

    expect(remoteHeadRef('https://github.com/microsoft/playwright-cli', run)).toBe(SHA);
    expect(calls).toEqual([['git', 'ls-remote', 'https://github.com/microsoft/playwright-cli', 'HEAD']]);
  });

  test('an unreachable or nonsense remote yields null, never a stale sha', () => {
    expect(remoteHeadRef('x', () => ({ ok: false, stdout: '' }))).toBeNull();
    expect(remoteHeadRef('x', () => ({ ok: true, stdout: '' }))).toBeNull();
    expect(remoteHeadRef('x', () => ({ ok: true, stdout: 'not-a-sha\tHEAD\n' }))).toBeNull();
  });

  test('ignorance never reads as current', () => {
    expect(communitySkillStatus(false, SHA, SHA)).toBe('not-installed');
    expect(communitySkillStatus(true, null, SHA)).toBe('untracked');
    expect(communitySkillStatus(true, SHA, null)).toBe('unknown');
  });

  test('compares the recorded baseline against the remote head', () => {
    expect(communitySkillStatus(true, SHA, SHA)).toBe('current');
    expect(communitySkillStatus(true, SHA, OTHER)).toBe('outdated');
  });

  test('every declared T3 skill carries the package the baseline is recorded against', () => {
    expect(PROJECT_LEVEL_SKILLS.length).toBeGreaterThan(0);
    for (const item of PROJECT_LEVEL_SKILLS) {
      expect(item.package).toMatch(/^https?:\/\//);
      expect(item.skill).toBeTruthy();
    }
  });
});
