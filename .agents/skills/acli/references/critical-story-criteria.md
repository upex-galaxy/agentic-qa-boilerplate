# Critical-Story criteria

> Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate, registered in `scripts/shared-files.json`. A change to a condition lands in both repositories in the same batch.

A Story is critical when any one row holds.

| Condition | Examples |
|---|---|
| Money / billing | invoices, payments, pricing, fees, commissions, refunds, currency conversion |
| Data integrity on core entities | user, account, order, transaction; CRUD, import/export, data sync |
| Auth / authorization | login, session, permissions, roles, RBAC, tokens |
| External integrations | third-party APIs, webhooks, email, payment gateways |
| State machines | workflow transitions, status changes, order or subscription lifecycle, multi-step processes |
| Calculations / formulas | tax, discount, accrual, interest, any numeric result users depend on |
| Fix in a critical module | a bug fix inside any module above |
| Declared critical component | the Story touches an entry of the project's declared critical components list. Applies only if the project declares that list; without one this row does not exist |
