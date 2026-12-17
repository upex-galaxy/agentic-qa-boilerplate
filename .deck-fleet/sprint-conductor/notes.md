# Notes: sprint-conductor deck

Rebuild of `how-it-works.{es,en}.html` on the pilot player (sprint-testing). 35 slides in 4 phases (Boot, Watch, Close, Resume), 4 checkpoints, 12 Detail topics taken from the production deck.

## What is different from the pilot

- Two new frames: `orca` (the Orca Run, workers and mailbox screen) and `sboard` (Sprint Board with queue, needs-you and inbox).
- The origin slide has three reveals (Person path, Sentinel path, merge into `/sprint-conductor`); CSS covers `data-step` 0, 1 and 2.
- Status chips extended (HELD, STALE, MOVED red; LIVE, READY, DONE, CURRENT, CLOSED green); the `200` match is anchored.
- The terminal prompt arrow also marks `git` commands.
- Detail layout CSS for `ref-row` and `ref-wmap`; phone title bars and `#sample` guarded (lessons 18, 20).
- Cover title `min(6.4rem, 9.6vw)` so `/sprint-conductor` fits at 390 and 768 (lesson 2).

## Verification

- `review.cjs`/`sum.py`: ES/EN parity (35 slides, same kinds and phases), no page errors, no horizontal scroll. Pane area 0.55 at 1440 and 0.36 to 0.40 at 768 and 390. Min font 16.7 at 1440 and 12 on small screens. Only the known `clip station` false positive remains.
- `hop.cjs` and `mid.cjs`: every tool change shows the cargo hop; phone hops checked by eye.
- Token check at 390 and 768 (ES, EN): 0 ellipsis, token moves at least 62 px.
- Cover: every logo in Explicit types the right host prompt (Claude Code and OpenCode `/`, Codex `$`, Pi `/skill:`); Implicit shows the sentence and the via note; Codex to Implicit to Explicit works. 0 external requests, 0 console errors.
- Title bars: no letter-by-letter wrap at 390 and 768 in any slide.
- Detail panel opened for every topic at 1440 dark, 390 light: no horizontal scroll.
- Visual passes: 1440, 768, 390 in dark; 1440 (EN) and 390 (ES) in light.
- Repo: `format:check`, `lint:check`, `docs:check` pass; the pre-push hook passed types, repo gates and docs on earlier pushes. Deck files also pass `prettier --check --ignore-path /dev/null`. No E2E suite run.

## Not verified

- Real touch devices and Safari/Firefox (Chromium only).
- Detail text was compared by eye against production, not by a script.
