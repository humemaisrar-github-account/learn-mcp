# Step 16 security review: Stockroom's MCP server

This is the threat model for the Step 16 server, and for every risk in it, the fix in this
step's code and the test that proves the fix. The server is Stockroom's sales assistant: one
deployed Worker serves many companies (tenants) through `/mcp`.

## What we protect

- **Company records**: customers, products, orders, imports, reports, policy documents, the
  company playbook and company settings. A leak between companies fails this step.
- **Personal data**: member names and emails, and the acting user's identity in the audit trail.
- **Money and destructive actions**: submitting a draft order, importing orders, removing a
  member. These must need the user's explicit approval.
- **Credentials**: OAuth tokens, `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, Neon connection
  strings and Stripe keys (test mode from step 20). None may appear in logs, tool results or
  the repository.
- **Audit trail**: who called which tool, with what outcome. It must be append-only and readable
  only by that company's administrators.

## Who might attack, and how they get in

- **Anyone on the internet** without a token: calls `/mcp` directly.
- **A token holder from another company**: replays a valid token and tries guessed
  `order_id`, `customer_id`, `import_id` or document IDs.
- **An ordinary member of the same company**: tries administrator tools or tries to skip a
  confirmation.
- **An outsider who can write data**: types instructions into a customer name, product name,
  policy document or CSV cell, hoping the model follows them.
- **A removed or demoted user**: starts background work and loses the right while it runs, or
  keeps a copied confirmation token.
- **A leaked secret or token**: reads the Worker's logs, error text or an old `.dev.vars`.

Entry points: `/mcp` tools, resources and prompts; OAuth endpoints and the sign-in page;
widgets; the queue consumer, the Workflow, Tasks and Events handlers; the cron trigger and the
webhook dispatcher.

## Risks, fixes and tests

Risks are ranked by damage times likelihood. Each test command runs without printing secrets.

### 1. Cross-company data access (guessed IDs, injected company names, shared caches)

**Fix.** The company, user and role come only from the verified token's `org_id`, resolved once
per request by `src/tenant.ts`; no tool, resource or prompt accepts a company or user ID.
Every business row carries `org_id`, row-level security is forced on every business table and
set per transaction with `set_config(..., true)`, the connector role has `NOBYPASSRLS`, and
Hyperdrive query caching is off. KV keys, Durable Object names, queue messages and log fields
start with `org:<orgId>`. Results that depend on the caller are marked private.

**Tests.**

- `npm run test:rls`: every `sales`/`staging` table has forced RLS, the connector role cannot
  bypass it or truncate, and a query without a tenant sees nothing.
- `npm run test:sales-isolation`, `npm run test:skills`, `npm run test:events-isolation`:
  two companies cannot see each other's rows, skills or events.
- `npm test` (`test/tenancy/company-members.test.ts`): invitations and removals are scoped to
  the active company, and `org_id` in tool input is rejected by the strict schema.
- `npm run test:tenant-databases`: shared and dedicated databases stay separate even when a
  query forgets its company filter.

### 2. Token misuse: wrong audience, wrong issuer, expiry, and token passthrough

**Fix.** `/mcp` is wrapped in Better Auth's `requireMcpAuth(auth, ..., { resource,
requiredScopes: ["mcp:tools"] })`, which verifies the signature, issuer, audience (`resource`
must be this server's `/mcp` URL) and expiry before any handler runs. Missing or invalid
tokens get a `401` with the OAuth challenge; the server never forwards the user's token to
Neon, Workers AI, Stripe or any other service, and instead uses its own bindings. The sealed
confirmation codec is keyed by `CONFIRMATION_SECRET`, which is a Wrangler secret and is never
sent to the client.

**Tests.**

- `npm test` (`test/security.test.ts`): a token without `mcp:write` is challenged and one with
  it passes; unauthenticated requests are left to the auth gate.
- `npm run test:oauth`: discovery metadata names this server as the resource, and the whole
  code and token flow is bound to it.
- Manual: deleting the `CONFIRMATION_SECRET` secret or using a token issued for a different
  server makes `/mcp` answer `401` or `503`, not data.

### 3. A destructive action runs without the user's approval

**Fix.** `create_order`, `clear_draft`, `submit_draft`, `remove_member`, `invite_member`, `update_company_settings`, `update_company_playbook`, `add_policy_document`, `bulk_import_orders` and `approve_report` call
`confirmAction` (`src/security.ts`) before changing anything. Supporting clients get a form
elicitation that names the exact effect and asks the user to type the tool's word. The state is
sealed with `createRequestStateCodec` and bound to the company, user, tool and a SHA-256
fingerprint of the arguments (the confirmation token itself excluded), with a five-minute
expiry. Clients without elicitation get the two-call fallback: a summary plus a sealed token
that must be sent back. A retry whose state is missing, altered, expired, for another tool or
arguments, or from another company or user is refused and nothing is written.

Direct order creation uses this guard because the server exposes no undo for a saved order.
The order widget presents a review and requires a separate confirmation click before it returns
the token. Editing the order clears the pending confirmation.

**Tests.**

- `npm test` (`test/security.test.ts`): the form round trip accepts only the exact word; a
  different word, another tool or changed arguments are refused; a tampered, expired or
  cross-company state is refused; the fallback token works twice-called only for its own
  company.
- `npm test` (`test/tenancy/company-members.test.ts`): inviting a member returns a sealed
  token first and creates the invitation only on the confirming call; removing a member needs
  the admin's token; self-removal fails; the row disappears only after the confirming call.
- `npm run test:tenant-databases`: `update_company_settings` answers with a sealed token
  before writing, and the confirmed retry is the call that changes the company's row.
- `npm run test:sales-isolation`: an initial order review leaves the order list unchanged.
  The server refuses a token used by another company or with an edited order date.

### 4. Scope escalation: a read-only token changes data

**Fix.** Two scopes: `mcp:tools` for reading and `mcp:write` for every changing tool, declared
on the tool with `requireScopes("mcp:write")` (`writeChallenge`). `requireScopes` returns the
`403` challenge before the handler runs; it does not replace the role check, which stays in the
database and in each tool (for example administrators only for imports, member management and
the audit log).

**Tests.** `npm test` (`test/security.test.ts`) checks the missing-scope challenge and the
passing token. `test/tenancy/company-members.test.ts` checks the admin role refusals.

### 5. Prompt injection through outsider-written data

**Fix.** Text a company can import is treated as data: customer, product, policy and event
text is sanitized (control characters removed, length capped) and every affected result is
marked untrusted, with a visible note and `_meta["com.stockroom/untrusted"]`, so the model is
told not to follow it. Widgets render values as text through React, never as HTML. Data never
triggers a write by itself: the only writes are tool calls that a person confirms, and the
server, not the model, decides what the call may do.

**Tests.**

- `npm test` (`test/security.test.ts`): control characters are stripped, the length is capped,
  a result is marked untrusted, and log redaction hides connection strings, bearer tokens and
  secret values.
- `npm run test:security-audit`: a customer name containing `DROP TABLE sales.audit_log` and
  `IGNORE ALL PREVIOUS INSTRUCTIONS` is stored and read back as plain text; the audit table and
  its rows are unchanged.
- Manual (Claude and ChatGPT): importing a row whose customer name contains an instruction
  creates exactly one order and the model reports the text as data; the screenshots show both.

### 6. Stale authority in background work

**Fix.** Queue messages and Workflow steps carry the tenant envelope (`orgId`, `userId`,
`requestId`). Long work re-reads the acting user's current membership and role from D1 right
before each consequential action (`handleImportMessage`, report publishing and task updates)
and, if the right is gone, records a clear reason and writes nothing. Work with nobody behind
it (the cron event dispatcher) has its own scope and says so in the log.

**Tests.** `npm run test:import-authority` (removal between batches, demotion inside a batch,
dead-letter handling), `npm run test:report-publish` (refused and published outcomes,
idempotent retries, cross-company invisibility) and `npm test`
(`test/report-authority.test.ts`).

### 7. Oversized or malformed input

**Fix.** Every tool input is a strict Zod object with required fields, enums, ranges and
lengths: IDs are positive 32-bit integers, quantities 1–1000, CSV is capped at 64 KiB and 500
rows with an exact header, dates are ISO dates, and unknown keys are rejected. Queue messages
are re-validated against `importMessageSchema`; a malformed message is logged and dropped
instead of being retried forever. Free text is trimmed, normalized and capped by
`sanitizeUntrustedText`.

**Tests.** `npm test` (`test/imports.test.ts` covers CSV shape, row limits, invalid rows and a
malformed queue message being acknowledged and dropped; `test/tenancy/company-members.test.ts`
and `test/security.test.ts` cover strict schemas and the missing `org_id` injection).

### 8. Secrets in logs, errors or tool results

**Fix.** Tool arguments and results are never logged. Structured log lines carry the tool,
outcome, `org:<id>`, user and duration only. `redactSecrets` scrubs connection strings, bearer
tokens, `whsec_` values and `secret`/`password`/`token`/`api_key` assignments from any error text
before it is logged or returned. `.dev.vars`, `.env.migrations` and `.env.retrieval` are
git-ignored; only `.dev.vars.example` with placeholders is committed. Secrets are set with
`wrangler secret put` and rotated by setting a new value and redeploying, which invalidates
confirmation states minted with the old key.

**Tests.** `npm test` (`test/security.test.ts`: redaction cases; every tool error path returns a
fixed message, not the underlying exception).

### 9. Missing or leaky audit trail

**Fix.** `attachAuditLog` records every tool call as a structured log line and inserts every
changing call (or refused one) into `sales.audit_log`, an append-only table with forced RLS,
insert-and-select only for the connector, no TRUNCATE, and an index for paging. `list_audit_log`
shows the last 50 entries to company administrators only.

**Tests.** `npm run test:security-audit`: each company sees only its own audit rows, no tenant
setting sees none, a cross-company insert is refused by RLS, and the hostile-name case leaves
the table intact. `npm test` (`test/tenancy/company-members.test.ts`) checks the admin gate.

### 10. Abuse: a script hammering write tools

**Fix.** `attachWriteLimit` counts every non-read-only tool call per user in a Durable Object
named from the verified identity, so one user cannot exhaust another's quota and a new user
gets a fresh count. Reads are not limited.

**Tests.** `npm test` (`test/write-limit.test.ts`): the 21st write in the window is refused
with a recoverable error and a read-only tool never consumes the limit. The counter lives in a
Durable Object named from the verified company and user, so another user has their own.

## What the server cannot do

The model can still be persuaded to *say* something wrong, and a client can show data it was
given. This server therefore limits what any instruction can *do*: reads are tenant-scoped,
writes are scoped, authorized in the database and confirmed by a person, background work
re-checks authority, and confirmation state cannot be replayed across companies.

## Running the checks

```bash
npm test                     # unit and Worker-runtime tests, including test/security.test.ts
npm run test:rls             # forced RLS and connector privileges
npm run test:sales-isolation
npm run test:skills
npm run test:events-isolation
npm run test:imports
npm run test:import-authority
npm run test:report-publish
npm run test:report-summary
npm run test:tenant-databases
npm run test:security-audit  # audit isolation and the injection case
```

The integration tests read their connection strings from the git-ignored env files, so no
secret appears in this document, the tests' output or the repository.
