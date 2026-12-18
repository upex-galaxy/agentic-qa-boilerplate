/**
 * The Antigravity adapter: the shared emitter and the secret block, each driven
 * the way `.agents/hooks.json` runs them. Output shapes follow
 * antigravity.google/docs, 2026-12-18; nothing here was run against a live
 * Antigravity, so every Antigravity-side name (tool names, how often
 * `PreInvocation` fires) is UNVERIFIED and the tests pin only this repo's
 * reading.
 */

import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import { flagValue, renderAntigravityOutput, resolveWorktree, routeStatePath } from '../../.agents/hooks/personality-reinject.mjs';
import { antigravitySecretBlockReason, renderAntigravityDecision } from '../../.agents/hooks/secret-block-antigravity.mjs';
import { copilotSecretBlockReason } from '../../.agents/hooks/secret-block.mjs';

const REPO_ROOT = resolve(import.meta.dir, '..', '..');
const HOOKS = join(REPO_ROOT, '.agents', 'hooks');
const NODE_BINARY = Bun.which('node') ?? 'node';
const GIT_PROMPT = 'commit and push this to the branch';
const ids: string[] = [];

afterAll(() => {
  for (const id of ids) {
    for (const suffix of ['', '.turn']) { rmSync(routeStatePath(REPO_ROOT, `${id}${suffix}`), { force: true }); }
  }
});

function sessionId(): string {
  const id = `antigravity-adapter-test-${crypto.randomUUID()}`;
  ids.push(id);
  return id;
}

function render(event: string, hookInput: Record<string, unknown>): string {
  return renderAntigravityOutput({ event, hookInput: { cwd: REPO_ROOT, ...hookInput }, repoRoot: REPO_ROOT, env: { HOME: tmpdir() } });
}

function steps(output: string): string {
  expect(output.endsWith('\n')).toBe(true);
  const parsed = JSON.parse(output) as { injectSteps: Array<{ systemMessage: { systemMessage: string, metadata: Record<string, unknown> } }> };
  expect(Object.keys(parsed)).toEqual(['injectSteps']);
  expect(parsed.injectSteps).toHaveLength(1);
  expect(parsed.injectSteps[0].systemMessage.metadata).toEqual({});
  return parsed.injectSteps[0].systemMessage.systemMessage;
}

describe('Antigravity emitter: SessionStart', () => {
  test('injects the identity line as a system-message step, naming the conversation and the harness', () => {
    const id = sessionId();
    const message = steps(render('SessionStart', { conversationId: id }));
    expect(message).toContain('AGENT IDENTITY:');
    expect(message).toContain(`session=${id} harness=antigravity`);
    expect(message).not.toContain('ROUTE: read');
  });

  test('re-arms the routes: the next prompt routes the same file again', () => {
    const id = sessionId();
    expect(steps(render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }))).toContain('agent-git.md');
    render('SessionStart', { conversationId: id });
    expect(steps(render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }))).toContain('agent-git.md');
  });

  test('a snake_case session_id is not the conversation', () => {
    const message = steps(render('SessionStart', { session_id: 'wrong-id', conversationId: 'right-id' }));
    expect(message).toContain('session=right-id harness=antigravity');
  });

  test('the workspace path stands in for a missing cwd', () => {
    const output = renderAntigravityOutput({ event: 'SessionStart', hookInput: { conversationId: sessionId(), workspacePaths: [REPO_ROOT] }, repoRoot: REPO_ROOT, env: { HOME: tmpdir() } });
    expect(steps(output)).toContain(`worktree=${resolveWorktree({}, REPO_ROOT)}`);
  });
});

describe('Antigravity emitter: PreInvocation', () => {
  test('routes the raw prompt: identity plus the ROUTE line, in one step', () => {
    const id = sessionId();
    const message = steps(render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }));
    expect(message.split('\n')[0]).toContain(`session=${id} harness=antigravity`);
    expect(message).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });

  test('prints nothing when the prompt matches no instruction file', () => {
    expect(render('PreInvocation', { conversationId: sessionId(), lastUserInput: 'hello there' })).toBe('');
  });

  test('prints nothing without a prompt or without a conversation: nothing could be deduplicated', () => {
    expect(render('PreInvocation', { conversationId: sessionId(), lastUserInput: '' })).toBe('');
    expect(render('PreInvocation', { conversationId: sessionId() })).toBe('');
    expect(render('PreInvocation', { lastUserInput: GIT_PROMPT })).toBe('');
  });

  test('repeated calls with the same input print one ROUTE line in total, even if the event fires per model call', () => {
    const id = sessionId();
    const outputs = Array.from({ length: 5 }, () => render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }));
    expect(outputs.filter(output => output.includes('ROUTE: read')).length).toBe(1);
    expect(outputs.slice(1).every(output => output === '')).toBe(true);
  });

  test('repeated calls keep the pending set, so the PostInvocation reminder still fires once', () => {
    const id = sessionId();
    for (let call = 0; call < 3; call++) { render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }); }
    expect(steps(render('PostInvocation', { conversationId: id }))).toContain('ROUTE-PENDING:');
    expect(render('PostInvocation', { conversationId: id })).toBe('');
  });

  test('a later prompt never repeats a file already routed in the session, whatever the interleaving', () => {
    const id = sessionId();
    expect(steps(render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT }))).toContain('agent-git.md');
    expect(render('PreInvocation', { conversationId: id, lastUserInput: 'ok' })).toBe('');
    expect(render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT })).toBe('');
    expect(render('PreInvocation', { conversationId: id, lastUserInput: `${GIT_PROMPT} again` })).toBe('');
  });

  test('a harness notification routes nothing', () => {
    expect(render('PreInvocation', { conversationId: sessionId(), lastUserInput: `<task-notification>${GIT_PROMPT}</task-notification>` })).toBe('');
  });

  test('unknown and non-injecting events print nothing', () => {
    expect(render('', { conversationId: sessionId(), lastUserInput: GIT_PROMPT })).toBe('');
    expect(render('Stop', { conversationId: sessionId(), lastUserInput: GIT_PROMPT })).toBe('');
    expect(render('PostToolUse', { conversationId: sessionId(), lastUserInput: GIT_PROMPT })).toBe('');
  });
});

describe('Antigravity emitter: PostInvocation and PreToolUse', () => {
  const view = (path: string) => ({ toolCall: { id: 't1', name: 'view_file', args: { AbsolutePath: path } } });

  test('re-surfaces an unread route once, as an injected step', () => {
    const id = sessionId();
    render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT });
    expect(steps(render('PostInvocation', { conversationId: id }))).toContain('ROUTE-PENDING:');
    expect(render('PostInvocation', { conversationId: id })).toBe('');
  });

  test('a PreToolUse read of the routed file clears it silently, so no reminder follows', () => {
    const id = sessionId();
    render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT });
    expect(render('PreToolUse', { conversationId: id, ...view(`${REPO_ROOT}/.agents/instructions/agent-git.md`) })).toBe('');
    expect(render('PostInvocation', { conversationId: id })).toBe('');
  });

  test('a shell read of the routed file clears it too, args as an object or a JSON string', () => {
    for (const args of [{ CommandLine: 'cat .agents/instructions/agent-git.md' }, JSON.stringify({ command: 'sed -n 1,20p .agents/instructions/agent-git.md' })]) {
      const id = sessionId();
      render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT });
      expect(render('PreToolUse', { conversationId: id, toolCall: { name: 'run_command', args } })).toBe('');
      expect(render('PostInvocation', { conversationId: id })).toBe('');
    }
  });

  test('a tool call that reads something else leaves the route pending', () => {
    const id = sessionId();
    render('PreInvocation', { conversationId: id, lastUserInput: GIT_PROMPT });
    expect(render('PreToolUse', { conversationId: id, ...view(`${REPO_ROOT}/README.md`) })).toBe('');
    expect(steps(render('PostInvocation', { conversationId: id }))).toContain('ROUTE-PENDING:');
  });

  test('nothing pending prints nothing', () => {
    expect(render('PostInvocation', { conversationId: sessionId() })).toBe('');
    expect(render('PreToolUse', { conversationId: sessionId(), toolCall: { name: 'x' } })).toBe('');
  });
});

describe('Antigravity emitter: the command as the adapter runs it', () => {
  // No CLAUDE_* or CODEX_* marker: the adapter must not depend on the double-run guard Copilot needed.
  function run(script: string, args: string[], input: Record<string, unknown>) {
    return Bun.spawnSync([NODE_BINARY, join(HOOKS, script), ...args], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(input)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
    });
  }

  test('--harness antigravity --event PreInvocation answers one JSON object', () => {
    const result = run('personality-reinject.mjs', ['--harness', 'antigravity', '--event', 'PreInvocation'], { conversationId: sessionId(), cwd: REPO_ROOT, lastUserInput: GIT_PROMPT });
    expect(result.exitCode).toBe(0);
    expect(steps(result.stdout.toString())).toContain('ROUTE: read .agents/instructions/agent-git.md');
  });

  test('--event PostInvocation and --event PreToolUse on a quiet session print nothing', () => {
    for (const event of ['PostInvocation', 'PreToolUse']) {
      const result = run('personality-reinject.mjs', ['--harness', 'antigravity', '--event', event], { conversationId: sessionId(), cwd: REPO_ROOT, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toBe('');
    }
  });

  test('no flags keeps the Claude and Codex behaviour: a snake_case payload without --harness is not Antigravity', () => {
    const result = run('personality-reinject.mjs', [], { session_id: sessionId(), cwd: REPO_ROOT, hook_event_name: 'UserPromptSubmit', prompt: GIT_PROMPT });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).not.toContain('injectSteps');
  });

  test('flagValue reads the value after a flag and nothing for a missing or valueless flag', () => {
    expect(flagValue(['--harness', 'antigravity', '--event', 'SessionStart'], 'event')).toBe('SessionStart');
    expect(flagValue(['--harness'], 'harness')).toBe('');
    expect(flagValue(['--harness', '--event', 'x'], 'harness')).toBe('');
    expect(flagValue([], 'harness')).toBe('');
  });
});

describe('Antigravity: secret block on PreToolUse', () => {
  const denied = (toolName: string, args: unknown): boolean => antigravitySecretBlockReason(toolName, args) !== '';

  test.each([
    ['view_file', { AbsolutePath: '/repo/.env' }],
    ['view_file', { path: '.env.local' }],
    ['read_file', { file_path: '.env.staging' }],
    ['view_file', { TargetFile: '.auth/state.json' }],
    ['view_file', { path: '.claude/settings.local.json' }],
    ['view_file', { path: '.ENV' }],
    ['edit_file', { TargetFile: 'a/../.env' }],
    ['run_command', { CommandLine: 'printenv' }],
    ['run_command', { command: 'cd x && bunx varlock reveal' }],
    ['run_command', { Command: 'env' }],
    ['find_by_name', { Pattern: '.env*', glob: '**/.env*' }],
    ['grep_search', { query: 'TOKEN', Glob: '.env*' }],
  ])('refuses %s %j, whatever the argument key is called', (toolName, args) => {
    expect(denied(toolName, args)).toBe(true);
    expect(denied(toolName, JSON.stringify(args))).toBe(true);
  });

  test.each([
    ['view_file', { AbsolutePath: '/repo/.env.example' }],
    ['view_file', { path: '.env.schema' }],
    ['view_file', { path: 'src/env.ts' }],
    ['view_file', { path: '.claude/settings.json' }],
    ['run_command', { CommandLine: 'ls -la' }],
    ['run_command', { command: 'bunx varlock load --agent' }],
    ['run_command', { command: 'git log --grep printenv' }],
    ['grep_search', { query: '\\.env', path: 'docs' }],
    ['find_by_name', { Pattern: '**/*.ts' }],
    ['custom', { count: 3 }],
  ])('lets %s %j through', (toolName, args) => {
    expect(denied(toolName, args)).toBe(false);
  });

  test('a plain-string args is read as a command, and unusable input passes', () => {
    expect(denied('run_command', 'printenv')).toBe(true);
    expect(denied('run_command', 'ls')).toBe(false);
    expect(denied('run_command', undefined)).toBe(false);
    expect(denied('run_command', null)).toBe(false);
  });

  test('it reuses the shared module: the Copilot spelling of the same call is refused too', () => {
    expect(copilotSecretBlockReason('view', { path: '.env' })).not.toBe('');
    expect(antigravitySecretBlockReason('view', { path: '.env' })).toBe(copilotSecretBlockReason('view', { path: '.env' }));
  });

  test('the decision is {"decision":"deny","reason":...} naming Critical Rule #1', () => {
    const out = JSON.parse(renderAntigravityDecision({ toolCall: { name: 'view_file', args: { AbsolutePath: '/r/.env' } } })) as Record<string, string>;
    expect(Object.keys(out)).toEqual(['decision', 'reason']);
    expect(out.decision).toBe('deny');
    expect(out.reason).toContain('Critical Rule #1');
    expect(renderAntigravityDecision({ toolCall: { name: 'view_file', args: { AbsolutePath: '/r/README.md' } } })).toBe('');
    expect(renderAntigravityDecision({})).toBe('');
  });

  test('the command as the adapter runs it denies on stdin with exit 0 and stays silent otherwise', () => {
    const run = (input: Record<string, unknown>) => Bun.spawnSync([NODE_BINARY, join(HOOKS, 'secret-block-antigravity.mjs')], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(JSON.stringify(input)),
      env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
    });
    const deny = run({ conversationId: 's', toolCall: { id: 't', name: 'view_file', args: { AbsolutePath: '/r/.env' } } });
    expect(deny.exitCode).toBe(0);
    expect(JSON.parse(deny.stdout.toString())).toMatchObject({ decision: 'deny' });
    const allow = run({ conversationId: 's', toolCall: { id: 't', name: 'view_file', args: { AbsolutePath: '/r/README.md' } } });
    expect(allow.exitCode).toBe(0);
    expect(allow.stdout.toString()).toBe('');
  });
});
