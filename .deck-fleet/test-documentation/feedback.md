# Feedback

## LESSON
LESSON: kit tool sum.py crashes with IndexError when a review problem string has a single token (for example `hscroll`). Detect: traceback from sum.py after review.cjs finds a problem. Fix: guard the split (use `parts = s.split(' ', 1)` and default the second part).
LESSON: a long skill name (`/test-documentation`) in the cover h1 overflows at 768 and 390 because the pilot keeps `white-space: nowrap`. Detect: review.cjs reports `hscroll` or an opening clip at 390/768. Fix: under 960 px set `.opening h1 { white-space: normal; font-size: min(6.4rem, 11vw); text-wrap: balance }`; 1440 keeps its size.
LESSON: a chat scene reached from another tool must carry a real cargo (for example `Verdicts`, `DEMO-42`); using the window name `QA · Chat` as cargo makes the hop show an empty or window-name token. Detect: hop.cjs prints an empty or same-name cargo. Fix: set a short cargo of 15 characters or fewer.

## CONFLICT
CONFLICT: production slide "How the skill is invoked" (Detail topic 3, ES and EN) said OpenCode and Codex name the skill in prose. Replaced with `/test-documentation` for OpenCode and `$test-documentation` for Codex (Pi unchanged), per standard 2.1.
CONFLICT: production "How to invoke it" card (Detail topic 24, ES and EN) had the same prose note for OpenCode and Codex; corrected the same way.

## STANDARD
STANDARD: the "Sprint drafts" scene belongs to phase Analyze but its production topic (6) sits in Prepare; the scene opens the topic that matches the content, and the topic-to-phase mapping follows the production order. 
STANDARD: fictional values (DEMO-42, ROI numbers, TC titles) are labelled "Example"/"Ejemplo" in the window title bars.

## DOUBT
DOUBT: ES prose uses a decimal comma while file artifacts shown in editors use a dot; confirm whether to unify.
DOUBT: the cover pre-fills `/test-documentation DEMO-42` (an example story key); confirm it is the preferred example.

## LESSON (audit)
LESSON: the 390 header gap between counter and Detalle was 4 px with one text node; splitting `#sample` into `#sname` (ellipsis) and `#scount` (flex: none) plus `header:has(#details:not([hidden])) #sample { margin-right: .9rem }` gives 13 px. Detect: measure `details.left - scount.right` at 390 on the map slide. Fix: as above.
