# Notes: shift-left-testing deck

Files changed: `packages/decks/shift-left-testing/how-it-works.{es,en}.html` (rebuilt on the sprint-testing pilot player). `shift-left-craft.*` untouched.

Shape: 36 slides = 3 opening, 4 maps, 4 checkpoints (3 questions each), 25 tool slides. Phases: Preparar/Prepare, Seleccionar/Select, Refinar/Refine, Entregar/Hand off. Tools: Chat, Terminal, Jira, VS Code (board frame reused for the fleet). 17 Detail topics per language, all production slides carried over.

Coverage: every production slide maps to a Detail topic (plan.md table). cover.cjs reports 5 (ES) and 6 (EN) production lines not found verbatim, all intentional: UPEX-100 keys changed to DEMO-100 (fictional keys), the `## Open Questions` fix, and the rewritten invocation block.

Untested: real touch devices, Safari/Firefox, a non-Chromium reduced-motion run (reduced motion was exercised in Chromium by the review tool).
