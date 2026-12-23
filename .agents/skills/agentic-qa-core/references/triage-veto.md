# Triage veto: the one list

> Single source of truth for the veto of the three triage points: Story triage (`sprint-testing/references/acceptance-test-planning.md` §0.1), bug triage (`sprint-testing/references/session-entry-points.md` Step 1.2) and shift-left selection (`shift-left-testing/references/backlog-selection.md` Step 3). Each of them points here and carries no list of its own. A change to a condition is one edit, in this file.

The veto runs before the risk score. A veto that fires ends the triage with its outcome and the score is not computed.

## 1. Order

1. **REQUIRE** conditions first. Any one fires: the outcome is Full, whatever the score and whatever SKIP conditions also match.
2. **SKIP** conditions next. Any one fires: the outcome is Code Review only.
3. Neither fires: compute the risk score at the calling point.

## 2. REQUIRE (force Full)

These conditions are also the critical-Story criteria that the PO refinement path uses in the development repository, published in the shared file `../../acli/references/critical-story-criteria.md` (byte-identical in both boilerplates, `bun run shared:check --sibling`). A change to a condition here goes into that file in the same batch.

| Condition | Examples |
|---|---|
| Money / billing | invoices, payments, pricing, fees, commissions, refunds, currency conversion |
| Data integrity on core entities | user, account, order, transaction; CRUD, import/export, data sync |
| Auth / authorization | login, session, permissions, roles, RBAC, tokens |
| External integrations | third-party APIs, webhooks, email, payment gateways |
| State machines | workflow transitions, status changes, order or subscription lifecycle, multi-step processes |
| Calculations / formulas | tax, discount, accrual, interest, any numeric result users depend on |
| Fix in a critical module | a bug fix inside any module above |
| Critical component (project-declared) | the ticket touches an entry of `qa.critical_components` in `.agents/project.yaml`, by the matching rule of `critical-components.md` §3. Fires only when the project declares the list; without it this row does not exist |

When the critical-component row fires, the triage result carries `CRITICAL: <name> (signed | unsigned)` for each touched entry (`critical-components.md` §5). The row can only raise the outcome: a ticket off the list goes through the other rows and the risk score as before.

## 3. SKIP (Code Review only)

| Condition | Note |
|---|---|
| Backend-only with no UI surface AND no API contract change | Both halves must hold. A backend change that alters a response shape is not skippable. |
| Infra / config / DevOps | config, env, pipeline, deployment, CI/CD |
| Static copy / pure text | Hardcoded in the frontend only. Text that comes from the API or DB is not pure text: retest it. |
| Pure CSS / visual | color, style, spacing, font, alignment, responsive, UI polish |
| Documentation | README, docs, comments, swagger, help text |
| Tech-debt refactor with no behavior change | refactor, cleanup, rename with no functional change |
| DB setup with no business logic | schema scaffolding with no rules attached |

## 4. Outcome at each calling point

| Calling point | SKIP outcome | REQUIRE outcome |
|---|---|---|
| Story triage | Verify the fix in code, comment on the ticket, stop: no ATP | Skip to Phase 0.3 |
| Bug triage | Skip to Step 1.4 with the veto result | Skip to Step 1.4 with the veto result |
| Shift-left selection | Drop from the refinement set, log the reason in the candidate row | Full refinement, log the reason in the candidate row, skip the risk score |
