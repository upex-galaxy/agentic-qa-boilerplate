# Phase 2 standard for skill presentations

Use the round 7 pilots in the approved kit as the source for the player, styles, inline SVGs and interactions. Each worker owns one skill and its two localized files. The conductor supplies the kit branch. Keep shared kit edits with the conductor.

| Reference in the QA repository | Use it to study |
| --- | --- |
| `packages/decks/sprint-testing/how-it-works.{es,en}.html` | A ticket moving through Jira, a terminal, GitHub, a browser, an API, a database and a QA report |
| `packages/decks/test-automation/how-it-works.{es,en}.html` | A read-only alternative, an approval gate, editor changes, verification and a handoff to Git |

The pilot HTML files contain their own CSS, JavaScript, icons, example data and reference content. Workers can read them directly. The local design session, a running server, credentials and live tool access are unnecessary.

## 1. Trace the skill before writing

Read the whole assigned skill, including references, templates, scripts and evaluation examples. Follow calls to related skills far enough to verify who invokes it, who supplies earlier work and who receives each output. Check supported harnesses and invocation syntax in the host repository. Record where the agent needs permission, where a missing prerequisite stops work and which actions are conditional.

Snapshot both existing production HTMLs before editing. Inventory visible sections, diagrams, notes, tables, decision rules, command examples, links and code. Assign each topic to a phase and record its source, translated counterpart and destination. When a production rule conflicts with the current skill, preserve its context, make the applicable rule explicit and flag the conflict for the conductor. For a skill without a production deck, use the skill sources to build the reference.

Deliver a single, offline-capable `how-it-works.es.html` and `how-it-works.en.html` in the repository's existing deck location. Use fictional inputs and visibly label concrete examples. Keep implementation names and commands exact. Never copy credentials, private records or machine-specific paths.

## 2. Build a self-guided narrative

| Position | Reader sees | Interaction |
| --- | --- | --- |
| 1 | Huge literal `/skill-name`, purpose, compact agent input with an Explicit / Implicit toggle, and supported harness logos | A logo changes the example prompt and its label; the toggle switches between the two ways to call the skill (§2.1). Keep the active logo and toggle state accessible and preserve source attribution. |
| 2 | Where the task comes from | Reveal a direct request, then verified implicit callers or other entry routes. Distinguish callers from upstream artifacts. |
| 3 | Actual folder tree and the purpose of each part | Reveal one node per Next. A file list gives access to long directories. |
| 4 | Full procedure, one strong outcome title, a connected node for each phase | First show every phase. Next focuses the first one. Nodes can jump to a phase. |
| Each phase | Input, agent action, observed result, decision, output | Open the active node into the tool. Use a discreet breadcrumb above it and a short explanation below it. |
| Phase end | A checkpoint with several questions | Ask one question at a time, explain each answer, show a score and offer a retry. |
| Next phase | Same map with the next node highlighted | Move the focus along the route, dim peers and open the next tool on Next. |
| Last phase | Verified report, unresolved work and who uses the results | Explain combinations with other skills and their conditions before the final checkpoint. Offer restart. |

### 2.1 Explicit and implicit invocation on the cover

The cover input carries a small two-state toggle, **Explícita / Implícita** in Spanish and **Explicit / Implicit** in English, placed on the input's own row (above the typed text or beside the example label), styled like the logo buttons and announced with `aria-pressed`. It is part of the cover, so it never adds a slide or a reveal, and switching it keeps the selected logo.

- **Explicit** shows the skill called by name with a slash: `/skill-name <arguments>` in Claude Code (terminal and desktop app), OpenCode and any other host. The only exception is Codex, which uses `$skill-name <arguments>`. Pi keeps its own `/skill:skill-name <arguments>` form. Use the same fictional arguments across hosts.
- **Implicit** shows a plain sentence a person would type without naming the skill, written so it matches the skill's `description` (the agent picks the skill from that description). Under it, one short line says that the agent recognizes the request from the skill's description and that other skills can also call it this way, naming one verified caller when the skill has one. The implicit sentence is the same on every host.
- A skill whose `SKILL.md` sets `disable-model-invocation: true` shows the Implicit state disabled with the reason ("Solo explícita: esta skill no se activa sola" / "Explicit only: this skill never triggers on its own").
- The default state is Explicit. Reduced motion shows the text without the typing animation. Any invocation note in the Detail topics must agree with these forms; correct an older production note that says a host names the skill in prose.

Choose phases around meaningful decisions or outputs. The pilots use four phases and three questions per checkpoint. Adapt the number of phases and slides to the skill. Show side routes and early exits, including read-only work, where they diverge. Use third person from the agent's point of view. Each caption should explain what the action proves or why the next decision follows. Keep the example subordinate to the skill.

## 3. Reuse the player

- Preserve the quiet palette, type, opening layout, light and dark themes, native controls and visible focus. Keep the slash name, current slide and total in the header. Count a map visit or checkpoint once. Reveals, answers, dialogs, retries and logo changes stay within a slide.
- Adapt `slides`, `phases`, the phase icons and their grid together. Derive navigation, progress and the outline from the same data. Keep translated slides in the same order with identical phase IDs, reveal counts, routes and correct answers.
- In each tool scene, match every `frames` entry to one `words` caption. Supply the tool-specific `meta`, the reference topic in `doc` and the carried object in `cargo`. Only trusted, authored static markup belongs in the HTML. Escape code and untrusted text.
- The breadcrumb reads `Skill › phase number · phase › step`. Its phase button returns to the current map. On phones the header supplies the skill name. Keep the large title on maps only after the opening.
- Next and Back move one reveal, including keyboard arrows. Preserve index jumps, Home, End, theme switching, native dialog dismissal and progress announcements. Freeze slide shortcuts while a dialog is open. Keep answers across visits, require a choice before advancing within a question, allow any score and reset only the requested checkpoint on retry.

## 4. Make the handoff visible

Use `screenFor` to render a recognizable application window. Reuse the closest frame and strip controls unrelated to the decision. Add a new frame when the skill uses another tool. Show literal operation and consequence, with the same synthetic identifier across connected steps.

| Pilot kind | Content to show |
| --- | --- |
| `chat` | Prompt, agent reply, scope or handoff |
| `jira`, `board`, `issue`, `xray` | Key, status, fields, assignee, work queue, case or approval |
| `gh`, `diff`, `edit` | PR and branches, changed lines, file path, selected code and review finding |
| `term` | Prompt, command or clearly distinguished operation, output and failure state |
| `web`, `form`, `save` | Address, field, user-visible state, network event and follow-up read |
| `db` | Query, record identity, original value, result and cleanup |

For a tool change, preserve the outgoing window. In `transfer`, reduce both windows into previews and move a labeled token from the source to the destination. Carry the actual ticket, commit, fixture, query key or decision. Keep the token label on one line of about 15 characters or fewer, so it still travels on a phone; the destination window shows the full name. Guard the token with `white-space: nowrap` and a responsive `max-width` (46% on desktop, 56% up to 960 px, 64% up to 720 px), and check that no hop shows an ellipsis at 390 or 768. Expand the destination, then run its action. For a change inside the same tool, keep the frame in place and update the relevant field, line, card or result. Keep all mockups illustrative and inert.

| Motion | Pilot timing and purpose |
| --- | --- |
| Map focus | About 1.4 seconds of travel, followed by an overlapping 1.16 second emphasis. Reserve the outline for the active phase. Hover uses an underline. |
| Map into work | Expand from the selected node over 1.32 seconds. |
| Tool change | About 2.84 seconds including a readable hold and over one second of actual token travel. Then show the agent's action. |
| Within a tool | Allow roughly 1.8 seconds for the pointer, selection and response, or command and output. Short fades support the sequence. |

Use transforms and opacity for travel. Keep key sequences interruptible and under five seconds. Cancel stale motion on rapid navigation and remove outgoing nodes at the end. No looping, forced wait or automatic progression. With reduced motion, show the settled result immediately and preserve the source, destination and carried object in a static label.

## 5. Keep reference depth optional

Place **Detalle / Details** in the header on the map, drill-downs and checkpoints. Start closed. One action opens the topic matching that step, with the current phase in the heading. Use the native `#reader` dialog, topic selector and previous/next controls. Each localized topic lives in an inert `template` with its phase, stable ID and label. Render one topic at a time.

Preserve the production rules, exceptions, thresholds, examples, notes and table relationships. Remove old player scripts, sizing, duplicate IDs and animation hooks. Keep code line breaks. Label table cells with their column names when stacking them on phones. Provide a visible close control and Escape. Closing restores the exact position, theme and answers. The narrative must work without opening this panel.

## 6. Verify before handoff

Read `presentation-lessons.md` first: it lists the traps the first full rebuild hit and how to detect each one.

1. Open both standalone files offline in a browser. Exercise every reveal in both themes at `1440 × 900`, `768 × 1024` and `390 × 844`. Check for external requests, console errors, clipping, missing translations and unintended scroll. Inspect screenshot grids at all three widths.
2. Measure the settled window against the viewport. Target at least half the desktop area and at least 16 px for visible text inside the mockup at 1440. The pilots use roughly 55%. On tablet and phone aim for at least 12 px for labels and 16 px for explanatory text. Collapse sidebars first. Stack the map and handoff previews on narrow screens. Avoid scaling the whole slide.
3. Run with motion enabled and reduced. Sample a handoff before, during and after travel. Check that both app names and the moving object remain legible, the token changes position, and only the destination remains. Check each phase transition, interruption and keyboard path.
4. Exercise all logos, tree controls, index, breadcrumb, theme toggle, dialogs, checkpoint responses, retry and restart. Test short screens and long translated captions. Confirm that the active node stays unique on hover.
5. Open every reference topic in both languages. Compare normalized text against the original per section, then visually check tables, code and diagrams. Account for every source item in the coverage record. Test panel scrolling and focus restoration on phones.
6. Run the repository's applicable checks. Give the conductor the file paths, commit, grids, coverage record and any untested environments. Follow the assigned repository workflow for the worker PR. Keep unrelated skills and shared files outside the change.
