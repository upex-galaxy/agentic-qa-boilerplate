# ADR-0031 — AGENTS.md without CLAUDE.md, one skills copy, shell secret block

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** framework owner
- **Tags:** harnesses, instructions, skills, secrets, claude-code
- **Supersedes:** the `CLAUDE.md` shim part of ADR-0012
- **Superseded by:** —

---

## Context

The boilerplate kept a one-line `CLAUDE.md` (`@AGENTS.md`) because Claude Code read only `CLAUDE.md`. Claude Code now reads `AGENTS.md` natively. The memory docs (code.claude.com/docs/en/memory, section "AGENTS.md", read 2026-12-18) say: "Claude Code can read `AGENTS.md` as your project instructions, so a repository already set up for other coding agents works without adding a `CLAUDE.md`, an import, or a setting." It needs v2.1.277 or later, and by default it reads `AGENTS.md` only when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` sits in the working directory or above it. The same page says a `CLAUDE.md` that only holds `@AGENTS.md` can be removed.

Skills already live once in `.agents/skills/`, and every harness but Claude Code reads that folder. Claude Code reads `.claude/skills`, a generated link that only `bun run agents:compat` created, so a fresh clone or a cloud session had no skills until someone ran it.

The secret block of Critical Rule #1 refused direct reads (`Read(.env)`) on every harness but let shell commands through: `cat .env`, `grep KEY .env.local` or `cp .env /tmp/x` passed on Pi, Antigravity and Copilot, and Codex had no block at all.

## Decision

1. The boilerplate ships no `CLAUDE.md`. `AGENTS.md` is read natively by every harness. `agents:compat:check` fails on a root `CLAUDE.md` that does not import `AGENTS.md` and on the retired shim; `bun run agents:compat` and `bun sync` delete the shim only when it is unmodified, and a project's own `CLAUDE.md` is never deleted. The cross-harness migration promotes a legacy `CLAUDE.md` to `AGENTS.md` and deletes it (backup kept). `setup:doctor` warns about a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` above the checkout, and the setup preflight warns about a Claude Code older than v2.1.277.
2. `.agents/skills/` is the only tracked skills copy. `.claude/skills` is a gitignored link (symlink on macOS and Linux, junction on Windows) made by `.agents/hooks/link-agent-skills.mjs`, which `bun install` (`prepare`) and Claude Code's `SessionStart` (`startup|resume`) run, plus `bun run agents:compat`.
3. One shell reader, `.agents/hooks/secret-block.mjs`, refuses a shell command that reads `.env*`, `.auth/**` or `.claude/settings.local.json` on every harness: a `PreToolUse` hook on Claude Code and Codex, the plugin's `execute.before` hook on OpenCode, and the existing adapters on Pi, Antigravity and Copilot. `varlock load --agent`, `source .auth/tokens.env && curl ...`, `cp .env.example .env`, `--env-file` flags and presence checks pass.

## Consequences

- **Positive:** one instruction file and one skills copy for every harness; a cloud session gets the skills link on start; `cat .env` is refused everywhere, tested per harness in `cli/lib/secret-block.test.ts`.
- **Negative / trade-offs:** Claude Code before v2.1.277, a session with the built-in AGENTS.md plugin disabled, or one with a `CLAUDE.md` above the checkout starts without the project instructions. The shell reader is a seatbelt: a command that reaches a secret file without spelling its name passes.
- **Neutral / follow-ups:** Copilot CLI would load a project `CLAUDE.md` that imports `AGENTS.md` next to `AGENTS.md`, so the text arrives twice there.

## Alternatives considered

- **Keep the shim** — it costs nothing on disk, but it keeps a second instruction entry point, makes Copilot load the text twice, and the official docs now say it can go.
- **Commit `.claude/skills` as a copy** — two copies drift; a link keeps one source.
- **Deny lists only** — Claude's `Bash(cat .env*)` patterns are prefix matches that miss `grep X .env`, quotes and pipes, and Codex, Pi, Antigravity and Copilot have no deny list a repo can commit.

## References

- https://code.claude.com/docs/en/memory (sections "AGENTS.md", "When AGENTS.md support is unavailable", "Remove an earlier AGENTS.md workaround")
- ADR-0012 (declared harnesses)
