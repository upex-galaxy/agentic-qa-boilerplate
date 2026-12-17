# Plan: exploratory-testing deck

Kind: rebuild on the pilot player. Source of truth: `.agents/skills/exploratory-testing/` (SKILL.md and its three references), `agentic-qa-core/references/stage-gates.md` (Execution without a ticket). Current deck pair is the production text that goes into Detalle/Details.

## Cover (§2.1)

- `SKILL.md` frontmatter has no `disable-model-invocation`, so both states are enabled.
- Explicit, same fictional arguments on every host: Claude Code `/exploratory-testing module orders`, Codex `$exploratory-testing module orders`, OpenCode `/exploratory-testing module orders`, Pi `/skill:exploratory-testing module orders`.
- Implicit (same sentence on every host), written from the skill description: ES «Explora el módulo de pedidos de staging sin ticket y busca bugs», EN "Explore the orders module on staging, no ticket, and hunt for bugs". Line under it: the agent recognizes the request from the skill description; `/sprint-testing` points ticket-free exploration here.
- The highlighted token is derived per prompt (`orders` in the explicit one, `pedidos` / `orders` in the implicit one).

## Entry routes and next skills

- Direct: a person names a flow, a module or a sweep (first `$ARGUMENTS` token `flow|module|sweep`).
- Implicit callers (verified): `/sprint-testing` ("Explore a module, a flow or the whole product with no ticket → `exploratory-testing`"), `/agentic-qa-onboard` lists it; `/test-documentation` proposes an exploratory charter for an uncharacterized behaviour. A named ticket key goes the other way, to `/sprint-testing`.
- Upstream artifact (not a caller): the gap list of `/project-context` mode `coverage`.
- Next skills: `/test-documentation` (candidate-scenarios.md, NEW and WEAK, only `oracle: confirmed` is scored), `/sprint-testing` (filed bugs re-enter its retest), `/project-context` modes `e2e|api|data` (missing map sections), `/project-context coverage` (next run shows closed gaps).

## Phases (4), tools and carried objects

| # | Phase | Steps of the skill | Tools touched | Carried objects |
|---|---|---|---|---|
| 1 | Delimitar | Phase 0 resume, preflight, Charter, coverage view | Chat, Terminal, VS Code, Xray | `orders`, `charter.md`, `coverage-view` |
| 2 | Explorar | Recon (parallel), never-call, mutation budget | Chat, DBHub, Terminal, Browser, VS Code | `orders:9001`, `recon JSON`, `created_rows` |
| 3 | Refutar | Refute (parallel) and Tie-break (main thread) | Terminal, VS Code | `L-103`, `F01`, `F02` |
| 4 | Entregar | Handoff: candidates, oracle deck, anchor, bugs, cleanup, close | VS Code, Browser (mkd deck), Jira, Terminal, Chat | `CAND-01`, `Tech Story`, `DEMO-96`, `session.md` |

Slides (31): 0 cover, 1 invocation, 2 folder, then per phase one map, the tool scenes and a checkpoint (3 questions): P1 slides 3-8, P2 9-16, P3 17-22, P4 23-30.

## Coverage table: production topic → phase → Detail topic

| Production slide (ES and EN) | Phase | Detail topic |
|---|---|---|
| 1 Portada | 1 | Portada |
| 2 Mapa del workflow | 1 | Mapa del workflow |
| 3 Modos de entrada | 1 | Modos de entrada |
| 4 Charter | 1 | Charter |
| 5 Cobertura existente | 1 | Cobertura existente |
| (invocation, new from SKILL.md and §2.1) | 1 | Cómo invocarlo |
| 6 Recon | 2 | Recon |
| 11 Límites de la ronda | 2 | Límites de la ronda |
| 7 Refute | 3 | Refute |
| 8 Tie-break | 3 | Tie-break |
| 9 Oráculo y resultados | 4 | Oráculo y resultados |
| 10 Handoff | 4 | Handoff |
| 12 Contrato agéntico | 4 | Contrato agéntico |
| 13 Cierre | 4 | Cierre |

Notes: every production topic keeps its text, tables and notes. Production never says a host "names the skill in prose", so no old invocation note needs correcting. `Límites de la ronda` sits in phase 2 (never-call and mutation budget are Recon rules); the cleanup scene of phase 4 opens the Handoff topic.
