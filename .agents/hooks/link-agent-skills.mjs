#!/usr/bin/env node
/**
 * @fileoverview Creates `.claude/skills`, the folder Claude Code reads skills
 * from, as a link to `.agents/skills/`, the only tracked copy. Every other
 * harness reads `.agents/skills/` natively. The link is gitignored and
 * generated: a symbolic link (`../.agents/skills`) on macOS and Linux, a
 * directory junction on Windows, which needs no privileges.
 *
 * Run by `bun install` (`prepare`) and by Claude Code's `SessionStart` hook
 * (`startup|resume`), so a fresh clone, a worktree and a cloud session get the
 * link before the first skill is used. `bun run agents:compat` repairs the
 * same link with the full contract check. Idempotent; never replaces a real
 * folder that has content; always exits 0, so it can never fail an install or
 * a session. Node built-ins only.
 *
 * Usage: node .agents/hooks/link-agent-skills.mjs [root] [--quiet]
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILLS_DIR = '.agents/skills';
export const LINK = '.claude/skills';
export const LINK_TARGET = '../.agents/skills';

/** Same folder once resolved. Windows folds case, and a junction keeps the drive letter's case it was made with. */
function same(a, b, platform, realpath) {
  try {
    const [x, y] = [realpath(a), realpath(b)];
    return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
  }
  catch { return false; }
}

/**
 * Makes `.claude/skills` link to `.agents/skills`. `platform` and `realpath` are for tests.
 * @returns {'linked' | 'ok' | 'replaced' | 'no-skills' | 'kept'} what happened
 */
export function ensureSkillsLink(root, { platform = process.platform, realpath = realpathSync.native } = {}) {
  const skills = join(root, SKILLS_DIR);
  const link = join(root, LINK);
  if (!existsSync(skills)) { return 'no-skills'; }
  let stat = null;
  try { stat = lstatSync(link); }
  catch {}
  let replaced = false;
  if (stat) {
    if (stat.isSymbolicLink()) {
      if (same(link, skills, platform, realpath)) { return 'ok'; }
      unlinkSync(link);
      replaced = true;
    }
    else if (stat.isDirectory()) {
      if (same(link, skills, platform, realpath)) { return 'ok'; }
      if (readdirSync(link).length > 0) { return 'kept'; }
      rmdirSync(link);
      replaced = true;
    }
    else if (readFileSync(link, 'utf8').trim() === LINK_TARGET) {
      // The text stub a checkout without symlink support leaves behind.
      unlinkSync(link);
      replaced = true;
    }
    else { return 'kept'; }
  }
  mkdirSync(dirname(link), { recursive: true });
  if (platform === 'win32') { symlinkSync(skills, link, 'junction'); }
  else { symlinkSync(LINK_TARGET, link); }
  return replaced ? 'replaced' : 'linked';
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const args = process.argv.slice(2);
  const quiet = args.includes('--quiet');
  const root = resolve(args.find(arg => !arg.startsWith('--')) ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  try {
    const result = ensureSkillsLink(root);
    if (!quiet || result === 'kept') {
      console.log(result === 'kept'
        ? `link-agent-skills: ${LINK} is a real folder or file with content; left alone. Move it aside and run bun run agents:compat.`
        : `link-agent-skills: ${LINK} ${result === 'no-skills' ? 'not linked, there is no .agents/skills' : result}`);
    }
  }
  catch (error) {
    console.log(`link-agent-skills: could not link ${LINK} (${error instanceof Error ? error.message : String(error)})`);
  }
}
