# Runbook: rebuild one skill deck on the presentation standard, in the cloud

You are a Claude Code cloud session (Sonnet) in a fleet of about 60 sessions, one per skill. The coordinating session is the item 490 conductor (`skill-presentation-lead`). **Nobody will answer questions.** When something blocks you, write it in your log and in `feedback.md`, commit, push and stop. The conductor reads your branch and may send you messages later: when one arrives, do what it says, verify again and push again.

## What you get

You are on branch `docs/deck-<skill>` of one repository. If you started on a `claude/*` branch, switch to yours first. The branch carries `.deck-fleet/<skill>/brief.md`: the skill, its source folder, the deck paths, the repository's checks, and anything special about this unit. Read it first.

**If the branch already has work from an earlier session**, read `.deck-fleet/<skill>/cloud-log.md` and resume at the first unfinished step.

The kit lives in the public QA repository, branch `skill-presentation-lead`. Clone it read-only:

```bash
git clone -q --depth 1 -b skill-presentation-lead https://github.com/upex-galaxy/agentic-qa-boilerplate /tmp/kit
```

- `/tmp/kit/packages/decks/presentation-standard.md`: **the standard. Binding. Read all of it**, including §2.1 (the Explicit / Implicit toggle on the cover).
- `/tmp/kit/.deck-fleet/LESSONS.md`: lessons from other workers. Binding. It grows while the fleet runs.
- `/tmp/kit/packages/decks/sprint-testing/how-it-works.{es,en}.html` and `/tmp/kit/packages/decks/test-automation/how-it-works.{es,en}.html`: the approved pilots. Copy the player, CSS, icons, `screenFor` frames, `transfer`, map, breadcrumb, `#reader` dialog and checkpoints from them. Never reinvent the player.
- Already-approved decks on other frames you may reuse (read them from GitHub with `git fetch` of the public repos, or ignore them): `regression-testing` (CI run, report, verdict), `bug-screenshot-annotation` (image viewer, annotation), `project-context` (folder explorer), `vercel-cli` in agentic-dev-boilerplate (deploy dashboard), `wake-on` in agentic-user-skills (session window, PR page). Their branches are `docs/deck-<skill>`.
- `/tmp/kit/.deck-fleet/tools/`: review scripts (see step 5).

## What you produce

Both `how-it-works.es.html` and `how-it-works.en.html` for your skill, at the path the brief gives, offline, self-contained, following the standard. The content already exists (the skill sources and the current deck): your job is to place it well on the design, with surgical changes. Copy the production deck text into the Detalle/Details topics as is; change it only where it contradicts the current skill, and record each change in `feedback.md`.

## Steps

Time every step. At the start run `date -u +%FT%TZ`, and write in `.deck-fleet/<skill>/cloud-log.md` the UTC start and end of each step and any literal error.

0. **Install.** Run, and log the times:
   ```bash
   mkdir -p /tmp/pw && cd /tmp/pw && npm init -y >/dev/null && npm i -s playwright @playwright/cli
   npx playwright install --with-deps chromium
   export PW=/tmp/pw/node_modules/playwright PATH=/tmp/pw/node_modules/.bin:$PATH
   ```
   If the browser download fails, write `BLOCKED: browser download` with the literal error in the log and `feedback.md`, push, and continue building without screenshots; say so in the delivery.
1. **Read.** The brief, the standard, LESSONS, one pilot in full (Spanish), the whole skill folder (SKILL.md, references, templates, scripts, evals) and the callers and receivers of the skill (search the repo for its name). Read the existing deck pair if there is one.
2. **Plan.** Write `.deck-fleet/<skill>/plan.md`: phases (adapt the number to the skill), the tools each phase touches, the carried objects, the cover's explicit and implicit prompts (§2.1; check `disable-model-invocation` in the SKILL.md frontmatter), the entry routes and the next skills, and the coverage table (each production topic → phase → Detail topic). Commit and push (`docs: plan the <skill> deck`). This push is your first sign of life.
3. **Build** both files. Same slide order, phase IDs, reveal counts, routes and correct answers in ES and EN. The ES deck uses correct accents and only the closing `?` and `!`, like the pilots.
4. **Checkpoint.** Commit and push the decks.
5. **Verify with the tools and with your own eyes.** From the repo root:
   ```bash
   T=/tmp/kit/.deck-fleet/tools; D=<deck folder>
   node $T/review.cjs $PWD/$D/how-it-works.es.html $PWD/$D/how-it-works.en.html > /tmp/review.json; python3 $T/sum.py /tmp/review.json
   node $T/hop.cjs $PWD/$D/how-it-works.es.html            # every adjacent tool change must print "From cargo To", never "same" for different apps
   node $T/mid.cjs $PWD/$D/how-it-works.es.html <n> /tmp/mid-<n>.png   # phone capture 1.5 s into the hop arriving at slide n
   node $T/shot.cjs $PWD/$D/how-it-works.es.html <n> <step> <w> <h> /tmp/s.png
   ```
   Pass criteria: ES/EN parity true; no errors; at 1440 the pane area is about 0.55 and the minimum font inside it at least 16 px; at 768 and 390 at least 12 px; no `hscroll`; the `clip station` finding is a known false positive, every other `clip` must be looked at. Then **look**: open your screenshots (cover in both toggle states and every logo, one map, every new tool frame, every phone hop, a checkpoint, the Detail panel) with the Read tool at 1440×900, 768×1024 and 390×844, light and dark. Fix what looks wrong. Two fix rounds at most, then record what is left.
6. **Re-read LESSONS.** `git -C /tmp/kit pull -q` and apply any new lesson. Verify again what it touched.
7. **Repository checks.** Run the checks the brief lists (light ones only: format, lint, the repo's doc or skill checks). Never run an E2E or Playwright test suite of the repo.
8. **Evidence and feedback.** Save to `.deck-fleet/<skill>/`:
   - `grid-{es,en}-{1440,768,390}.jpg`: one contact sheet per width and language (JPEG, at most 1.5 MB each).
   - `notes.md`: files changed, coverage summary, untested environments.
   - `feedback.md`: lines starting `LESSON:` for any error you found and fixed that could repeat in other skills (say how to detect it and how to fix it), `CONFLICT:` for production text that contradicted the skill and what you did, `STANDARD:` for something the standard did not cover and how you solved it, `DOUBT:` for anything Ely should decide. Empty sections are fine.
9. **Delivery marker.** Write `.deck-fleet/<skill>/delivery.json`: `{"unit":"<skill>","files":[...],"duration_min":n,"checks":"pass|fail: ...","verified_widths":[1440,768,390],"blocked":null|"..."}`.
10. **Commit and push** to your branch only (`git push origin HEAD`). Messages in English, present tense, semantic prefix (`docs:`), ending exactly with:
    ```
    Worktree: cloud
    Session: deck-fleet · <your session id>
    ```
    (`echo "${CLAUDE_CODE_REMOTE_SESSION_ID/#cse_/session_}"`). No `Co-Authored-By`, no `Claude-Session`, no mention of Claude or AI.

## Rules

- Touch only your skill's deck files, its `.deck-fleet/<skill>/` folder and, only if the brief says so, one index line. Never another skill's deck, never the kit, never `main`.
- Do not open a pull request (the conductor already opened one). Do not merge anything.
- No credentials, private records or machine paths in a deck. Examples are fictional and labelled.
- Never read `.env*` files. Never run the repo's E2E suites, video renders or transcription.
- If a long command runs in the background, wait for it with a foreground `sleep` loop; do not end your turn while it runs.
