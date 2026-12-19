# Critical components: the list that forces Full testing

> Single source for `qa.critical_components` in `.agents/project.yaml`: what an entry is, when a ticket touches one, who proposes the list, how it is applied and signed, and how reports flag it. The veto row that reads it is in `triage-veto.md` §2. The proposers are `project-context` mode `test-plan` (every time the Master Test Plan is generated or regenerated) and `project-discovery` (the first version, at onboarding).

The triage risk score measures novelty, size and visibility, not how bad a failure is. A small ticket on the part of the product that hurts most when it fails can score LOW and end in code review only. The critical-components list closes that gap without a new scoring model: a ticket that touches a listed component is always tested in full.

## 1. Rules

1. **No key, no change.** When `qa.critical_components` is absent, `null` or empty, every triage behaves exactly as it does without this file. Nothing asks the person to create the list.
2. **It only raises testing.** A listed component forces Full; being off the list never lowers anything. The other REQUIRE rows, the SKIP rows and the risk score work as before for everything the list does not cover.
3. **Proposed by the agent, applied at once.** A proposal is written into `.agents/project.yaml` when it is made, without waiting for a person (§4). A person signing it later changes how it is reported, not whether it applies.
4. **Unsigned is flagged, never hidden.** Every report that names a listed component says whether its entry is signed (§5).
5. **Only a person shrinks it.** The agent adds entries and refreshes their `match` and `reason`; it never removes an entry or drops a `match` term, because that lowers testing. A removal the agent thinks is right goes into its report as a proposal for a person.

## 2. Entry shape

```yaml
qa:
  critical_components:
    - name: Payments                        # the name the team uses for it
      match: [Billing, Checkout, src/payments/**]   # what "touches this component" means, see §3
      reason: Charges the card; a failure bills twice or not at all   # one line: what breaks, for whom
      proposed_by: project-context test-plan   # or project-discovery, or the person who added it
      proposed_on: YYYY-MM-DD
      signed_by: null                       # a person's name once they sign; null = unsigned
      signed_on: null
```

`name`, `match` and `reason` are required. An entry a person adds by hand may leave `proposed_by` as their own name and sign it in the same edit.

## 3. When a ticket touches a component

A ticket touches an entry when any one of these holds:

- one of the ticket's tracker components equals `name` or a `match` term (case-insensitive);
- the ticket's Epic (its module) has a name that equals `name` or a `match` term;
- a file the change touches matches a `match` term written as a path glob (read the linked PR or the code, never guess the paths);
- the summary, the ACs or the business rules describe a change to that component in plain words.

When the evidence is ambiguous, treat it as touching: the list fails upward. A ticket that touches several entries names all of them.

## 4. Proposing and applying the list

Both proposers run the same steps.

1. Read the current list (it may be absent).
2. Pick the components whose failure hurts most: the CRITICAL flows and silent killers of the Master Test Plan (`project-context` mode `test-plan`), or the HIGH risks and the core entities found at onboarding (`project-discovery`). Name each one the way the team and the tracker name it, and fill `match` with the tracker component names, the Epic names and the code path globs that identify it.
3. Merge into the current list: add the new entries; on an existing entry, add `match` terms and refresh `reason`. Never remove an entry or a term (§1.5). An edited entry that was signed keeps its signature only when the change was adding `match` terms; a changed `reason` resets `signed_by` and `signed_on` to `null`, because the person signed the old reason.
4. Write the merged list into `qa.critical_components` of `.agents/project.yaml` right away, preserving the rest of the file, with `proposed_by` naming the mode and `proposed_on` the date of the run on each new or edited entry. Read the file back and confirm the list parses (Critical Rule #16).
5. Report it with the run (§5).

The write is a change to a committed file: it lands through the project's normal git flow (`/git-flow-master`), like any other edit to `.agents/project.yaml`.

## 5. How reports flag it

- **Triage result** (Story triage, bug triage, shift-left candidate row): when the critical-components row of `triage-veto.md` fires, the result carries `CRITICAL: <name> (signed | unsigned)` for each touched entry, next to the veto outcome.
- **Master Test Plan run and discovery handoff**: list the entries added or edited this run, and every entry still unsigned, one line each (`<name>: <reason> (unsigned since <proposed_on>)`), with how to sign (§6). Removals the agent thinks are right are listed as proposals.

## 6. Signing

A person signs an entry by setting `signed_by` to their name and `signed_on` to the date. They can edit the file themselves or tell the agent "sign <name>" in a session, which the agent then writes for them. The agent never signs on its own and never treats silence or a merged PR as a signature.
