#!/usr/bin/env node
/**
 * @fileoverview The secret-read refusal of Critical Rule #1, shared by the
 * harnesses that have no deny config: Pi imports `secretBlockReason`, and
 * GitHub Copilot CLI runs this file as a `preToolUse` command hook
 * (`.github/hooks/agentic-qa.json`).
 *
 * It is a SEATBELT, not a boundary: it stops the direct reads and the commands
 * Claude Code's deny list names. `cat .env` and other shell variants pass.
 * Node built-ins only, no dependency, pure functions.
 */

import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Pi's own path handling before the checks: `@` stripped, a `file://` URL decoded. Null when it cannot be decoded. */
export function fsPath(path) {
  const raw = String(path ?? '').replace(/\\/g, '/').replace(/^@/, '');
  if (!/^file:\/\//.test(raw)) { return raw; }
  try { return fileURLToPath(raw); }
  catch { return null; }
}

/** `.env`, `.env.local`, `.env.<x>`: what Rule #1 forbids, minus the committed files. */
export function isSecretPath(path) {
  // The harness resolves paths and a Mac disk folds case, so `.env/.` and `.ENV` open the same file.
  const resolved = fsPath(path);
  if (resolved === null) { return true; }
  const normalized = posix.normalize(resolved).toLowerCase();
  const segments = normalized.split('/').filter(segment => segment !== '' && segment !== '.');
  const name = segments.at(-1) ?? '';
  if (segments.includes('.auth')) { return true; }
  if (name === 'settings.local.json' && segments.at(-2) === '.claude') { return true; }
  if (name !== '.env' && !name.startsWith('.env.')) { return false; }
  return name !== '.env.example' && !name.endsWith('.schema');
}

/** A `grep` glob that names a secret file. A wildcard that merely reaches one is the caller's output filter's job. */
export function globNamesSecret(glob) {
  const value = String(glob).toLowerCase();
  return /(?:^|\/)\.auth(?:\/|$)|settings\.local|\.env/.test(value) && !/\.env\.example$|\.schema$/.test(value);
}

const SECRET_COMMAND = /^(?:(?:bunx\s+)?varlock\s+(?:printenv|reveal)\b|printenv\b|env(?:\s+-0)*\s*(?:\d*[<>].*)?$)/;

/** One shell line's simple commands: quoted text blanked, leading `NAME=value` assignments dropped. */
function simpleCommands(command) {
  return command
    .replace(/'[^']*'|"[^"]*"/g, '\'\'')
    .split(/&&|\|\||[;|&\n]/)
    .map(part => part.trim().replace(/^(?:\w+=\S*\s+)+/, ''));
}

export const isText = value => typeof value === 'string';
const isOptionalText = value => value === undefined || value === null || isText(value);

const REFUSAL = 'Refused (Critical Rule #1): secrets are used by name, never opened or printed. Presence check: bunx varlock load --agent.';

/** Why this Pi call is refused, or '' when it passes. Pure: a throwing `tool_call` handler blocks the tool. */
export function secretBlockReason(toolName, input) {
  const malformed = (toolName === 'read' && !isText(input?.path))
    || (toolName === 'bash' && !isText(input?.command))
    || (toolName === 'grep' && !(isOptionalText(input?.path) && isOptionalText(input?.glob)));
  if (malformed) { return `Refused: a ${toolName} call with a malformed path, glob or command cannot be checked against Critical Rule #1.`; }

  const readsSecret = (toolName === 'read' || toolName === 'grep') && isSecretPath(input?.path);
  const globsSecret = toolName === 'grep' && Boolean(input?.glob) && globNamesSecret(input.glob);
  const printsSecret = toolName === 'bash' && simpleCommands(input.command).some(part => SECRET_COMMAND.test(part));
  return readsSecret || globsSecret || printsSecret ? REFUSAL : '';
}

const PATH_KEYS = ['path', 'file_path', 'filePath', 'file', 'filename'];
const COMMAND_KEYS = ['command', 'cmd', 'script'];

/** `toolArgs` arrives as an object or as a JSON string; a plain string that is not JSON is returned as is. */
export function parseToolArgs(toolArgs) {
  if (typeof toolArgs !== 'string') { return toolArgs ?? {}; }
  try { return JSON.parse(toolArgs); }
  catch { return toolArgs; }
}

/**
 * Why this Copilot call is refused, or '' when it passes. Copilot's built-in
 * tool names are UNVERIFIED, so every string `path`, `command` and `glob`
 * argument is inspected whatever the tool is called, and `pattern` only on a
 * tool whose name says it matches files.
 */
export function copilotSecretBlockReason(toolName, toolArgs) {
  const args = parseToolArgs(toolArgs);
  if (isText(args)) { return simpleCommands(args).some(part => SECRET_COMMAND.test(part)) ? REFUSAL : ''; }
  if (typeof args !== 'object' || args === null) { return ''; }
  const matchesFiles = /glob|find|\bls\b|list/i.test(String(toolName));
  for (const [key, value] of Object.entries(args)) {
    if (!isText(value)) { continue; }
    if (PATH_KEYS.includes(key) && isSecretPath(value)) { return REFUSAL; }
    if (COMMAND_KEYS.includes(key) && simpleCommands(value).some(part => SECRET_COMMAND.test(part))) { return REFUSAL; }
    if ((key === 'glob' || (key === 'pattern' && matchesFiles)) && globNamesSecret(value)) { return REFUSAL; }
  }
  return '';
}

/** The `preToolUse` stdout: a deny decision, or nothing. */
export function renderCopilotDecision(hookInput) {
  const reason = copilotSecretBlockReason(hookInput?.toolName, hookInput?.toolArgs);
  return reason ? `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason })}\n` : '';
}

function readStdin() {
  try {
    if (process.stdin.isTTY) { return {}; }
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  }
  catch { return {}; }
}

if (process.argv[1]?.endsWith('secret-block.mjs')) {
  process.stdout.write(renderCopilotDecision(readStdin()));
}
