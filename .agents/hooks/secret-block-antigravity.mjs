#!/usr/bin/env node
/**
 * @fileoverview Antigravity's `PreToolUse` command hook (`.agents/hooks.json`):
 * the Critical Rule #1 refusal of `secret-block.mjs`, answered in Antigravity's
 * shape `{"decision":"deny","reason":...}` (antigravity.google/docs,
 * 2026-12-18; not run against a live Antigravity). A repo cannot commit a deny
 * list for Antigravity (permissions live only in the user's own settings), so
 * this seatbelt is the project-side guard. Antigravity treats a failing hook as
 * a pass, so every error path prints nothing.
 *
 * Tool names and argument keys are UNVERIFIED: every string argument is
 * inspected whatever the tool is called, under the key family it belongs to.
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';

import { copilotSecretBlockReason, isText, parseToolArgs } from './secret-block.mjs';

/** The key family `copilotSecretBlockReason` reads for an argument, whatever spelling the host uses. */
function canonicalKey(key) {
  if (/command|cmdline|script/i.test(key)) { return 'command'; }
  if (/glob/i.test(key)) { return 'glob'; }
  if (/pattern/i.test(key)) { return 'pattern'; }
  if (/path|file/i.test(key)) { return 'path'; }
  return key;
}

/** Why this Antigravity call is refused, or '' when it passes. Checks every string argument on its own. */
export function antigravitySecretBlockReason(toolName, toolArgs) {
  const args = parseToolArgs(toolArgs);
  if (typeof args !== 'object' || args === null) { return copilotSecretBlockReason(toolName, args); }
  for (const [key, value] of Object.entries(args)) {
    if (!isText(value)) { continue; }
    const reason = copilotSecretBlockReason(toolName, { [canonicalKey(key)]: value });
    if (reason) { return reason; }
  }
  return '';
}

/** The `PreToolUse` stdout: a deny decision, or nothing. */
export function renderAntigravityDecision(hookInput) {
  const reason = antigravitySecretBlockReason(hookInput?.toolCall?.name, hookInput?.toolCall?.args);
  return reason ? `${JSON.stringify({ decision: 'deny', reason })}\n` : '';
}

function readStdin() {
  try {
    if (process.stdin.isTTY) { return {}; }
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  }
  catch { return {}; }
}

if (process.argv[1]?.endsWith('secret-block-antigravity.mjs')) {
  process.stdout.write(renderAntigravityDecision(readStdin()));
}
