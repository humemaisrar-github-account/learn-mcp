# Architecture: Stockroom's MCP server

This file records the boundaries that keep the server safe when coding agents
write most of the code. A boundary is a rule about which module may do what.
`scripts/check-architecture.sh` enforces the rules a text search can check, and
CI runs that script on every push.

The rules below describe the code as it is today. They are meant to be stable:
change a rule only when you have decided the old rule was wrong.

## The path of a request

1. `src/index.ts` receives the request at `/mcp`, checks the OAuth token against
   Better Auth, and resolves the company, user, role and tier from the token.
2. It builds a `TenantContext` and passes it to a tool module.
3. The tool validates its input with Zod, then calls `forTenant()` in
   `src/tenant.ts` when it needs business data.
4. `forTenant()` gets a connection through `src/postgres.ts`, opens a
   transaction, sets `app.tenant_id` for that transaction, and runs the work.
   Row-level security policies in Neon check the setting on every row.
5. Queue consumers, Workflow steps and Durable Objects receive a tenant
   envelope (`orgId`, `userId`, `requestId`), re-check the user's current
   membership and role in the database before a consequential action, and only
   then read or write.
6. The Stripe webhook is the one request with no token, so it has no tenant.
   It resolves the company only from a `sales.checkout_sessions` row it wrote
   earlier (never from event metadata) and uses `forGlobalLookup()`, whose only
   visible rows come from `SECURITY DEFINER` functions that take an exact key.
   Everything it writes afterwards runs through `forTenant()`.

The company never comes from tool input. There is no tool that switches
company, and no tool schema contains an `orgId` or `userId` field.

## Modules and what they own

| Module | Owns | Must not |
| --- | --- | --- |
| `src/index.ts` | Worker entry, OAuth wiring, request context, environment bindings | Contain business SQL |
| `src/tenant.ts` | The tenant context, `forTenant()`, `forGlobalLookup()`, setting `app.tenant_id`, tenant helpers for KV keys and Durable Object names | Import tool modules |
| `src/postgres.ts` | The `pg` driver and the connection helper that goes through Hyperdrive | Know about companies or tenants |
| `src/tenant-router.ts` | Choosing the shared or enterprise connection for a company | Open transactions itself |
| `src/auth.ts`, `src/oauth-company.ts`, `src/company.ts` | Sign-in, token verification, membership and role checks | Read sales tables |
| Tool modules (`sales.ts`, `orders.ts`, `draft-orders.ts`, `imports.ts`, `reports.ts`, `report-tasks.ts`, `events.ts`, `retrieval*.ts`, `company-*.ts`, `skills.ts`) | Their own Zod schemas, tool descriptions and SQL for their feature | Import the `pg` driver, set the tenant, read `process.env`, name a Durable Object themselves |
| `src/security.ts` | Scopes, sealed confirmations, structured tool-call logs, the audit table | Decide business rules |
| `src/write-limit.ts` | Per-user write limits in a Durable Object | Own business data |
| `src/billing-plans.ts`, `src/billing-state.ts`, `src/billing-db.ts`, `src/billing-stripe.ts`, `src/billing.ts` | Plans, monthly usage per company, Stripe Checkout and the signature-checking webhook | Count a call twice, trust Stripe metadata for the company, or bypass `forTenant()` for business writes |
| `src/observability.ts` | Span helpers used by tools, queues and workflows | Contain business logic |
| `src/widgets.ts`, `src/widget-uris.ts`, `src/widget-html.generated.ts` | Widget registration and bundled HTML | Touch the database |
| Queue, Workflow and Durable Object modules | Background work and per-user state | Trust the role captured when the work was queued |

## Rules the check enforces

| Rule | Statement | Why |
| --- | --- | --- |
| R1 | Only `src/postgres.ts` and `src/tenant.ts` import the `pg` driver. | Every query must go through `forTenant()`, so the tenant is always set and RLS always applies. A tool that imports `pg` can bypass tenancy. |
| R2 | Only `src/tenant.ts` mentions `app.tenant_id`. | Setting the tenant anywhere else would allow a second, weaker path around RLS. |
| R3 | Only `src/tenant.ts` imports `./postgres`. | The same reason as R1: the connection helper is reachable only through the tenant module. |
| R4 | Only `src/index.ts` and `src/embeddings.ts` read `process.env`. | Secrets and connection strings are read once at the edge, not scattered through tools. |
| R5 | Every `.getByName(` call names the object with `tenantObjectName()`, `companyEventObject()` or `companyBillingObject()`. | Durable Object names start with a verified company ID, never with model-supplied text. The billing object is `org:<orgId>:billing`, built by `companyBillingObject()` in `src/tenant.ts`. |

Run it locally from this folder:

```bash
bash scripts/check-architecture.sh
```

It prints either `architecture check passed: 5 rules, NN source files.` or a
line per violation with the rule, file and line, and exits non-zero. It also
fails when `src/` is missing or a search errors, so a broken search cannot look
like a pass.

## Rules the check cannot enforce

These need tests, review, or both:

- Whether a tool schema has a field that effectively lets the caller choose a
  company or user (the check only reads names it is told to look for).
- Whether SQL stays inside the tenant transaction and uses the transaction's
  client.
- Whether a new business table has `ENABLE ROW LEVEL SECURITY` and
  `FORCE ROW LEVEL SECURITY`, a policy on `app.tenant_id`, and an `org_id`
  column.
- Whether a queue, Workflow, task or event handler re-checks membership and
  role before its consequential action.
- Whether the Stripe webhook verifies a signature before parsing, and whether
  it trusts only its own recorded checkout session rather than event metadata.
- Whether generated widget HTML is up to date (`npm run build:widgets`).
- Anything about runtime behaviour, performance, or the wording of tool
  descriptions.

The cross-tenant test suites (`test/*isolation*.integration.ts`,
`test:rls`, `test:security-audit`) cover most of the list above.

## Changing a rule

1. Write down the rule you want to change and why, in an issue or in
   `NOTES.md`.
2. Decide whether the rule or the code is wrong. If the code is wrong, fix
   the code; do not weaken the rule.
3. Never change a rule and the code it governs in the same commit. Change the
   rule first (and its check), then the code.
4. Rerun the check, the unit tests and the isolation suites. A cross-tenant
   leak fails the step regardless of the rest.
5. Update this file, `scripts/check-architecture.sh` (its header lists what it
   enforces and what it cannot catch), and any test that proves the new rule.

Agents may propose a rule change, but the learner decides it.
