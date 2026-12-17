# exploratory-testing deck: notes

## Files changed
- `packages/decks/exploratory-testing/how-it-works.es.html`
- `packages/decks/exploratory-testing/how-it-works.en.html`

Both are rebuilt on the pilot player: 32 slides in 4 phases (Delimitar, Explorar, Refutar, Entregar), 4 quiz checkpoints, the Explicit/Implicit cover toggle with per-host prompts, and 14 Detalle topics.

## Coverage
Production text coverage against the 13 production sections: 14 templates, 0 missing text, in ES and EN. One topic (how to invoke it) is new and built from SKILL.md.

## Checks
- review.cjs: ES/EN parity, no console, page or network errors, no horizontal scroll, minimum font 16 (1440) and 12 (768, 390), pane area equal to the pilot baseline.
- hop tokens: 15 hops, none truncated, each moves 40 px or more, at 390 and 768 in both languages.
- format:check, lint:check and docs:check pass.

## Not tested
- Real devices and browsers other than Chromium.
- Reduced-motion and keyboard-only paths were not exercised end to end.
- The EN Detalle topics were checked through the template coverage tool, not opened one by one.
