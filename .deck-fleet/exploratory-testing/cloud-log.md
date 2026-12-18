# Cloud log: exploratory-testing deck

All times UTC, 2026-12-17.

| Step | Start | End | Notes |
|---|---|---|---|
| Session start | 22:30:03 | | cloned kit `skill-presentation-lead` to `/tmp/kit`; branch `docs/deck-exploratory-testing` had only the brief |
| 0 Install | 22:30:14 | 22:30:27 | `npm i playwright @playwright/cli`, `npx playwright install --with-deps chromium`: exit 0, no error |
| 1 Read | 22:30:27 | 22:33:00 | brief, standard, LESSONS, sprint-testing pilot (body and script), skill folder, current deck pair, callers |
| 2 Plan | 22:33:00 | 22:37 | plan.md committed and pushed (2af13d3) |
| 3 Build | 22:37 | 22:55 | generator outside the repo, both decks built, prettier-formatted; first push aefbaad |
| 5 Verify | 22:55 | 23:05 | review.cjs, hop.cjs, cover coverage, own hop-token and cover checks at 1440/768/390 light and dark; fixed cover h1 overflow, DB table wrap at 390, titlebar wrap; one background run hit the tool timeout and was re-run: clean |
| 6 Lessons | 22:49 | 22:50 | pulled kit (159b185); lessons 12 to 17 checked: no pageerror, no `/200/` chip regex, no machine paths, frame meta localized, chat window named `QA · Chat` |
| 7 Repo checks | 22:50 | 22:52 | `bun install --frozen-lockfile`, `format:check`, `docs:check` pass; `lint:check` exit 0 |
| Conductor audit | 00:18 | 00:27 | pulled kit again; rebuilt both decks from the current pilot (lessons 18 to 39 now come from the pilot: header spans, `--len` cover title, titlebar CSS, cut guard); `\b200\b` chip regex, shell prompt regex, non-breaking hyphen in the via line; hop tokens shortened to 12 characters or fewer; header gap measured on all 32 slides: 13 px at 390, 100 px at 768, 382 px at 1440 (ES and EN) |
