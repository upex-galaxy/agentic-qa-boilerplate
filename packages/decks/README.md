# packages/decks — canonical source of the published deck site

Every HTML deck served at `https://upex-galaxy.github.io/agentic-qa-boilerplate/decks/<folder>/`
lives here, grouped by the skill (or family of skills) it teaches. `.github/workflows/pages.yml` copies
this directory verbatim into the site's `/decks/` path on every deploy.

## Why here and not in `.agents/skills/`?

`packages/` is boilerplate-only: the `create-agentic-qa` scaffolder prunes it
(`TEMPLATE_EXCLUDES`) and `bun sync` never syncs it. Keeping the decks here
means consumer projects scaffolded from this template do NOT carry the
academic HTML — they browse the published site instead (the `agentic-qa-onboard`
skill links to it).

## Single home

This directory is the ONLY home of the decks. The skill-side copies
(`.agents/skills/<skill>/*.html`) were removed; do not reintroduce
them. Edit decks here only; the published site is regenerated on push.

## Layout: one directory per skill, plus category folders

`ls packages/decks/` is the index. The published catalog, with a card per deck, is `packages/pages-home/index.html`. Three kinds of folder live here:

| Folder | Holds | Example |
| --- | --- | --- |
| `<skill>/` (the skill's exact slug) | that skill's `how-it-works.es.html`, plus any craft or curriculum deck that teaches the discipline behind it | `sprint-testing/` |
| `<category>/` (a name that is not a skill slug) | one deck that explains a family of skills together, when a deck per skill would repeat itself | `context-skills/` (the `*-context` skills and their maps), `tooling/` (`/acli`, `/xray-cli`, `/playwright-cli`, tool resolution) |
| `agentic-qa-core/` | cross-cutting reference decks the foundation skill hosts (naming, skills inputs and outputs, output style) | `agentic-qa-core/naming-conventions.es.html` |

`user-level-skills/` is a portal, not a deck per skill: each user-level skill ships its own `how-it-works.{es,en}.html` inside its folder in `upex-galaxy/agentic-user-skills`, and `.github/workflows/pages.yml` clones that repo on every deploy and copies those decks to `/decks/user-level-skills/<name>/`, where the portal's cards link. Edit a per-skill deck in that repo, never here.

A skill covered by a category deck gets no folder of its own: its human explanation is the category deck. When a deck is retired, delete its folder and repoint every link to the deck that replaced it.

## Per-skill decks follow the presentation standard

Every per-skill `how-it-works.{es,en}.html` is built on
`packages/decks/presentation-standard.md` (it arrives with the kit branch `skill-presentation-lead`) and on the
approved pilots, `sprint-testing/how-it-works.{es,en}.html` and
`test-automation/how-it-works.{es,en}.html`. Read both before building or
editing one; the player, styles, icons and tool frames come from the pilots.

The shape of a deck, in order:

- **Cover**: the huge `/skill-name`, the purpose, a typed example prompt with an Explicit / Implicit toggle and one logo per supported harness.
- **Origin**: where the task comes from, direct request first, then the verified callers.
- **Folder tree**: the skill's real files, revealed one node per step.
- **Phase map**: every phase as a connected node, focused one at a time.
- **Tool walkthroughs**: each phase opens into the application window the agent works in, with a visible handoff of the carried object between tools.
- **Checkpoints**: several questions per phase, one at a time, with explained answers and a retry.
- **Detail panel** (optional): the reference topics of the skill, opened from the header.
- **Twins**: the ES and EN files stay identical in structure, and both are verified at 1440, 768 and 390 px wide, in light and dark.

The scale-to-fit 1440x900 canvas of older decks is not the contract any more; the standard defines the responsive behavior.

## Adding a new deck

1. Create `packages/decks/<folder>/<slug>.<lang>.html` (self-contained: CSS + JS
   inlined; technical terms stay in English; each deck ships as an ES and EN
   twin, `.es.html` and `.en.html`, with the same slides, phase IDs, reveal
   counts and correct answers). A per-skill deck is `how-it-works.{es,en}.html`
   and follows the presentation standard (see the next section), copying the
   player from the approved pilots instead of reinventing it.
2. Register a card in `packages/pages-home/index.html` (the homepage catalog is
   hardcoded HTML).
3. If the deck has an English twin, add an `English version` link under its
   card (`.deck-wrap` + `.deck-en`) in the same file.
4. If the AI should proactively offer it, register it in
   `.agents/skills/agentic-qa-onboard/SKILL.md` (deck tables) and, for
   `agentic-qa-core` decks, in `.agents/skills/agentic-qa-core/SKILL.md`.
5. Nothing else: `pages.yml` copies this whole directory verbatim, so the new
   file publishes automatically at
   `https://upex-galaxy.github.io/agentic-qa-boilerplate/decks/<folder>/<file>`.
