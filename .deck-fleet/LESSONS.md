# Lessons from the deck fleet

The conductor appends here when one worker finds an error that can repeat in other skills. Re-read this file (`git -C /tmp/kit pull -q`) before you verify, and again before your final push. Apply every lesson that touches your deck.

1. **Handoff token on phones.** Keep each cargo label to one line of about 15 characters or fewer, and guard `.wire span` with `white-space: nowrap; overflow: hidden; text-overflow: ellipsis` and a responsive `max-width` (46% desktop, 56% up to 960 px, 64% up to 720 px). Check at 390 and 768 that no hop shows an ellipsis and that the token moves at least 40 px between 0.9 s and 2.0 s.
2. **Opening title on phones.** The huge `/skill-name` keeps at least 16 px of side margin at 390 and 768 (clamp the font size, or break a long name at a hyphen). It keeps its size at 1440.
3. **Phone header.** A long skill name in the header is truncated with an ellipsis so the counter and Detalle/Details keep a visible gap.
4. **Tool names in scaled previews.** Short app names (`Visor`, `Viewer`) avoid letter-by-letter wrapping in the scaled handoff previews.
5. **Production text in Detalle/Details.** Copy the production deck text as is. Change it only where it contradicts the current skill, and list each change with its reason in `feedback.md`.
6. **Cover prompts keyed by host, not by index.** The first version of the pilot cover put the `$` prompt on OpenCode instead of Codex because the prompts array was indexed. Key the explicit prompts by the host name of each logo button (Claude Code `/name`, Codex `$name`, OpenCode `/name`, Pi `/skill:name`). Check: click every logo in Explicit, then Codex → Implicit → Explicit, in ES and EN, and read the typed text each time.
