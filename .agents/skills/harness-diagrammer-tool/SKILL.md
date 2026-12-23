---
name: harness-diagrammer-tool
description: "Map how a repo's agent harness decides whether a change ships, with proof for every arrow. Use when explaining or teaching the harness (instructions, hooks, MCP tools, EDD checks); building a README diagram, offline HTML view or Mermaid export of it."
license: MIT
compatibility: [claude-code, codex, opencode, pi]
allowed-tools: Bash(bun .agents/skills/harness-diagrammer-tool/scripts/cli.ts:*)
metadata:
  kind: utility
---

# Harness diagrammer

This skill turns the tracked files of a repo, at one commit, into a graph of its agent harness and renders it for teaching. It discovers instructions, agents, skills, hooks, extensions, MCP servers, scripts and workflows from the git tree, so any agentic repo scans without edits. The first view follows one QA pull request and its evidence: which instructions an agent loads, who it delegates to, what runs after an edit, which MCP servers are declared, what the evidence contract requires, and who posts the verdict. A reader sees why a PR waits, then opens the file and line behind any arrow.

The extractor is deterministic and needs no model. You add the narration afterwards, from the graph, never the other way around.

## Compact Rules

- Run the scan through the bundled CLI only: `bun .agents/skills/harness-diagrammer-tool/scripts/cli.ts scan [--repo <dir>] [--rev <rev>] [--out <home>] [--include-inferred]`. It reads tracked blobs at a pinned commit through `git`, so the working tree, untracked files and `.env*` are never read.
- Output goes to `~/.harness-map/<repo>/<revision>/` (`HARNESS_MAP_HOME` or `--out` moves the home). The CLI refuses a home inside the scanned checkout, because a scan must never change what it scans.
- Show only arrows that resolve to pinned `path:lines` evidence. `cli.ts verify <graph.json> --repo <dir>` re-checks that. An arrow you cannot ground is a gap or an `inferred` link, never a visible claim.
- Keep `inferred` links hidden unless the person asks. Never write `observed`: that status is reserved for run evidence, which v0.1 does not read.
- Never add a repo-specific file name to the extractor. Discover it from the tree, and report a gap only for a harness the project declares and has no tracked file for.
- Report a declared MCP server as disconnected unless a tracked skill or agent lists its tools. Declared is not called.
- Narrate from `graph.json` and `diagram.md` only. Quote `purpose`, `condition` and the evidence lines, and name every gap you leave out of the story.
- Never copy GitDiagram prompts, artwork or code. This tool is an independent design that borrows only the idea of a reviewed graph with source links.

## What a scan writes

| File | Use |
|---|---|
| `graph.json` | canonical graph, byte-identical for one commit |
| `graph.pr.mmd`, `graph.push.mmd` | Mermaid for each flow |
| `diagram.md` | both Mermaid blocks plus the source table, nodes and gaps |
| `view.html` | offline explorer: pan and zoom canvas, search, zone and kind filters, PR or push toggle, an inspector with the pinned source excerpt and its evidence lines highlighted, light and dark themes, keyboard and reduced-motion support |
| `illustrate-flow.<flow>.json` | `flow()` input for the optional `illustrate` skill |

The graph format is in `references/graph-schema.md`. Traps are in `references/gotchas.md`.

## Steps

1. Pick the revision. A plain `scan` pins `HEAD`. Pass `--rev <sha>` to map an older commit.
2. Run the scan. It prints the output folder and the counts of nodes, arrows and gaps.
3. Run `verify` on the written `graph.json`. Done when it prints that every arrow resolves.
4. Read `diagram.md`. Check that the story matches the repo: PR gate on one side, report after the push on the other.
5. Hand the person `view.html`, or the Mermaid blocks for a README. Done when they can say why a PR waits and open the source in under a minute.

## With nobody at the keyboard

Run steps 1 to 3 and report the folder, the counts and every gap. Skip the narration, and say so.
