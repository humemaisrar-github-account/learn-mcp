# Architecture: Stockroom Inventory

This file records the boundaries that keep the server safe when coding agents
write most of the code. A boundary is a rule about which module may do what.
`scripts/check-architecture.sh` enforces the rules a text search can check, and
CI runs that script on every push.

The rules below describe the code as it is today. They are meant to be stable:
change a rule only when you have decided the old rule was wrong.

## The path of a request

1. `src/index.ts` receives the request at `/mcp`, verifies the Bearer token
   with Better Auth's `requireMcpAuth` (signature, issuer, audience and expiry),
   and resolves nothing itself.
2. `resolveTenantContext` in `src/tenant.ts` reads the token's user, then
   re-reads that user's company membership and role from D1 on every request.
   The company comes only from the verified token, never from tool input.
3. The tool validates its input with a strict Zod object, checks the role the
   database just reported, then calls `forTenant()` in `src/tenant.ts`.
4. `forTenant()` gets a connection through `src/postgres.ts`, opens a
   transaction, sets `app.tenant_id` for that transaction, and runs the work.
   Row-level security policies in Neon check the setting on every row.
5. `InventoryState`, the only Durable Object, keeps one user's purchase-order
   draft and write counter. It is named with `tenantObjectName(identity)`
   (`org:<orgId>:user:<userId>`) and is reached only after the request has a
   verified tenant.
6. Skills are built for the authenticated company: the shared
   `weekly-reorder-review` procedure plus the company's `company-playbook`,
   loaded from the company's own row and returned with
   `cacheScope: "private"`.

The company never comes from tool input. There is no tool that switches
company, and no tool schema contains an `orgId` or `userId` field.

## Modules and what they own

| Module | Owns | Must not |
| --- | --- | --- |
| `src/index.ts` | Worker entry, OAuth wiring, request context, environment bindings | Contain business SQL |
| `src/tenant.ts` | The tenant context, `forTenant()`, setting `app.tenant_id`, `tenantObjectName()` | Import tool modules |
| `src/postgres.ts` | The `pg` driver and the connection helper that goes through Hyperdrive | Know about companies or tenants |
| `src/auth.ts`, `auth.config.ts`, `src/oauth-company.ts`, `src/company.ts`, `src/connect.ts`, `src/client-metadata.ts` | Sign-in, token verification, company selection, membership and role checks | Read inventory tables |
| `src/catalog.ts` | Product search, stock levels and supplier list tools | Import the `pg` driver, set the tenant, read `process.env` |
| `src/purchase-orders.ts` | Creating, approving, receiving and reading purchase orders, with sealed confirmation on approval | Name a Durable Object itself |
| `src/drafts.ts` | The draft tools that call the per-user Durable Object | Write business rows without `forTenant()` |
| `src/kpis.ts`, `src/playbook.ts` | The KPI dashboard and the company playbook (manager-only write) | Accept a company or user id |
| `src/skills.ts` | The shared skill and the per-company playbook skill | Serve one company's skill to another |
| `src/company-members.ts` | Invite and remove tools, manager-only, with sealed confirmations | Touch business tables |
| `src/security.ts` | Scopes, sealed confirmations, tool-call logs, the append-only audit log | Decide business rules |
| `src/write-limit.ts` | Per-user write limits in the Durable Object | Own business data |
| `src/inventory-state.ts` | The draft and the write counter inside one user's object | Trust tool input for its name |
| `src/observability.ts` | Span and trace-id helpers used by every tool call | Contain business logic |
| `src/widgets.ts`, `src/widget-uris.ts`, `src/widget-html.generated.ts` | Widget registration and bundled HTML | Touch the database |

## Rules the check enforces

| Rule | Statement | Why |
| --- | --- | --- |
| R1 | Only `src/postgres.ts` and `src/tenant.ts` import the `pg` driver. | Every query must go through `forTenant()`, so the tenant is always set and RLS always applies. A tool that imports `pg` can bypass tenancy. |
| R2 | Only `src/tenant.ts` mentions `app.tenant_id`. | Setting the tenant anywhere else would allow a second, weaker path around RLS. |
| R3 | Only `src/tenant.ts` imports `./postgres`. | The same reason as R1: the connection helper is reachable only through the tenant module. |
| R4 | Only `src/index.ts` reads `process.env`. | Secrets and connection strings are read once at the edge, not scattered through tools. |
| R5 | Every `.getByName(` call names the object with `tenantObjectName()`. | Durable Object names start with a verified company and user ID, never with model-supplied text. |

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
- Whether the Durable Object name was built from the verified identity rather
  than from tool input.
- Whether the role check happens after the membership re-read, so a demoted
  user loses the right on the next call.
- Whether skills are returned private, and whether generated widget HTML is up
  to date (`npm run build:widgets`).
- Anything about runtime behaviour, performance, or the wording of tool
  descriptions.

The cross-tenant suite (`test/isolation.integration.ts`), the unit tests
(`npm test`) and `scripts/check-architecture.sh` cover most of the list above.

## Changing a rule

1. Write down the rule you want to change and why, in an issue or in
   `NOTES.md`.
2. Decide whether the rule or the code is wrong. If the code is wrong, fix
   the code; do not weaken the rule.
3. Never change a rule and the code it governs in the same commit. Change the
   rule first (and its check), then the code.
4. Rerun the check, the unit tests and the isolation suite. A cross-tenant
   leak fails the step regardless of the rest.
5. Update this file, `scripts/check-architecture.sh` (its header lists what it
   enforces and what it cannot catch), and any test that proves the new rule.

Agents may propose a rule change, but the learner decides it.
