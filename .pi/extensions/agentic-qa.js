import { posix } from 'node:path';

import { agentContextLines, pendingRouteReminder, proposeSessionTitle, rearmRoutes, resolveWorktree, sessionLabel } from '../../.agents/hooks/personality-reinject.mjs';
import { fsPath, isSecretPath, isText, secretBlockReason } from '../../.agents/hooks/secret-block.mjs';

export { secretBlockReason };

// Pi adapter: one thin extension over the shared emitter, same lines the other
// harnesses get (`AGENT IDENTITY:`, `ORCA:`, setup warnings, `ROUTE:`).
//
// - `input` carries the raw prompt. `before_agent_start` sees `/skill:<name>`
//   already expanded, and classifying that would route on the whole skill body.
// - Only a run a user message started gets the lines. A custom message
//   (`pi-subagents` results, `pi-loop` ticks) is not a prompt.
// - `session_compact` re-arms the routes; `/new` starts a new session id.
// - `tool_result` carries `ROUTE-PENDING:`, mapped to the names the emitter reads.
// - The name is set through `pi.setSessionName`. A name this adapter did not
//   set is a human's (`/name`, `--name`) and stays.
// - Plain JS and no Pi import, so `types:check` needs no Pi SDK. No `question`
//   tool: a second registration stops Pi from starting when a package has one.
//
// The block below is a SEATBELT over Critical Rule #1, not a boundary: Pi has
// no deny config and no approvals. It stops the direct reads, the commands
// Claude Code's deny list names, shell commands that read a secret file
// (`cat .env`), and `grep` output from secret files. A command that reaches
// the file through a name it never spells passes, `pi-subagents` background children are
// untested, and it exists only where this adapter loads: an untrusted session,
// or a print or RPC session under `ask`, has no block at all.

/**
 * `grep` passes one `--glob` to ripgrep, which overrides `.gitignore`, so `*`
 * reaches `.env`, and `--no-config` leaves no way to force an exclusion. The
 * output is filtered instead: Pi prints `<path>:<line>: <text>` and, for context,
 * `<path>-<line>- <text>`, each path relative to the search directory. A line is
 * checked under both shapes, because a line of text can look like the other one.
 */
function isSecretOutputLine(line, searchPath) {
  const base = isText(searchPath) ? fsPath(searchPath) ?? '' : '';
  const match = /^(.+?):\d+: /.exec(line)?.[1];
  const context = /^(.+?)-\d+- /.exec(line)?.[1];
  return [match, context].some(path => path !== undefined && isSecretPath(posix.join(base, path)));
}

/** The same `grep` result without lines from secret files, or null when it has none. */
export function withholdSecretLines(content, searchPath) {
  let withheld = 0;
  const filtered = content.map((part) => {
    if (part?.type !== 'text' || !isText(part.text)) { return part; }
    const lines = part.text.split('\n');
    const kept = lines.filter(line => !isSecretOutputLine(line, searchPath));
    withheld += lines.length - kept.length;
    return { ...part, text: kept.join('\n') };
  });
  if (withheld === 0) { return null; }
  return [...filtered, { type: 'text', text: `[${withheld} line(s) from secret files withheld (Critical Rule #1).]` }];
}

/** A long `grep` keeps its whole retained text in `details.truncation.content`, which reaches the session file. */
function withoutRetainedText(details) {
  return details?.truncation ? { ...details, truncation: { ...details.truncation, content: '' } } : details;
}

/** Pi's tool names and arguments, as the emitter's `sectionsReadBy` reads them. */
function emitterToolCall(toolName, input) {
  if (toolName === 'read') { return { toolName: 'Read', toolInput: { file_path: input?.path } }; }
  if (toolName === 'bash') { return { toolName: 'Bash', toolInput: { command: input?.command } }; }
  return { toolName, toolInput: input };
}

export default function agenticQa(pi) {
  let rawPrompt = null;
  let ownName = '';

  pi.on('input', (event) => {
    rawPrompt = event.text;
  });

  pi.on('session_compact', (_event, ctx) => {
    rearmRoutes({ sessionId: ctx.sessionManager.getSessionId(), repoRoot: ctx.cwd });
  });

  pi.on('before_agent_start', (event, ctx) => {
    if (event.messageType !== 'user') { return undefined; }
    const prompt = rawPrompt ?? event.prompt ?? '';
    rawPrompt = null;

    const sessionId = ctx.sessionManager.getSessionId();
    const current = pi.getSessionName() ?? '';
    const currentSource = !current ? 'none' : current === ownName ? 'hook' : 'user';
    const title = proposeSessionTitle({
      prompt,
      identity: { sessionName: current, nameSource: currentSource },
      handle: process.env.ORCA_TERMINAL_HANDLE ?? '',
    });
    if (title) {
      pi.setSessionName(title);
      ownName = title;
    }
    const sessionName = title || current;
    const nameSource = title ? 'hook' : currentSource;
    const identity = {
      harness: 'pi',
      sessionId,
      sessionName,
      nameSource,
      label: sessionLabel({ sessionName, nameSource, sessionId }),
      worktree: resolveWorktree(process.env, ctx.cwd),
    };

    const lines = agentContextLines({ harness: 'pi', sessionId, repoRoot: ctx.cwd, prompt, identity });
    return { message: { customType: 'agentic-qa.context', content: lines.join('\n'), display: false } };
  });

  pi.on('tool_call', (event) => {
    const reason = secretBlockReason(event.toolName, event.input);
    return reason ? { block: true, reason } : undefined;
  });

  pi.on('tool_result', (event, ctx) => {
    // Before the nested-call return: a codemode script's `grep` reaches the model too.
    const withheld = event.toolName === 'grep' ? withholdSecretLines(event.content, event.input?.path) : null;
    const content = withheld ?? event.content;
    const changed = withheld ? { content, structuredContent: event.structuredContent, details: withoutRetainedText(event.details) } : undefined;
    if (event.parentToolCallId) { return changed; }
    const reminder = pendingRouteReminder({
      sessionId: ctx.sessionManager.getSessionId(),
      repoRoot: ctx.cwd,
      ...emitterToolCall(event.toolName, event.input),
    });
    if (!reminder) { return changed; }
    return { ...changed, content: [...content, { type: 'text', text: reminder }], structuredContent: event.structuredContent };
  });
}
