#!/usr/bin/env node
/**
 * @fileoverview The secret-read refusal of Critical Rule #1, shared by every
 * harness: Claude Code and Codex run this file as a `PreToolUse` command hook
 * (`.claude/settings.json`, `.codex/hooks.json`), GitHub Copilot CLI as a
 * `preToolUse` hook (`.github/hooks/agentic-qa.json`), Antigravity through
 * `secret-block-antigravity.mjs`, and Pi and OpenCode import it.
 *
 * It refuses a direct read of a secret file and a shell command that reads one
 * (`cat .env`, `grep X .env.local`, `cp .env /tmp/x`, `base64 < .env`,
 * `bash -c "head .env"`, `echo "$(cat .env)"`). The documented safe paths pass:
 * `bunx varlock load --agent`, `source .auth/tokens.env && curl ...` (using a
 * file by name), `cp .env.example .env`, `--env-file=.env` flags, and presence
 * and write checks (`test -f .env`, `ls .env`, `echo X= >> .env`).
 *
 * It is a SEATBELT, not a boundary: a command that reaches the file through a
 * name it never spells (a variable, `xargs` over a listing, a script file) passes.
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

/**
 * Commands that put a file's bytes on the screen, into another file or onto
 * the network. A secret path among their operands is a read. `source` and `.`
 * are absent on purpose: sourcing a file in the same call is using it by name.
 */
const READERS = new Set([
  'cat', 'tac', 'nl', 'less', 'more', 'most', 'head', 'tail', 'bat', 'batcat', 'view', 'vi', 'vim', 'nvim', 'nano', 'emacs', 'ed', 'ex',
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git-grep', 'sed', 'awk', 'gawk', 'mawk', 'nawk', 'perl', 'cut', 'sort', 'uniq', 'paste',
  'join', 'column', 'fold', 'fmt', 'pr', 'rev', 'expand', 'unexpand', 'strings', 'diff', 'sdiff', 'diff3', 'cmp', 'comm',
  'jq', 'yq', 'dotenv-linter', 'base64', 'base32', 'basenc', 'xxd', 'od', 'hexdump', 'hd', 'uuencode', 'openssl', 'gpg', 'iconv',
  'cp', 'scp', 'rsync', 'install', 'dd', 'tar', 'zip', 'gzip', 'bzip2', 'xz', 'zstd', '7z', 'zcat', 'curl', 'wget', 'nc', 'ncat',
  'pbcopy', 'xclip', 'xsel', 'clip', 'clip.exe', 'type', 'get-content', 'gc', 'select-string', 'code', 'open', 'xdg-open',
]);

/** Copy-like readers: the last operand is the destination, so only the ones before it are read. */
const COPIERS = new Set(['cp', 'scp', 'rsync', 'install']);

/** Search tools whose first operand is the pattern, not a file, unless `-e` or `-f` names it. */
const MATCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);

/** The operands of a `grep`-like command that are files: a `-f` file, then every operand after the pattern. */
function grepFilesReadSecret(args) {
  let patternGiven = false;
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (/^-(?:f|-file)$/.test(word)) { patternGiven = true; if (namesSecret(args[i + 1] ?? '')) { return true; } i++; continue; }
    if (/^--file=/.test(word)) { patternGiven = true; if (namesSecret(word)) { return true; } continue; }
    if (/^-(?:e|-regexp)$/.test(word)) { patternGiven = true; i++; continue; }
    if (/^--regexp=/.test(word)) { patternGiven = true; continue; }
    if (word === '--') { operands.push(...args.slice(i + 1)); break; }
    if (/^-/.test(word)) { continue; }
    operands.push(word);
  }
  return (patternGiven ? operands : operands.slice(1)).some(namesSecret);
}

/** Words that run the command after them: `sudo cat .env` reads like `cat .env`. */
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'ionice', 'stdbuf', 'timeout', 'xargs', 'env', 'busybox', 'unbuffer']);

/** Interpreters whose `-c` / `-e` text is a program of its own. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'pwsh', 'powershell', 'powershell.exe', 'cmd', 'cmd.exe']);
const SCRIPTERS = new Set(['node', 'bun', 'deno', 'python', 'python3', 'ruby', 'perl', 'php', 'osascript']);

/**
 * One shell line, lexed into simple commands: each a list of words with their
 * quotes removed. Operators (`&& || ; | &`, newlines, parentheses, braces) end
 * a command. Redirections become their own words (`<`, `>`, `>>`, `<<`, `<<<`,
 * `2>`), so the caller can tell an input file from an output file. The bodies
 * of `$(...)` and backticks come back as `nested` lines to check on their own.
 */
export function lexShell(line) {
  const commands = [];
  const nested = [];
  let words = [];
  let word = null;
  let quote = '';
  const text = String(line);
  const endWord = () => {
    if (word !== null) { words.push(word); }
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) { commands.push(words); }
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '\'') {
      if (ch === '\'') { quote = ''; }
      else { word += ch; }
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      // Inside double quotes a backslash escapes only $ ` " \ and a newline; elsewhere it keeps the rest.
      if (quote === '"' && !'$`"\\\n'.includes(text[i + 1])) { word += ch; continue; }
      word = (word ?? '') + text[++i];
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '(') { depth++; }
        else if (text[j] === ')') { depth--; }
        j++;
      }
      nested.push(text.slice(i + 2, j - 1));
      word = `${word ?? ''}$()`;
      i = j - 1;
      continue;
    }
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      nested.push(text.slice(i + 1, end === -1 ? text.length : end));
      word = `${word ?? ''}$()`;
      i = end === -1 ? text.length : end;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') { quote = ''; }
      else { word += ch; }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      word = word ?? '';
      continue;
    }
    if (/\s/.test(ch) && ch !== '\n') {
      endWord();
      continue;
    }
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')' || ((ch === '{' || ch === '}') && word === null)) {
      if (ch === '&' && text[i + 1] === '>') {
        endWord();
        words.push('>');
        i++;
        if (text[i + 1] === '>') { i++; }
        continue;
      }
      endCommand();
      continue;
    }
    if (ch === '<' || ch === '>') {
      if (word !== null && /^\d+$/.test(word)) { word = null; }
      endWord();
      let op = ch;
      while (text[i + 1] === ch || (ch === '>' && text[i + 1] === '&') || (ch === '>' && text[i + 1] === '|')) { op += text[++i]; }
      if (op.startsWith('>&')) { while (/[\d-]/.test(text[i + 1] ?? '')) { i++; } continue; }
      words.push(op);
      continue;
    }
    word = (word ?? '') + ch;
  }
  endCommand();
  return { commands, nested };
}

/** A shell word as a path: `@file`, `--opt=file`, `file=@x` (curl) reduced to the file. */
function operandPaths(word) {
  const paths = [word];
  const eq = word.indexOf('=');
  if (eq !== -1) { paths.push(word.slice(eq + 1)); }
  return paths.flatMap(path => [path, path.replace(/^[@<]+/, '')]).filter(Boolean);
}

/** A glob (`.env*`, `.e?v`, `.[e]nv*`, `.*`) whose last segment matches a secret file name. */
function globReachesSecret(path) {
  if (!/[*?[{]/.test(path)) { return false; }
  const segments = path.replace(/\\/g, '/').split('/');
  const name = (segments.at(-1) ?? '').replace(/\{[^}]*\}/g, '*');
  const dirs = segments.slice(0, -1).map(segment => segment.toLowerCase());
  if (dirs.includes('.auth')) { return true; }
  // Without `dotglob` a pattern matches a dotfile only when it spells the leading dot.
  if (!name.startsWith('.')) { return false; }
  let source = '';
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '*') { source += '.*'; }
    else if (ch === '?') { source += '.'; }
    else if (ch === '[') {
      const end = name.indexOf(']', i + 1);
      if (end === -1) { source += '\\['; continue; }
      source += `[${name.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
      i = end;
    }
    else { source += ch.replace(/[.+^${}()|\\]/g, '\\$&'); }
  }
  let pattern;
  try { pattern = new RegExp(`^${source}$`, 'i'); }
  catch { return true; }
  return ['.env', '.env.local', '.env.production', '.env.development.local'].some(candidate => pattern.test(candidate));
}

const namesSecret = word => operandPaths(word).some(path => isSecretPath(path) || globReachesSecret(path));

/** The words of one simple command after `NAME=value` prefixes and wrappers (`sudo`, `xargs`, `env -i`...). */
function unwrap(words) {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && /^\w+=/.test(rest[0])) { rest = rest.slice(1); }
    const head = (rest[0] ?? '').split('/').at(-1)?.toLowerCase() ?? '';
    if (!WRAPPERS.has(head) || rest.length < 2) { return rest; }
    rest = rest.slice(1);
    while (rest.length > 1 && /^-/.test(rest[0])) { rest = rest.slice(1); }
    if (head === 'timeout' && /^\d/.test(rest[0] ?? '')) { rest = rest.slice(1); }
  }
}

/** True when one simple command reads a secret file. Depth-limited recursion through `bash -c` and friends. */
function simpleCommandReadsSecret(words, depth) {
  const inputs = [];
  const operands = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '<' || word === '<>') { if (words[i + 1] !== undefined) { inputs.push(words[++i]); } continue; }
    if (word === '<<' || word === '<<<' || /^>/.test(word)) { i++; continue; }
    operands.push(word);
  }
  if (inputs.some(namesSecret)) { return true; }
  const command = unwrap(operands);
  if (command.length === 0) { return false; }
  const name = command[0].split('/').at(-1).toLowerCase().replace(/\.exe$/, '');
  if (name === 'git' && command[1] === 'grep') { return grepFilesReadSecret(command.slice(2)); }
  if (SHELLS.has(name) || SHELLS.has(`${name}.exe`)) {
    const script = name === 'eval' ? command.slice(1).join(' ') : command[command.findIndex(word => /^-\w*c$|^-command$/i.test(word)) + 1];
    if (typeof script === 'string' && command.length > 1 && depth < 4 && shellReadsSecret(script, depth + 1)) { return true; }
  }
  if (SCRIPTERS.has(name)) {
    const flag = command.findIndex(word => /^-(?:\w*[ecp]|-eval|-print)$/.test(word));
    const script = flag === -1 ? '' : command[flag + 1] ?? '';
    return /(?:^|[^\w.-])(?:\.auth\/|\.claude\/settings\.local\.json|\.env(?:\.(?!example\b)[\w.-]+)?(?![\w.-]))/i.test(script)
      && !/\.env(?:\.[\w-]+)*\.schema\b/i.test(script);
  }
  if (name === 'find' && command.some(word => /^-(?:exec|execdir|ok|okdir|fprint)$/.test(word))) {
    return command.slice(1).some(namesSecret);
  }
  if (!READERS.has(name)) { return false; }
  if (MATCHERS.has(name)) { return grepFilesReadSecret(command.slice(1)); }
  const args = command.slice(1).filter(word => !/^-/.test(word) || word.includes('='));
  const read = COPIERS.has(name) ? args.slice(0, -1) : args;
  return read.some(namesSecret);
}

/** True when a shell line reads a secret file through any of its simple commands or substitutions. */
export function shellReadsSecret(line, depth = 0) {
  const { commands, nested } = lexShell(line);
  if (commands.some(words => simpleCommandReadsSecret(words, depth))) { return true; }
  return depth < 4 && nested.some(body => shellReadsSecret(body, depth + 1));
}

/** True when a shell line prints the environment (`printenv`, `env`, `varlock printenv|reveal`) or reads a secret file. */
export function shellCommandIsSecret(line) {
  const { commands } = lexShell(line);
  const printsEnvironment = commands.some((words) => {
    const plain = words.filter(word => !/^\w+=/.test(word));
    const command = unwrap(plain);
    const varlockLoad = command.includes('varlock') && command[command.indexOf('varlock') + 1] === 'load' && !command.includes('--agent');
    return varlockLoad || (plain.length > 0 && SECRET_COMMAND.test(plain.join(' ')));
  });
  return printsEnvironment || shellReadsSecret(line);
}

export const isText = value => typeof value === 'string';
const isOptionalText = value => value === undefined || value === null || isText(value);

export const REFUSAL = 'Refused (Critical Rule #1): secrets are used by name, never opened or printed. Presence check: bunx varlock load --agent.';

/** Why this Pi call is refused, or '' when it passes. Pure: a throwing `tool_call` handler blocks the tool. */
export function secretBlockReason(toolName, input) {
  const malformed = (toolName === 'read' && !isText(input?.path))
    || (toolName === 'bash' && !isText(input?.command))
    || (toolName === 'grep' && !(isOptionalText(input?.path) && isOptionalText(input?.glob)));
  if (malformed) { return `Refused: a ${toolName} call with a malformed path, glob or command cannot be checked against Critical Rule #1.`; }

  const readsSecret = (toolName === 'read' || toolName === 'grep') && isSecretPath(input?.path);
  const globsSecret = toolName === 'grep' && Boolean(input?.glob) && globNamesSecret(input.glob);
  const printsSecret = toolName === 'bash' && shellCommandIsSecret(input.command);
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
  if (isText(args)) { return shellCommandIsSecret(args) ? REFUSAL : ''; }
  if (typeof args !== 'object' || args === null) { return ''; }
  const matchesFiles = /glob|find|\bls\b|list/i.test(String(toolName));
  for (const [key, value] of Object.entries(args)) {
    if (!isText(value)) { continue; }
    if (PATH_KEYS.includes(key) && isSecretPath(value)) { return REFUSAL; }
    if (COMMAND_KEYS.includes(key) && shellCommandIsSecret(value)) { return REFUSAL; }
    if ((key === 'glob' || (key === 'pattern' && matchesFiles)) && globNamesSecret(value)) { return REFUSAL; }
  }
  return '';
}

/** The `preToolUse` stdout: a deny decision, or nothing. */
export function renderCopilotDecision(hookInput) {
  const reason = copilotSecretBlockReason(hookInput?.toolName, hookInput?.toolArgs);
  return reason ? `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason })}\n` : '';
}

/**
 * Why this Claude Code or Codex `PreToolUse` call is refused, or '' when it
 * passes. Both send `tool_name` plus `tool_input`; Codex names its shell tool
 * `Bash` with `tool_input.command`, like Claude Code (openai/codex, hooks).
 * Claude's `Read` and `Grep` are also covered by the deny list of
 * `.claude/settings.json`; checking them here keeps one rule for both.
 */
export function preToolUseSecretBlockReason(toolName, toolInput) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  if (toolName === 'Bash') { return isText(input.command) && shellCommandIsSecret(input.command) ? REFUSAL : ''; }
  if (toolName === 'Read' || toolName === 'Edit' || toolName === 'NotebookRead') { return isText(input.file_path) && isSecretPath(input.file_path) ? REFUSAL : ''; }
  if (toolName === 'Grep' || toolName === 'Glob') {
    const path = isText(input.path) && isSecretPath(input.path);
    const glob = isText(input.glob) && globNamesSecret(input.glob);
    const pattern = toolName === 'Glob' && isText(input.pattern) && globNamesSecret(input.pattern);
    return path || glob || pattern ? REFUSAL : '';
  }
  return '';
}

/** The Claude Code and Codex `PreToolUse` stdout: a deny decision, or nothing. */
export function renderPreToolUseDecision(hookInput) {
  const reason = preToolUseSecretBlockReason(hookInput?.tool_name, hookInput?.tool_input);
  return reason
    ? `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`
    : '';
}

/**
 * Why this OpenCode `tool.execute.before` call is refused, or '' when it
 * passes. OpenCode's tools are `read`, `grep`, `glob`, `bash` (opencode.ai
 * docs); the arguments are `filePath`, `path`, `include`, `pattern`, `command`.
 */
export function opencodeSecretBlockReason(tool, args) {
  const input = args && typeof args === 'object' ? args : {};
  if (tool === 'bash') { return isText(input.command) && shellCommandIsSecret(input.command) ? REFUSAL : ''; }
  if (tool === 'read' || tool === 'edit') { return [input.filePath, input.path].some(path => isText(path) && isSecretPath(path)) ? REFUSAL : ''; }
  if (tool === 'grep' || tool === 'glob' || tool === 'list') {
    const path = isText(input.path) && isSecretPath(input.path);
    const glob = [input.include, tool === 'glob' ? input.pattern : undefined].some(value => isText(value) && globNamesSecret(value));
    return path || glob ? REFUSAL : '';
  }
  return copilotSecretBlockReason(tool, input);
}

function readStdin() {
  try {
    if (process.stdin.isTTY) { return {}; }
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  }
  catch { return {}; }
}

if (process.argv[1]?.endsWith('secret-block.mjs')) {
  const harness = process.argv[process.argv.indexOf('--harness') + 1];
  const input = readStdin();
  process.stdout.write(harness === 'claude' || harness === 'codex' ? renderPreToolUseDecision(input) : renderCopilotDecision(input));
}
