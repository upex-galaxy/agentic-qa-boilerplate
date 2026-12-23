# UI exploration (moved from the Stage 2 playbook)

> Owned by the `ui-testing` skill; `sprint-testing` and `exploratory-testing` load it for the UI leg of the Triforce. Section numbers (§1, §2, §3) are kept from `sprint-testing/references/exploration-patterns.md`, where this text lived before the capability skills were split out, so older cites still resolve. Nothing in the text below was changed in the move.

## §1. UI exploration

Deep-dive the UI on `{{WEB_URL}}` via `[AUTOMATION_TOOL]`. Goal: validate ACs, discover edge cases, capture evidence.

### 1.1 Capabilities

| Capability | Tag | Purpose |
|------------|-----|---------|
| Navigate | `[AUTOMATION_TOOL]` | Open page |
| Snapshot | `[AUTOMATION_TOOL]` | Inspect DOM / accessibility tree |
| Click / Type | `[AUTOMATION_TOOL]` | Interact |
| Screenshot | `[AUTOMATION_TOOL]` | Evidence |
| Console + Network | `[AUTOMATION_TOOL]` | Observe errors / requests |

Every capture gets an explicit destination path that resolves to the ticket's `evidence/` folder, and the shared `.playwright/cli.config.json` `outputDir` stays as it is (see `agentic-qa-core/references/evidence-conventions.md` §1 Bucket B and §5). Screenshots need the full path in `--filename` because `outputDir` does not apply to `.png`.

**Evidence pack.** When the ticket will get an evidence page, record each observed case in the evidence pack beside the screenshots as you go. Marks are placed from the element's real box (`getBoundingClientRect` through `eval`), not by eye: the `evidence-artifact` skill, `references/workflow.md` §2.

**Session and login.** Use one named in-memory session per ticket (`-s=<KEY>`). The app's login comes from the role's state file, not from a login typed inside the exploration session: `open`, then `state-load <repo>/.auth/<env>-<role>.json`, then `goto`. Two roles mean two sessions (`-s=<KEY>-admin`, `-s=<KEY>-member`). A missing file, or a login page after `goto`, means producing the file first (suite setup, or the one-off login recipe). Before the first session of the project, check `testing.browser.pair_mode` in `.agents/project.yaml` (`null` = ask once). `close` every session before reporting and prove it with `playwright-cli list`. Canon: `agentic-qa-core/references/browser-sessions.md`.

### 1.2 Scenario loop (per AC)

For each AC in the Stage-1 outlines:

1. Navigate to the starting URL.
2. Snapshot the page structure.
3. Execute happy-path actions step by step.
4. Observe: expected outcome? unexpected UI state? console red? network 4xx / 5xx?
5. Snapshot again on key state transitions.
6. Capture a screenshot as `{{PROJECT_KEY}}-{number}-ac{N}-{short-desc}.png`.
7. Update the matching Stage-1 test outline status (PASSED / FAILED) in `test-session-memory.md`.

### 1.3 Edge-case checklist

Apply per input / interaction that accepts data or state changes:

| Category | Checks |
|----------|--------|
| Boundary (BVA) | Empty, `min-1·min·min+1`, `max-1·max·max+1`, numeric 0 / -1 / MAX_INT, special chars `<script>`, `'; DROP TABLE` |
| UI/session state | Refresh mid-flow, back button, duplicate tabs, timeout / idle |
| Lifecycle / state-transition | For any entity with a status (draft, submitted, approved; cart, paid, shipped): fire each *valid* transition, then fire a transition the current state should *reject* (e.g. approve an already-closed item) — invalid transitions are where defects hide |
| Data validation | Invalid email, weak password, duplicate submission, concurrent edit |
| Visual | Responsive breakpoints, loading states, broken layouts, overlapping elements |

> Exploration here executes the risk-beyond-AC outlines Stage 1 derived by technique (`agentic-qa-core/references/test-design-doctrine.md`). When it surfaces a partition, boundary or transition the Stage-1 ATP missed, add it back to the outline set. Coverage is the ACs as the floor plus this risk layer, and exploration supplements planning.

### 1.4 DevTools observation rules

- Console: log red entries; yellow warnings are acceptable.
- Network: note red rows (4xx / 5xx) even when the UI looks fine, since the UI can mask an API failure.
- Performance: flag any page load over 5s as a Performance finding.
- Disable cache while testing to avoid stale assets.

### 1.5 When to escalate to §2 / §3

- UI renders but data looks wrong: go to §3 DB to confirm what persisted.
- A button fires a request that returns non-2xx: go to §2 API to replay it.
- RLS / authorization suspicion (a user sees unexpected rows): go to §2 API and §3 DB both.
