# Plan: agentic-qa-core deck

`agentic-qa-core` is a passive doctrine host: it creates nothing. The deck therefore follows what a workflow skill does with it, in four phases. `disable-model-invocation` is not set in its frontmatter, so Implicit is enabled.

## Phases

| # | Phase (ES / EN) | Decision or output | Tools shown |
|---|---|---|---|
| 0 | Cargar / Load | which `references/` files this task needs | chat, edit (Dependencies block), term (list and search) |
| 1 | Decidir / Decide | design cases, classify a defect, follow or escalate a decision | edit (case design), jira (defect fields), chat (decision) |
| 2 | Delegar / Delegate | the 7-component briefing, the dispatch pattern, secrets by name | edit (briefing), term (patterns, secret check) |
| 3 | Cerrar / Close | stage DoD, artifact statuses, session footer, proposed lessons | xray/jira (statuses), chat (footer), term (rule change order) |

Each phase ends with a 3-question checkpoint. Four maps, 4 quizzes.

## Carried objects (cargo)

`Dependencies` (phase 0), `DEMO-42` (design and defect), `Briefing` (delegate), `Footer` (close). Short, one line.

## Cover prompts (§2.1)

- Explicit: Claude Code `/agentic-qa-core test-design-doctrine DEMO-42`, Codex `$agentic-qa-core ...`, OpenCode `/agentic-qa-core ...`, Pi `/skill:agentic-qa-core ...`, keyed by host name.
- Implicit (same on every host): a sentence that matches the description ("Which shared QA doctrine applies when I derive test cases for DEMO-42?"). The line under it names a verified caller: `/sprint-testing` declares the dependency in its own `## Dependencies` block.
- Implicit is enabled (no `disable-model-invocation`).

## Entry routes and next skills

- Direct: a person asks which doctrine applies.
- By declaration: workflow skills (`sprint-testing`, `test-documentation`, `test-automation`, `shift-left-testing`, `regression-testing`, `project-discovery` and others, verified by search for `agentic-qa-core/references`) list the files they load in `## Dependencies`; `AGENTS.md` rules cite the same files.
- Next skills: the caller continues its own workflow; `/framework-development` owns edits to the doctrine.

## Coverage (source, no production deck existed → phase → Detail topic)

| Source | Phase | Detail topic |
|---|---|---|
| SKILL.md intro, Out of scope | 0 | Qué es y qué no hace |
| SKILL.md Compact Rules (load rules, clone-in-full) | 0 | Reglas compactas: carga |
| Dependency declaration, Install model | 0 | Bloque Dependencies; Carpeta e instalación |
| Cited-by columns | 0 | Invocación y quién la usa |
| test-design-doctrine | 1 | Diseño de pruebas |
| defect-management-doctrine, traceability-linking | 1 | Defectos |
| decision-protocol, decision-elicitation-doctrine, question-research, adversarial-verification | 1 | Protocolo de decisión |
| references table: design, defect and decision rows | 1 | Referencias · decidir |
| briefing-template | 2 | Briefing de 7 componentes |
| dispatch-patterns, orchestration-doctrine, behavioral-layer | 2 | Patrones de despacho |
| secret-hygiene, browser-sessions, test-accounts | 2 | Secretos y sesiones |
| preflight-gate, mcp-capabilities, acli-integration, api/db doctrine | 2 | Preflight y capacidades |
| references table: orchestration and tooling rows | 2 | Referencias · delegar |
| stage-gates, session-management | 3 | Gates de etapa |
| artifact-lifecycle | 3 | Ciclo de vida de artefactos |
| session-footer-contract, evidence-conventions | 3 | Pie de sesión y evidencia |
| skill-refinement-protocol, upstream-feedback | 3 | Refinamientos y feedback |
| SKILL.md rule-change order, core decks table | 3 | Cuando una regla cambia |
| references table: cycle and evidence rows | 3 | Referencias · cerrar |
