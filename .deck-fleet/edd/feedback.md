LESSON: The folder tree CSS assumes the last row is a child of the previous one (`.tree div:last-child` indented 5.3rem). With five sibling rows, set it to 2.65rem and add `.tree div:nth-child(4):after` so the vertical line reaches the last row. Detect: the last row looks nested in the one above.
LESSON: In the `gh` frame the status chip wraps letter by letter at 390 ("runni ng"). Add `.app-gh .chip { white-space: nowrap; flex: none }`.
LESSON: The pilot's `gh` and `board` frames read the `automation` constant; if you replace the `const automation` block, keep `const automation = true` or the slide throws "automation is not defined" (review.cjs reports it as `go automation`).
LESSON: Spanish text quoting an English eval prompt ("Abrí el PR") reads as voseo; rewrite it ("He abierto el PR").
STANDARD: A skill with no production deck: Detalle/Details topics are written from the skill sources (18 topics, five per phase at most), long reference tables condensed.
DOUBT: The cover's verified caller is /git-flow-master only; `AGENTS.md` rule 5 also names the gate but is not a skill.
