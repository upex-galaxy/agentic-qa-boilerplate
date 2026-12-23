# Graph schema `harness-graph/1`

`graph.json` has `schema`, `parser`, `repo`, `revision` (full sha), `nodes`, `edges`, `gaps` and `rules`. Keys are sorted and nodes, edges and gaps are sorted by id, so one commit always produces the same bytes. No timestamp or absolute path is stored.

## Node

| Field | Meaning |
|---|---|
| `id` | scoped id such as `ci:<workflow file>`, `skill:<name>`, `hook:<file>#<event>:<matcher>` or `mcp:<server>` |
| `kind` | instruction, agent, skill, reference, worker, config, hook, script, artifact, mcp-server, event, ci-job, check, decision, policy |
| `zone` | instructions, skills, delegation, feedback (hooks and extensions), tools, policy or verdict |
| `status` | configured, documented, inferred or observed |
| `scenarios` | `pr`, `push` or both; the layout slot is the same in both |
| `pos` | grid column and row shared by every view |
| `connection` | MCP only: `called` or `disconnected` |
| `evidence` | list of evidence records |

## Edge

`from`, `verb` (reads, writes, invokes, delegates, returns, triggers, configures, gates, omits), `to`, `condition`, `status`, `scenarios`, `evidence`. A reader points at its input and a producer points at its output.

## Evidence

`{ path, lines: [start, end], rule, match }`. `match` is the regular expression that must hit at least one line in the range, so `verify` re-proves the claim from the pinned commit without trusting the graph.

## Status

| Status | Source |
|---|---|
| configured | read from a machine-readable manifest, workflow or hook registration |
| documented | stated in prose or a comment in a tracked file |
| inferred | a reasonable link no file states outright; hidden by default |
| observed | reserved for run evidence; v0.1 never emits it |

## Gaps

`manifest-missing`, `pattern-not-found`, `external` (lives outside tracked files, such as a user-level skill) and `not-inspected` (a remote setting, such as a host ruleset).
