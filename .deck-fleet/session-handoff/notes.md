# Notes: session-handoff deck

Files changed: `packages/decks/session-handoff/how-it-works.{es,en}.html` (rebuilt on the sprint-testing pilot player, with the fleet lessons 1-29 applied), and this folder.

Structure: 21 slides (cover, entry routes, folder tree, 4 phase maps, 8 tool slides: Chat, Terminal, VS Code), 4 checkpoints of 3 questions. Phases: Decidir, Capturar, Escribir, Lanzar. Handoffs between Chat, Terminal and VS Code carry `500k tokens`, `estado vivo`, `handoff-02.md`, `primer prompt`, `term_b71c`, `mem summary`.

Coverage: all 13 production slides are copied as Detalle/Details topics (13 templates, phases 1-4), see plan.md for the table. Production text kept as is except the CONFLICT items in feedback.md.

Verified: review.cjs (ES/EN parity true, no errors, area 0.55 at 1440, min font 16.7 at 1440 and 12 at 768/390, no hscroll, only the known `clip station`), hop.cjs (every tool change prints From cargo To), cover (every logo, Codex then Implicit then Explicit, ES and EN), grids at 3 widths in dark theme. Checks: docs:check, format:check, lint:check pass.

Untested: light theme only spot-checked (Detail panel at 1440), no real mobile device, no Firefox/WebKit, no reduced-motion-off video review of the hop motion beyond mid-hop captures at 390.
