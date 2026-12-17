# Feedback: project-discovery deck

## LESSON

- LESSON: the Detalle/Details panel overflows its viewport on phones when a phase has many topics. The `<select id="topic">` takes the intrinsic width of its longest option and widens the dialog grid (409 px in a 390 px viewport, "Cerrar" cut off). Detect: open Details on a phase with 9 topics at 390 and compare `#reading.clientWidth` with the viewport (`clientWidth` > 390). Fix: `#topic { width: 1px }` (the existing `flex: 1` still fills the row). The pilots only escape it because their labels are short.
- LESSON: a long skill name in the opening title (`/project-discovery`, 18 characters) clips at 768 and 390 even with `min(6.4rem, 12vw)`. Measured width is about 8.44 em for this name; `font-size: min(6.4rem, calc((100vw - 2.4rem) / 9.4))` keeps the size at 1440 and a 16 px margin below. Scale the divisor with the name length (measure `h1.offsetWidth / fontSize`).
- LESSON: `edit` frames take `[file, 5 lines, line number]`; the highlighted line number is 1-based over the 5 lines and a blank line (`' '`) shows an empty highlight bar. Check every frame with `lines[ln-1].trim() !== ''` in the data script.
- LESSON: `words` strings are injected as HTML (`innerHTML`), so a literal `term-<slug>` in a caption swallows the tag. Write `&lt;slug&gt;` in captions and keep `<slug>` only in `frames` (those go through `escapeText`).
- LESSON: converting a production topic to the reader: a production ASCII block that is really a table (`.mk` with `|` separators) wraps into an unreadable `<pre>` in the 51 rem panel; convert it to a `<table>` with a `<thead>` so it also stacks on phones.
- LESSON: production inline SVG diagrams use classes that the reader does not style and their text shrinks below 12 px on phones. Rebuild them as `ref-wf-node` blocks with the same texts (done for "Cómo vive un mapa").

## CONFLICT

- CONFLICT: production cover note (ES and EN) ended with the old player shortcuts ("Pulsá → para avanzar, S para modo presentador, O para overview, F para pantalla completa" / "Press → to advance, S for presenter mode, O for overview, F for full screen"). The new player has none of S, O or F. Removed that sentence from the Portada / Cover topic.
- CONFLICT: production Cierre / Closing topic said "OpenCode y Codex: cargá la skill project-discovery" / "OpenCode and Codex: load the project-discovery skill". Per §2.1 OpenCode uses `/project-discovery` and Codex uses `$project-discovery`. Replaced with the two explicit forms in both languages.
- CONFLICT: every production kicker carried the old slide position ("Decidir · 2 de 15", "Phase 1 · 6 of 15"). Those counts belong to the old player and are wrong in the new deck (36 slides). Dropped the " · N de 15" suffix from the kickers; the rest of each topic is copied as is.
- CONFLICT: the production "Cómo vive un mapa" topic is an SVG diagram. Rebuilt as an ordered list of nodes (`ref-wf-node`) with the same texts (see LESSON above). The wording of three boxes was joined into one sentence each ("STOP: la skill la entrega con bun sync, nunca se crea acá").
- CONFLICT: the production example table in "El mapa de dominio" was a text block; it is now a real table with the same cells.

## STANDARD

- STANDARD: the skill has four phases of its own plus a "Phase 0" (resume check, target repo, scope) that the player's four-phase map cannot show as a fifth station without changing the CSS grid (`repeat(4, 1fr)` and the `nth-child` tile colours). Phase 0 was folded into the first station, "Constitución / Constitution", as its first three drill-downs (previous session, target repo, scope). If the standard wants a fifth station, the `.route` grid needs a parametrised column count.
- STANDARD: the standard does not say how to label a conditional step that depends on the target repo (the `/qa` page that a system may or may not publish). Used two `web` frames (page present, page absent) so both outcomes are visible.
- STANDARD: the skill has no arguments. The cover's explicit prompt carries a fictional target path (`../shop`), highlighted by the existing `bdi`, and the implicit sentence contains the same path.
- STANDARD: added one Detail topic that production did not have ("Quién espera a una persona" / "Who waits for a person", from SKILL.md "Waiting for a person") because it describes how the skill behaves under a supervised worker or a routine; the standard asks to record where the agent needs permission.

## DOUBT

- DOUBT: the Detail topic kickers kept their production wording minus the slide counter ("Decidir", "Mapa", "Handoff"...). Ely may prefer kickers that name the deck phase (for example "Fase 1") on every topic.
- DOUBT: the production "Cuándo usarla" topic lists `project-context` as a destination but the skill's "Context refresh" scenario also allows re-running Phase 1 or Phases 2-3 in UPDATE mode. Copied as is; the narrative says it in the scope slide.
