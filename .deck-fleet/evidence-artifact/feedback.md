LESSON: The pilot cover h1 uses `min(6.4rem, 12vw)` nowrap; a long skill name (`/evidence-artifact`, 18 chars) clips at 390 and 768 (`clip opening` in review.cjs). Fix: `min(6.4rem, 10vw)` (no change at 1440).
LESSON: Wide production SVG diagrams (viewBox 1200) are unreadable in the Detalle panel at panel width. Wrap in a scroll region (`min-width: 1100px`, `tabindex=0`, `role=region`) and restyle the `dg` classes with the reader's CSS variables; the old deck's `style="fill:var(--warn)"` variables do not exist in the pilot CSS and must be remapped.
LESSON: The pilot tree CSS draws vertical connectors only for `:nth-child(2)` and `:nth-child(3)`; a folder with more than 4 children loses its lines. Use `.tree div:nth-child(n + 2):nth-last-child(n + 3):after`, and keep the last child as the nested file.
LESSON: `html.parser` lowercases `viewBox`, `markerWidth`, `refX`; restore them when converting old slides to templates.
LESSON: `caption.innerHTML` receives `words`, so a literal `<redacted>` in a caption vanishes; write `&lt;redacted&gt;` (frames in term/edit are escaped, jira frames are not).
CONFLICT: production Cierre said OpenCode and Codex "cargar la skill". Replaced with the section 2.1 forms (Claude Code and OpenCode `/evidence-artifact`, Codex `$evidence-artifact`, Pi `/skill:evidence-artifact`) plus a line that it triggers from its description.
CONFLICT: production links to sibling decks (`../sprint-testing/...`) became plain monospace names so Detalle works offline from any folder.
STANDARD: new `art` frame (Artifact page: ticket, verdict chip, one row per case) added to `screenFor`; the standard lists no frame for a hosted page.
STANDARD: added the Detalle topic "Aplazados" (PENDING, PASSED WITH DEFERRALS) because SKILL.md and pack-schema.md carry it and the old deck did not.
DOUBT: the cover explicit prompt is `/evidence-artifact PROJ-7420` (the skill has no modes or arguments beyond the ticket). Confirm that is the form you want.
