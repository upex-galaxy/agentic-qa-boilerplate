# Test accounts: disposable role accounts on an inbound domain

> Canon for minting and managing the accounts of the system under test. Opt-in: it applies only when `testing.test_accounts.inbox_domain` in `.agents/project.yaml` is set. With it `null`, every role keeps the human-provisioned `<ENV>_<ROLE>_EMAIL` / `<ENV>_<ROLE>_PASSWORD` pairs (`browser-sessions.md` §4) and nothing here fires.

An inbound address can receive but not send, which is all a test account needs. Any local part at the inbox domain lands in the owner's Resend inbox, so the agent mints as many accounts as a suite needs without a personal mailbox and reads the confirmation mail itself.

## 1. Config

Read `testing.test_accounts` directly from `.agents/project.yaml`; no variable token reads it:

| Key | Meaning |
|---|---|
| `inbox_domain` | Inbound domain, for example `<inbox>.resend.app`. `null` = feature off. |
| `address_pattern` | Address shape, `<tag>@<inbox_domain>`. |
| `inbox_cli` | CLI that reads the inbox. Shipped `resend`; load `/resend-cli`. |
| `naming` | Tag shape, `<project>-auto-<role>-<6hex>`: project key, the fixed `auto` marker, the role, six random hex characters. |

The `auto` marker is how a later sweep tells agent-made accounts from human ones.

## 2. Receive probe (once per project)

Done when a self-addressed mail comes back through `inbox_cli`.

1. Send to `probe-<6hex>@<inbox_domain>` from the app under test or from `resend`.
2. List received mail (`resend emails receiving list`) until the probe shows, up to 60 s.
3. Probe seen: the inbox works. Not seen: the domain is not receiving; hand the human the Resend inbound setup and stop.

## 3. Lifecycle: persistent by default

| Mode | When | Credentials |
|---|---|---|
| **Persistent per role** (default) | The role is needed across runs. | One account per role and environment, stored as `<ENV>_<ROLE>_EMAIL` / `<ENV>_<ROLE>_PASSWORD`. |
| Per suite or per test | The test mutates the account itself (profile, deletion, first-login flows). | Minted by the test, dropped in teardown. |

Persistent wins by default: signup confirmation mails hit the auth provider's email rate limits (Supabase defaults are low), so one account per run is flaky. Sign-in limits apply per account too (measured on one staging: about 10 sign-ins per 15 minutes per account), so reuse sessions (`browser-sessions.md` §4) and budget a cooldown in verifiers and evidence runs.

## 4. Mint one account

Done when a password login with the new pair returns success.

1. Build the address from `naming` and `address_pattern`; the 6 hex characters come from the shell (`openssl rand -hex 3`).
2. Generate the password into `.env` in one shell step, never printed (§6), under `<ENV>_<ROLE>_EMAIL` / `<ENV>_<ROLE>_PASSWORD`.
3. Sign up through the app's own signup, UI or API. Never an admin or service-role key (`browser-sessions.md` §4).
4. Read the confirmation code or link from the inbox (`resend emails receiving list`, then `get <id>`), and confirm through the app.
5. Log in with the pair by name.

## 5. Give an account a role

An account has no workspace of its own unless the test needs one. The test's Owner creates a sandbox workspace and invites the account over the API with the role the test needs; the invite response carries the token, so no email is needed. The account accepts with its own session. Fall back to the invite email only when the API returns no token.

## 6. Password rule

The agent may generate the password of an account it creates straight into `.env` (generated and appended in one shell step, never printed, read or committed) and use it by variable name afterwards. Every other secret stays the human's to type (Critical Rule #1, `secret-hygiene.md`).

When the harness refuses the `.env` write (its deny rules cover `.env`), stop and hand the human the two variable names to fill; the account is then minted with the password the human chose.

## 7. Teardown

Done when nothing the test created outlives it.

1. Revoke the account's personal access tokens.
2. Delete the sandbox workspace and any data the test seeded.
3. Delete the account itself only for per-suite or per-test accounts. A persistent account stays.

## With nobody at the keyboard

A missing `inbox_domain` means the feature is off: use the existing `<ENV>_<ROLE>_*` pairs. A failed receive probe or a refused `.env` write stops the account step: record it in the run's notes, mark the role-based test BLOCKED in the report and continue with the roles that already have credentials.
