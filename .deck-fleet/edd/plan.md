# Plan: edd deck (new deck, second wave)

Source: `.agents/skills/edd/` (SKILL.md, references/*, scripts/*, evals/evals.json). No production deck exists, so the Detalle/Details topics are written from the skill sources. Base: the kit's `test-automation` pilot (current CSS and player), generated from one ES/EN data file.

## Cover (standard §2.1)

- Explicit: `/edd deliver DEMO-42` (Claude Code, OpenCode), `$edd deliver DEMO-42` (Codex), `/skill:edd deliver DEMO-42` (Pi). Keyed by host name.
- Implicit: "Entrega el cambio de DEMO-42 y espera hasta que el PR se fusione" / "Deliver the DEMO-42 change and wait until the PR merges" (matches the SKILL.md description: deliver by direct push or PR, wait on a PR, decide what needs a person). Verified caller named on the cover: `/git-flow-master` (its SKILL.md says to load `edd` before the first push, PR or merge).
- `SKILL.md` does not set `disable-model-invocation`, so Implicit stays enabled.

## Entry routes (slide 2)

1. Direct: a person asks to deliver a change, wait on a PR, or learn what still needs a person.
2. By caller: `/git-flow-master` loads it before the first push, PR or merge; a worker, routine or cloud session delivers the same way with nobody at the keyboard. The contract in `.agents/project.yaml` is an upstream input, not a caller. Next skills: `/git-flow-master` runs the git operations.

## Phases (4), tools and carried objects

| # | Phase | Tools (frames) | Cargo between tools |
|---|---|---|---|
| 1 | Planear / Plan | chat (request) → VS Code (`project.yaml` policy) → Terminal (`edd plan`) → Terminal (`edd doctor`) | `policy`, `depth` |
| 2 | Probar / Prove | Terminal (pre-push gate) → GitHub (EDD Run + judge) → Chat (reviewer session) → Terminal (`edd attest`) | `PR #210`, `attest` |
| 3 | Entregar / Deliver | Terminal (`verify --merge`) → GitHub (auto-merge) → Terminal (merge now, no `--auto`) | `PR #210`, `9f3c2a1` |
| 4 | Cerrar / Close | Terminal (watcher) → Chat (human gate) → Terminal (close-out) → Chat (combinations) | `Gate 1`, `5d1e9aa` |

Each phase ends with a 3-question checkpoint. Slides: 3 opening + 4 maps + 15 tool slides + 4 checkpoints = 26.

## Coverage table (source → phase → Detail topic)

| Source | Phase | Detail topic |
|---|---|---|
| SKILL.md intro, presets (`continuous`, `semi-continuous`, `team-review`) | 1 | 1 Doctrina |
| SKILL.md vocabulary table | 1 | 2 Vocabulario |
| contract.md: two shapes, core keys, extras, keys | 1 | 3 Contrato |
| contract.md: depth, gate keys, `--depth`, skill fragments, examples, doctor | 1 | 4 Profundidad |
| flows.md policy values (`direct_push_to_protected`, `merge_mode`) | 1 | 5 Política de push y merge |
| flows.md Flow 1, SKILL.md rules on `pre-push` | 2 | 6 Gate de pre-push |
| record-and-signature.md CI run evidence, judge cases | 2 | 7 Evidencia en CI |
| review-recipe.md, waiting.md author never reviews, reviewer session | 2 | 8 Revisión |
| record-and-signature.md record, evidence commit, signer rules | 2 | 9 Registro y firma |
| record-and-signature.md can/cannot guarantee, why not simpler | 2 | 10 Qué garantiza |
| flows.md Flow 2 and CI evidence default | 3 | 11 Flujo con PR |
| flows.md `verify --merge`, auto-merge trap, "when a PR changes under you" | 3 | 12 Verificar y fusionar |
| flows.md Flow 3 and Flow 4 | 3 | 13 Cadenas y promoción |
| waiting.md watcher, events, exit codes | 4 | 14 Vigilante |
| waiting.md tab label, waiting on a person, messages | 4 | 15 Etiqueta, espera y mensajes |
| human-gates.md | 4 | 16 Gates humanos |
| gotchas.md | 4 | 17 Gotchas |
| SKILL.md "With nobody at the keyboard", references table, evals | 4 | 18 Sin nadie al teclado y evals |
