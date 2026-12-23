# Graph schema `harness-graph/1`

`graph.json` has `schema`, `parser`, `repo`, `revision` (full sha), `nodes`, `edges`, `gaps` and `rules`. Keys are sorted and nodes, edges and gaps are sorted by id, so one commit always produces the same bytes. No timestamp or absolute path is stored.

## Node

| Field | Meaning |
|---|---|
| `id` | scoped id such as `ci:<workflow file>`, `skill:<name>`, `hook:<file>#<event>:<matcher>` or `mcp:<server>` |
| `kind` | instruction, agent, skill, command, worker, config, hook, extension, script, artifact, mcp-server, event, ci-job, check, decision, policy |
| `zone` | instructions, skills, delegation, feedback (hooks and extensions), tools, policy, verdict (what a change starts) or automation (what a person or a schedule starts) |
| `status` | configured, documented, inferred or observed |
| `scenarios` | `pr`, `push` or both. A workflow gets the flows that start it, directly or through another workflow |
| `group` | heading the card sits under inside its zone |
| `harness`, `event`, `matchers` | hooks only: who runs it, on which event, for which tools |
| `where` | checks only: `pre-push`, `ci` |
| `note` | a fact that needs its own line, such as other tracked copies of a skill |
| `connection` | MCP only: `called` or `disconnected` |
| `evidence` | list of evidence records |

## Edge

`from`, `verb` (reads, writes, invokes, delegates, returns, triggers, configures, requires, gates), `to`, `condition`, `status`, `scenarios`, `evidence`. A reader points at its input and a producer points at its output.

## Evidence

`{ path, lines: [start, end], rule, match }`. `match` is the regular expression that must hit at least one line in the range, so `verify` re-proves the claim from the pinned commit without trusting the graph.

## Status

| Status | Source |
|---|---|
| configured | read from a machine-readable manifest, workflow or hook registration |
| documented | stated in prose or a comment in a tracked file |
| inferred | a reasonable link no file states outright; hidden by default |
| observed | reserved for run evidence; the scan never emits it |

## Gaps

`manifest-missing`, `pattern-not-found`, `external` (lives outside tracked files, such as a user-level skill) and `not-inspected` (a remote setting, such as a host ruleset).

## From graph to page

| File | Job |
|---|---|
| `scripts/builder.ts` | evidence lookup, parsers and header reading |
| `scripts/extract.ts` | one function per part of the harness |
| `scripts/story.ts` | the question, the answer, the five stages, the route and the hook moments, all computed from the graph |
| `scripts/layout.ts` | the CI diagram: columns by order, lanes for long lines, so no line passes behind a card |
| `scripts/html.ts`, `scripts/view-client.ts`, `scripts/view-css.ts` | the page |
