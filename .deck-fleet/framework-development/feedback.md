LESSON: A fresh cloud checkout needs `bun install --frozen-lockfile` and `bun run agents:compat` before the pre-push hook passes (the `.claude/skills` alias is missing otherwise).
LESSON: Slide captions are injected with innerHTML, so a literal <change-name> or <slug> vanishes; write it as &lt;change-name&gt;.
LESSON: A phrase like "bun run <word>" in prose is parsed by docs:check as a script reference and fails with unknown script; reword it.
LESSON: On phones the titlebar wraps long names ("EXAMPL E", "VS Code" on two lines); `.titlebar strong,.titlebar small{flex:none;white-space:nowrap}` plus `.titlebar span{min-width:0}` fixes it.
LESSON: packages/decks/ is in .prettierignore, so format the generated decks with `prettier --write --ignore-path /dev/null`.
STANDARD: The 5 production phases were mapped to the 4-phase grid as Scope, Plan, Code, Verify (Archive folds into Verify).
STANDARD: Reader styling needed extra rules for #reading code and the production flow classes ref-n, ref-t, ref-wf-lane, ref-lane-good, ref-lane-bad; the standard styles only ref-kicker, ref-card, ref-chip, ref-mono, ref-notes and tables.
STANDARD: The cover h1 needed font-size min(6.4rem,6.6vw) to fit a 22-character name without hitting the 16 px side margin on phones.
DOUBT: Production Detail says launch.txt exists because without it a person pastes the commands by hand; SKILL.md is silent on that, kept as is.
DOUBT: The production Rieles topic does not mention Rule #18 (no comments in code); SKILL.md does not require it there, kept as is.
DOUBT: The cli/ topic names an AGENT-HARNESSES.md eyebrow that SKILL.md does not cite; kept as is.
CONFLICT: [es] doc1: dropped the old keyboard-shortcut sentence (S presenter, O overview, F fullscreen): those keys do not exist in the new player
CONFLICT: [es] doc6: "(slide 12)" -> "(ver «Si el cambio es una skill»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [es] doc6: "(slide siguiente)" -> "(ver «ADR»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [es] doc8: "de la slide 10" -> "de «Docs follow-through»" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [es] doc13: "(slide 14)" -> "(ver «cli/ cerrado a imports»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [es] doc17: production said OpenCode and Codex load the skill by name; the standard §2.1 gives OpenCode "/skill" and Codex "$skill". Rewrote the invocation line (Pi unchanged).
CONFLICT: [en] doc1: dropped the old keyboard-shortcut sentence (S presenter, O overview, F fullscreen): those keys do not exist in the new player
CONFLICT: [en] doc6: "(slide 12)" -> "(see «When the change is a skill»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [en] doc6: "(next slide)" -> "(see «ADR»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [en] doc8: "from slide 10" -> "from «Docs follow-through»" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [en] doc13: "(slide 14)" -> "(see «cli/ closed to imports»)" (the old deck numbered its slides; the new one navigates by topic)
CONFLICT: [en] doc17: production said OpenCode and Codex load the skill by name; the standard §2.1 gives OpenCode "/skill" and Codex "$skill". Rewrote the invocation line (Pi unchanged).
CONFLICT: all 17 production kickers lost their "N de/of 17" counter (summarized: 32 NOTE lines in the build log).
LESSON: After a kit pull the pilot may already carry earlier lessons (header .nm/.ct spans, --len cover title, titlebar nowrap, wire ellipsis, x.route and x.branch on diff and edit frames); rebuild from the new pilot and delete the generator overrides that duplicate it.
DOUBT: At 390 the pilot's own header clamp (11.3 to 11.9 px with Detalle visible) and its .eyebrow (10.6 px) sit below 12 px; both come from the pilot CSS, not from this deck, so I left them.
