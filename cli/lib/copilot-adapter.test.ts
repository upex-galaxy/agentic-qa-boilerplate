/**
 * The GitHub Copilot CLI adapter: the shared emitter, the doc-contract hook
 * and the secret block, each driven the way `.github/hooks/agentic-qa.json`
 * runs them. Output shapes follow docs.github.com, 2026-12-18; nothing here was
 * run against a live Copilot, so every Copilot-side name (tool names, the
 * `source` values) is UNVERIFIED and the tests pin only this repo's reading.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import { isCopilotRunningClaudeRegistration as docContractsGuard } from '../../.agents/hooks/doc-contracts.mjs';
import {
  COPILOT_ADAPTER_FILE,
  isCopilotRunningClaudeRegistration as emitterGuard,
  flagValue,
  renderCopilotOutput,
} from '../../.agents/hooks/personality-reinject.mjs';
import { copilotSecretBlockReason, renderCopilotDecision } from '../../.agents/hooks/secret-block.mjs';

const REPO_ROOT = resolve(import.meta.dir, '..', '..');
const HOOKS = join(REPO_ROOT, '.agents', 'hooks');
const NODE_BINARY = Bun.which('node') ?? 'node';
const GIT_PROMPT = 'commit and push this to the branch';
const roots: string[] = [];

afterAll(() => {
  while (roots.length > 0) { rmSync(roots.pop()!, { recursive: true, force: true }); }
});

function checkout(withAdapter: boolean): string {
  const root = mkdtempSync(join(tmpdir(), 'copilot guard '));
  roots.push(root);
  mkdirSync(join(root, '.git'), { recursive: true });
  if (withAdapter) {
    mkdirSync(dirname(join(root, COPILOT_ADAPTER_FILE)), { recursive: true });
    writeFileSync(join(root, COPILOT_ADAPTER_FILE), '{}\n');
  }
  return root;
}

const sessionId = (): string => `copilot-adapter-test-${crypto.randomUUID()}`;

function render(event: string, hookInput: Record<string, unknown>): string {
  return renderCopilotOutput({ event, hookInput: { cwd: REPO_ROOT, ...hookInput }, repoRoot: REPO_ROOT, env: { HOME: tmpdir() } });
}

function parse(output: string): Record<string, unknown> {
  expect(output.endsWith('\n')).toBe(true);
  return JSON.parse(output) as Record<string, unknown>;
}

describe('Copilot emitter: sessionStart', () => {
  test('prints top-level additionalContext with the identity line, never hookSpecificOutput', () => {
    const id = sessionId();
    const out = parse(render('sessionStart', { sessionId: id, source: 'startup' }));
    expect(Object.keys(out)).toEqual(['additionalContext']);
    expect(out.additionalContext).toContain(`session=${id} harness=copilot`);
    expect(out.additionalContext).toContain('AGENT IDENTITY:');
  });

  test('a camelCase sessionId is the session, a snake_case one is not read', () => {
    const out = parse(render('sessionStart', { session_id: 'wrong-id', sessionId: 'right-id', source: 'resume' }));
    expect(out.additionalContext).toContain('session=right-id harness=copilot');
  });

  test('source "new" re-arms the routes, "resume" keeps them', () => {
    const id = sessionId();
    expect(parse(render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT })).modifiedTransformedPrompt).toContain('agent-git.md');
    render('sessionStart', { sessionId: id, source: 'resume' });
    expect(parse(render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT })).modifiedTransformedPrompt).not.toContain('agent-git.md');
    render('sessionStart', { sessionId: id, source: 'new' });
    expect(parse(render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT })).modifiedTransformedPrompt).toContain('agent-git.md');
  });
});

describe('Copilot emitter: userPromptTransformed', () => {
  test('rewrites the model-facing prompt: the transformed text, then the context lines', () => {
    const id = sessionId();
    const out = parse(render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT, transformedPrompt: 'EXPANDED SKILL BODY' }));
    expect(Object.keys(out)).toEqual(['modifiedTransformedPrompt']);
    const prompt = out.modifiedTransformedPrompt as string;
    expect(prompt.startsWith('EXPANDED SKILL BODY\n\n')).toBe(true);
    expect(prompt).toContain(`session=${id} harness=copilot`);
    expect(prompt).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });

  test('classifies the raw prompt, never the transformed body', () => {
    const out = parse(render('userPromptTransformed', { sessionId: sessionId(), prompt: 'hello', transformedPrompt: GIT_PROMPT }));
    expect(out.modifiedTransformedPrompt).not.toContain('ROUTE: read');
  });

  test('falls back to the raw prompt when no transformed text arrives', () => {
    const out = parse(render('userPromptTransformed', { sessionId: sessionId(), prompt: 'hello' }));
    expect((out.modifiedTransformedPrompt as string).startsWith('hello\n\n')).toBe(true);
  });

  test('userPromptSubmitted and unknown events print nothing: they cannot inject', () => {
    expect(render('userPromptSubmitted', { sessionId: sessionId(), prompt: GIT_PROMPT })).toBe('');
    expect(render('', { sessionId: sessionId(), prompt: GIT_PROMPT })).toBe('');
    expect(render('sessionEnd', { sessionId: sessionId() })).toBe('');
  });
});

describe('Copilot emitter: postToolUse and preCompact', () => {
  const shell = { toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls' }), toolResult: { resultType: 'success', textResultForLlm: 'out' } };

  test('re-surfaces an unread route once, as additionalContext', () => {
    const id = sessionId();
    render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT });
    const first = parse(render('postToolUse', { sessionId: id, ...shell }));
    expect(Object.keys(first)).toEqual(['additionalContext']);
    expect(first.additionalContext).toContain('ROUTE-PENDING:');
    expect(render('postToolUse', { sessionId: id, ...shell })).toBe('');
  });

  test('a view of the routed file clears it, toolArgs as an object or as a JSON string', () => {
    for (const toolArgs of [{ path: '.agents/instructions/agent-git.md' }, JSON.stringify({ path: '.agents/instructions/agent-git.md' })]) {
      const id = sessionId();
      render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT });
      expect(render('postToolUse', { sessionId: id, toolName: 'view', toolArgs })).toBe('');
      expect(render('postToolUse', { sessionId: id, ...shell })).toBe('');
    }
  });

  test('a shell read of the routed file clears it', () => {
    const id = sessionId();
    render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT });
    expect(render('postToolUse', { sessionId: id, toolName: 'bash', toolArgs: { command: 'cat .agents/instructions/agent-git.md' } })).toBe('');
    expect(render('postToolUse', { sessionId: id, ...shell })).toBe('');
  });

  test('nothing pending prints nothing', () => {
    expect(render('postToolUse', { sessionId: sessionId(), ...shell })).toBe('');
  });

  test('preCompact prints nothing and re-arms the routes', () => {
    const id = sessionId();
    render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT });
    expect(render('preCompact', { sessionId: id, trigger: 'auto' })).toBe('');
    expect(parse(render('userPromptTransformed', { sessionId: id, prompt: GIT_PROMPT })).modifiedTransformedPrompt).toContain('agent-git.md');
  });
});

describe('Copilot emitter: the command as the adapter runs it', () => {
  function run(script: string, args: string[], input: Record<string, unknown>, env: Record<string, string> = {}) {
    return Bun.spawnSync([NODE_BINARY, join(HOOKS, script), ...args], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(input)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir(), ...env },
    });
  }

  test('--harness copilot --event userPromptTransformed answers one JSON object', () => {
    const result = run('personality-reinject.mjs', ['--harness', 'copilot', '--event', 'userPromptTransformed'], { sessionId: sessionId(), cwd: REPO_ROOT, prompt: GIT_PROMPT, transformedPrompt: GIT_PROMPT });
    expect(result.exitCode).toBe(0);
    const out = JSON.parse(result.stdout.toString()) as { modifiedTransformedPrompt: string };
    expect(out.modifiedTransformedPrompt).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });

  test('--event postToolUse on a quiet session prints nothing', () => {
    const result = run('personality-reinject.mjs', ['--harness', 'copilot', '--event', 'postToolUse'], { sessionId: sessionId(), cwd: REPO_ROOT, toolName: 'bash', toolArgs: '{"command":"ls"}' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe('');
  });

  test('flagValue reads the value after a flag and nothing for a missing or valueless flag', () => {
    expect(flagValue(['--harness', 'copilot', '--event', 'sessionStart'], 'event')).toBe('sessionStart');
    expect(flagValue(['--harness'], 'harness')).toBe('');
    expect(flagValue(['--harness', '--event', 'x'], 'harness')).toBe('');
    expect(flagValue([], 'harness')).toBe('');
  });
});

interface GuardOptions { argv: string[], env: Record<string, string>, hookInput: Record<string, unknown>, cwd: string }
const asProcessEnv = (env: Record<string, string>): NodeJS.ProcessEnv => env as unknown as NodeJS.ProcessEnv;
const GUARDS: Array<[string, (options: GuardOptions) => boolean]> = [
  ['the emitter', options => emitterGuard({ ...options, env: asProcessEnv(options.env) })],
  ['the doc-contract hook', options => docContractsGuard({ argv: options.argv, env: asProcessEnv(options.env), input: options.hookInput, cwd: options.cwd })],
];

describe('Copilot also runs .claude/settings.json hooks: the double-run guard', () => {
  const claudePayload = { session_id: sessionId(), hook_event_name: 'UserPromptSubmit', prompt: GIT_PROMPT };

  test.each(GUARDS)('%s stays silent on Claude\'s registration inside a Copilot checkout', (_name, guard) => {
    const root = checkout(true);
    expect(guard({ argv: [], env: {}, hookInput: claudePayload, cwd: root })).toBe(true);
    expect(guard({ argv: [], env: {}, hookInput: { ...claudePayload, cwd: root }, cwd: tmpdir() })).toBe(true);
  });

  test.each(GUARDS)('%s still speaks for a real Claude Code, Codex, an explicit harness or a checkout without the adapter', (_name, guard) => {
    const root = checkout(true);
    for (const env of [{ CLAUDE_PROJECT_DIR: root }, { CLAUDE_CODE_SESSION_ID: 'x' }, { CLAUDE_PID: '1' }] as Array<Record<string, string>>) {
      expect(guard({ argv: [], env, hookInput: claudePayload, cwd: root })).toBe(false);
    }
    expect(guard({ argv: [], env: {}, hookInput: { ...claudePayload, turn_id: 't1' }, cwd: root })).toBe(false);
    expect(guard({ argv: ['--harness', 'copilot'], env: {}, hookInput: claudePayload, cwd: root })).toBe(false);
    expect(guard({ argv: [], env: {}, hookInput: claudePayload, cwd: checkout(false) })).toBe(false);
    expect(guard({ argv: [], env: {}, hookInput: {}, cwd: root })).toBe(false);
  });

  test.each(GUARDS)('%s stays silent on Copilot\'s camelCase payload even with Claude\'s markers inherited', (_name, guard) => {
    const root = checkout(true);
    const copilotPayload = { sessionId: sessionId(), prompt: GIT_PROMPT, cwd: root };
    expect(guard({ argv: [], env: {}, hookInput: copilotPayload, cwd: root })).toBe(true);
    expect(guard({ argv: [], env: { CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: 'x' }, hookInput: copilotPayload, cwd: root })).toBe(true);
    expect(guard({ argv: [], env: {}, hookInput: { ...copilotPayload, cwd: checkout(false) }, cwd: checkout(false) })).toBe(false);
  });

  test('the real emitter process prints nothing for it, and the same payload with Claude\'s marker still routes', () => {
    const silent = Bun.spawnSync([NODE_BINARY, join(HOOKS, 'personality-reinject.mjs')], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(claudePayload)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
    });
    expect(silent.exitCode).toBe(0);
    expect(silent.stdout.toString()).toBe('');

    const spoken = Bun.spawnSync([NODE_BINARY, join(HOOKS, 'personality-reinject.mjs')], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(claudePayload)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir(), CLAUDE_PROJECT_DIR: REPO_ROOT },
    });
    expect(spoken.stdout.toString()).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });

  test('Claude\'s registration fed Copilot\'s payload leaves the routes to the adapter\'s userPromptTransformed', () => {
    const copilotPayload = { sessionId: sessionId(), prompt: GIT_PROMPT, cwd: REPO_ROOT };
    const env = { PATH: process.env.PATH ?? '', HOME: tmpdir(), CLAUDE_PROJECT_DIR: REPO_ROOT };
    const claudeRun = Bun.spawnSync([NODE_BINARY, join(HOOKS, 'personality-reinject.mjs')], { cwd: REPO_ROOT, stdin: Buffer.from(JSON.stringify(copilotPayload)), env });
    expect(claudeRun.stdout.toString()).toBe('');
    const adapterRun = Bun.spawnSync([NODE_BINARY, join(HOOKS, 'personality-reinject.mjs'), '--harness', 'copilot', '--event', 'userPromptTransformed'], { cwd: REPO_ROOT, stdin: Buffer.from(JSON.stringify(copilotPayload)), env });
    expect(adapterRun.stdout.toString()).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });
});

describe('Copilot: doc-contract hook', () => {
  const MAINTAINER = Bun.file(join(REPO_ROOT, '.agents', 'project.yaml')).text().then(text => text.startsWith('# MAINTAINER COPY:'));
  const run = (input: Record<string, unknown>) => Bun.spawnSync([NODE_BINARY, join(HOOKS, 'doc-contracts.mjs'), '--harness', 'copilot', '--root', REPO_ROOT], {
    cwd: REPO_ROOT,
    stdin: Buffer.from(JSON.stringify(input)),
    env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
  });
  const MARKED = join(REPO_ROOT, 'cli', 'lib', 'harness-selection.ts');

  test('a marked file edited through toolArgs (object, JSON string or apply_patch text) prints a top-level DOCS line', async () => {
    if (!await MAINTAINER) { return; }
    const patch = `*** Begin Patch\n*** Update File: ${MARKED}\n@@\n-a\n+b\n*** End Patch\n`;
    for (const [toolName, toolArgs] of [['edit', { path: MARKED }], ['edit', JSON.stringify({ path: MARKED })], ['apply_patch', patch]] as const) {
      const result = run({ sessionId: sessionId(), cwd: REPO_ROOT, toolName, toolArgs });
      expect(result.exitCode).toBe(0);
      const out = JSON.parse(result.stdout.toString()) as Record<string, string>;
      expect(Object.keys(out)).toEqual(['additionalContext']);
      expect(out.additionalContext).toContain('DOCS: you edited region "harness-selection"');
    }
  });

  test('says each label once per session', async () => {
    if (!await MAINTAINER) { return; }
    const id = sessionId();
    expect(run({ sessionId: id, cwd: REPO_ROOT, toolName: 'edit', toolArgs: { path: MARKED } }).stdout.toString()).toContain('DOCS:');
    expect(run({ sessionId: id, cwd: REPO_ROOT, toolName: 'edit', toolArgs: { path: MARKED } }).stdout.toString()).toBe('');
  });

  test('an unmarked file and a malformed toolArgs print nothing', async () => {
    expect(run({ sessionId: sessionId(), cwd: REPO_ROOT, toolName: 'edit', toolArgs: { path: join(REPO_ROOT, 'package.json') } }).stdout.toString()).toBe('');
    expect(run({ sessionId: sessionId(), cwd: REPO_ROOT, toolName: 'edit', toolArgs: '{not json' }).stdout.toString()).toBe('');
  });
});

describe('Copilot: secret block on preToolUse', () => {
  const denied = (toolName: string, toolArgs: unknown): boolean => copilotSecretBlockReason(toolName, toolArgs) !== '';

  test.each([
    ['view', { path: '.env' }],
    ['view', { path: '/repo/.env.local' }],
    ['read_file', { file_path: '.env.staging' }],
    ['view', { path: '.auth/state.json' }],
    ['view', { path: '.claude/settings.local.json' }],
    ['view', { path: '.ENV' }],
    ['edit', { path: 'a/../.env' }],
    ['bash', { command: 'printenv' }],
    ['bash', { command: 'cd x && bunx varlock reveal' }],
    ['powershell', { command: 'env' }],
    ['glob', { pattern: '**/.env*' }],
    ['grep', { pattern: 'TOKEN', glob: '.env*' }],
  ])('refuses %s %j, whatever the tool is called', (toolName, toolArgs) => {
    expect(denied(toolName, toolArgs)).toBe(true);
    expect(denied(toolName, JSON.stringify(toolArgs))).toBe(true);
  });

  test.each([
    ['view', { path: '.env.example' }],
    ['view', { path: '.env.schema' }],
    ['view', { path: 'src/env.ts' }],
    ['view', { path: '.claude/settings.json' }],
    ['bash', { command: 'ls -la' }],
    ['bash', { command: 'bunx varlock load --agent' }],
    ['bash', { command: 'git log --grep printenv' }],
    ['grep', { pattern: '\\.env', path: 'docs' }],
    ['glob', { pattern: '**/*.ts' }],
    ['custom', { count: 3 }],
  ])('lets %s %j through', (toolName, toolArgs) => {
    expect(denied(toolName, toolArgs)).toBe(false);
  });

  test('a plain-string toolArgs is read as a command, and unusable input passes', () => {
    expect(denied('bash', 'printenv')).toBe(true);
    expect(denied('bash', 'ls')).toBe(false);
    expect(denied('bash', undefined)).toBe(false);
    expect(denied('bash', null)).toBe(false);
    expect(denied(undefined as unknown as string, { path: '.env' })).toBe(true);
  });

  test('the decision is a top-level deny with a reason that names Critical Rule #1', () => {
    const out = JSON.parse(renderCopilotDecision({ toolName: 'view', toolArgs: { path: '.env' } })) as Record<string, string>;
    expect(out.permissionDecision).toBe('deny');
    expect(out.permissionDecisionReason).toContain('Critical Rule #1');
    expect(Object.keys(out)).toEqual(['permissionDecision', 'permissionDecisionReason']);
    expect(renderCopilotDecision({ toolName: 'view', toolArgs: { path: 'README.md' } })).toBe('');
    expect(renderCopilotDecision({})).toBe('');
  });

  test('the command as the adapter runs it denies on stdin and stays silent otherwise', () => {
    const run = (input: Record<string, unknown>) => Bun.spawnSync([NODE_BINARY, join(HOOKS, 'secret-block.mjs'), '--harness', 'copilot'], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(input)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
    });
    const deny = run({ sessionId: 's', toolName: 'view', toolArgs: '{"path":".env"}' });
    expect(deny.exitCode).toBe(0);
    expect(JSON.parse(deny.stdout.toString())).toMatchObject({ permissionDecision: 'deny' });
    const allow = run({ sessionId: 's', toolName: 'view', toolArgs: '{"path":"README.md"}' });
    expect(allow.exitCode).toBe(0);
    expect(allow.stdout.toString()).toBe('');
  });
});
