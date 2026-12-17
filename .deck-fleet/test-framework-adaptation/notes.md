# Notes: test-framework-adaptation

Files changed: `packages/decks/test-framework-adaptation/how-it-works.{es,en}.html` (rebuilt on the pilot player from one ES/EN data file), this folder.

Structure: 36 slides, 4 phases (Analizar/Analyze, Cablear/Wire, Construir/Build, Validar/Validate), a checkpoint of 3 questions per phase, 17 Detail topics (all 17 production sections, copied as is, see feedback.md for the three edits). Tool frames: chat, terminal, editor, diff, browser. Skill phases 0-2 sit in phase 1 (plan approval is its end), 3-5 in phase 2, 6-7 in phase 3, 8-9 in phase 4.

Coverage: every production section maps to one Detail topic (plan.md table). `cover.cjs` reports only the kicker counters and the invocation card as differing.

Verified: ES/EN parity, no page errors, area 0.55 at 1440 (font 16.7), min font 12 at 768/390, no hscroll, hops print "From cargo To", token moves and never ellipsizes at 390/768, cover prompts per host in both languages, quiz flow, Detail panel on phone. Grids: light/dark mixed (es 1440 dark, 768 light, 390 dark; en 1440 light, 768 dark, 390 light).

Untested: real devices, Safari/Firefox, reduced-motion hops by eye (only the reduce mode screenshots).
