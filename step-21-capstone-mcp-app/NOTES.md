# Step 21 notes: Stockroom Inventory (capstone)

**Live MCP URL:** `https://learn-mcp-step-21.humemaisrarali.workers.dev/mcp`

This is Stockroom's second product: an AI-native inventory and purchasing app for the same small distributors and retailers its sales assistant serves. Staff and managers run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat. It is a separate Worker, D1 database and Neon project from every earlier step, so the sales assistant keeps running.

## Design (agreed before building)

**Product:** Stockroom Inventory (the bootcamp's default brief).

**People and roles.** Each company signs in with Better Auth's organization plugin on its environment's D1 database (`learn-mcp-step-21-auth` for staging, `learn-mcp-step-21-auth-prod` for production). Two effective roles: **staff** (look up stock, record deliveries, start and submit purchase-order drafts) and **manager** (all of that, plus approve purchase orders, change the company playbook, invite and remove people, and read the audit log). Owner, admin and manager memberships count as manager; member and staff count as staff. The company, user and role are resolved once per request from the verified token, and membership and role are re-read from D1 on every call, so a removal or demotion applies on the next call. No tool, resource or prompt accepts a company or user id.

**Where data lives.**

| Data | Store | Why |
| --- | --- | --- |
| Sign-in, companies, members | D1 `learn-mcp-step-21-auth`, auth only | Better Auth organization plugin |
| Suppliers, products, stock movements, purchase orders and lines, playbook, audit log | Neon project `stockroom-inventory`, schema `inventory`, forced row-level security | Business records, 3NF |
| Purchase-order draft, per-user write counter | Durable Object `org:<orgId>:user:<userId>` (SQLite storage) | Small state that must be exact between messages |
| Shared skill and per-company playbook skill | Served from the Worker (playbook text read from Neon), private cache | Skills over MCP |

**Data model (3NF).**

- `inventory.suppliers(org_id, supplier_id, name, email, lead_time_days, payment_terms, created_at)`
- `inventory.products(org_id, product_id, sku, name, supplier_id, unit_price_cents, reorder_point, active, created_at)` — one supplier per product, so the order tool can check that every line's supplier matches
- `inventory.stock_movements(org_id, movement_id, product_id, delta, reason, purchase_order_id, note, created_by, created_at)` — on-hand is `SUM(delta)`, written only inside a transaction, so two simultaneous scans apply in order; nothing is ever stored as a mutable count
- `inventory.purchase_orders(org_id, po_id, supplier_id, status, note, created_by, approved_by, created_at, approved_at, received_at)` and `inventory.purchase_order_lines(org_id, po_id, product_id, quantity, unit_price_cents)` — prices are copied from the catalog at creation, never from the caller
- `inventory.company_playbook(org_id, reorder_rules, approvers, updated_at)`
- `inventory.audit_log(org_id, audit_id, user_id, tool, outcome, duration_ms, created_at)` — append-only through a trigger

Every business row carries `org_id`; every table has `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)` and forced row-level security; the connector role `stockroom_step21_connector` has `NOBYPASSRLS` and no DELETE or UPDATE on history tables; Hyperdrive query caching is off. The company is set per transaction with `set_config(..., $1, true)` in one helper (`src/tenant.ts`).

**Core tools** (each Zod-validated, annotated, with recoverable errors; all lists paginated):

| Tool | Kind | Notes |
| --- | --- | --- |
| `search_products` | read | By name or SKU, one supplier or low stock only; shows the stock table |
| `get_stock_levels` | read | On hand and on order from movements, reorder point; shows the stock table |
| `list_suppliers` | read | Active suppliers with lead time and terms |
| `create_purchase_order` | write | Prices every line from the catalog; the order waits for a manager. No confirmation, because approval is the commitment |
| `approve_purchase_order` | write, manager, confirms | Sealed confirmation (`APPROVE ORDER`); re-checks the role and the pending status at approval time |
| `receive_delivery` | write | Idempotent: only an approved order flips to received, and each line adds one `received` movement |
| `get_purchase_order` / `list_purchase_orders` | read | One order with lines, or recent orders filtered by status |
| `get_inventory_kpis` | read | Stock value, products low, open orders; shows the KPI dashboard |
| `start_po_draft`, `add_po_draft_line`, `view_po_draft`, `clear_po_draft`, `submit_po_draft` | write/read | The multi-message draft in the Durable Object; submit calls the same `createOrder` as the chat tool |
| `open_reorder_form` | read | Opens the reorder widget; the form itself changes nothing |
| `get_company_playbook` / `update_company_playbook` | read / write, manager, confirms | The company's reorder rules and approvers |
| `invite_member` / `remove_member` | write, manager, confirm | Managing the company's people |
| `list_my_companies`, `list_company_members` | read | The caller's companies; members for a manager |
| `list_audit_log` | read, manager | What the app did, append-only |

**Screens (MCP Apps widgets, chosen by intent):** stock table (`ui://stockroom/stock.html`), reorder form (`ui://stockroom/reorder.html`), purchase-order card (`ui://stockroom/purchase-order.html`) and inventory KPI dashboard (`ui://stockroom/kpis.html`). Descriptions are written for the model: "what is running low" → stock table; "build an order" → reorder form; "where is my order" → purchase-order card; "how is the stockroom doing" → dashboard. Every widget also has a plain-text answer, so a client without MCP Apps still gets the job done.

**Architecture.**

```mermaid
flowchart LR
  U[Staff or manager] --> C[Claude / Claude Desktop / ChatGPT]
  C -->|OAuth token| W[Worker learn-mcp-step-21]
  subgraph W[Cloudflare Worker]
    M[/mcp - stateless MCP handler/]
    A[/api/auth - Better Auth/]
    T[tenant module: company + role per request]
    S[Skills extension: shared + company playbook]
    D[InventoryState Durable Object]
  end
  M --> T
  A --> AUTH[(D1 auth, one per environment)]
  T --> AUTH
  T -->|Hyperdrive, set_config app.tenant_id| N[(Neon schema inventory)]
  M --> S
  M --> D
  M -->|ui:// widgets| C
  M -->|audit rows| N
```

The tenant boundary is the request, not the connection: every tool call opens a transaction through Hyperdrive, sets the company from the verified token, and the database refuses any row that does not match.

## Extras chosen (2 of the table's Extras)

1. **Know-how: Skills over MCP + per-company playbook.**
   - **Need:** a stockroom worker repeats the same weekly job (check low stock, decide what to reorder, explain why) under rules the owner sets: when to reorder, who approves. The model should follow the company's procedure, not invent one.
   - **Why something simpler is not enough:** tool descriptions can describe a tool, not an ordered procedure or a company's thresholds; instructions in each chat app would have to be maintained per client and cannot be served per company.
   - **Cost to run:** one Neon row per company and one resource read per session; no extra service, no extra spend at the client's volumes.
   - **Fallback:** clients without Skills still get `get_stock_levels` (low-stock filter), the draft tools and `create_purchase_order`, so the job can be done with plain tools. The playbook is also readable through `get_company_playbook`.

2. **Consistent per-user state: purchase-order draft + per-user write limits (Durable Objects).**
   - **Need:** purchasing is deliberate; a draft is built over several messages ("add 20 rice", "supplier is Anatolia", "remove the sugar") and must never be lost or shared with another person. Rapid repeated writes should also be capped per user.
   - **Why something simpler is not enough:** KV is eventually consistent and can lose a change between messages; a draft table in Neon would be scratch state in the business database and still needs cleanup; a Worker cannot keep it in memory between requests.
   - **Cost to run:** one small SQLite-backed object per active user; drafts expire after 24 hours; kilobytes of storage, included in the Workers plan.
   - **Fallback:** if the object is unavailable, the reorder form can submit a complete order in one call (`create_purchase_order`), so nothing depends on the draft.

## Extras left out (one line each)

- **Reference data and starter prompts (resources/prompts):** the catalog is reachable through `search_products`, and a prompt mirrors the shared skill; a second copy of both adds upkeep without a client need yet.
- **Company SSO:** the client's customers are small distributors without an identity provider.
- **Enterprise dedicated database:** the brief's customers are small shops; a second tier would double migrations and Hyperdrive for no paying customer.
- **Search by meaning:** the product does not answer from documents; supplier terms are short fields, and pgvector would add embedding cost and CI for a need nobody expressed.
- **Fast slightly stale data (KV cache):** the catalog is small and Hyperdrive already pools connections; caching would add a staleness rule to explain.
- **Background work (Queues CSV import):** price lists change rarely; the seed script covers onboarding, and an in-chat import waits on a real client request.
- **Workflows approval waiting:** approval happens inside the chat by a manager; if a client later needs day-long waits and reminders, this is the next extra to add.
- **Tasks month-end valuation:** `get_inventory_kpis` answers the valuation on demand; a trackable job is unnecessary at this data size.
- **Events:** no chat app the client uses listens for webhooks; adding them would bring Queues back without a listener.
- **Self-serve billing:** a bespoke build for one client is invoiced; step 20's Stripe code stays in that step and is not part of this product until it is sold to many companies.
- **Directory listing:** the product is sold directly to Stockroom's customers for now.

## Security, testing and production (core rows)

- **Security:** `SECURITY.md` holds the threat model, one risk per row, with the fix and the test that covers it. In short: audience-checked tokens, least-privilege scopes (`mcp:tools`, `mcp:write`), role checks re-read per request, sealed confirmations before approval, playbook changes and member changes, server-side pricing, strict Zod limits, untrusted-text marking, hostile supplier-name and PO-note injection fixtures, an append-only audit log, secret redaction in logs, and a 20-writes-per-minute limit per user.
- **Tests:** unit tests for scopes, sealed state, confirmations, sanitising, redaction and argument fingerprints; a real-Postgres suite (`npm run test:isolation`) proving that no tenant sees nothing, one tenant cannot read or insert another's rows, the connector role is least-privilege, approval and audit insert work then roll back, and injection text is stored as data; an architecture check (`scripts/check-architecture.sh`) that fails a change crossing a boundary.
- **Production:** staging (`learn-mcp-step-21-staging`) and production (`learn-mcp-step-21`) Workers from one mode-aware `cloudflare.config.ts`; `.github/workflows/step-21-capstone.yml` runs tests and deploys when a token exists; `RELEASE.md` has the checklist, gradual rollout and rollback; `CHANGELOG.md` records releases.
- **Observability:** Workers Logs and traces are on at 100% sampling; each tool call logs company, tool, outcome and duration and never a token or connection string (`redactSecrets`); `runSpan` wraps each database transaction.

## Staging and production verification (keep the two records separate)

**Staging resources (free plan, account `humemaisrarali@gmail.com`):**

| Resource | Value |
| --- | --- |
| Worker | `learn-mcp-step-21-staging` at `https://learn-mcp-step-21-staging.humemaisrarali.workers.dev` |
| Staging version | `d2e18c03-29d8-499c-819d-19f0ecfd437a` (2026-12-11) |
| D1 sign-in database | `learn-mcp-step-21-auth` / `2ff59095-1fba-4c21-b43e-81daba10fbf1` (staging only; production has its own) |
| Hyperdrive config | `1b4cfe709e1540baa0bfb2d0dc976588` (shared with production, query caching off) |
| Neon | project `stockroom-inventory`, schema `inventory` (shared with production; branch separation needs a paid plan) |
| Durable Object | `InventoryState` in the staging Worker |

**Staging test, 2026-12-11.** Two throwaway companies were created through Better Auth and seeded with two different catalogs (2 suppliers and 5 products each, plus opening stock and sample orders). Each company then completed the full OAuth flow (dynamic client registration, sign-in, company selection, consent) and called the live `/mcp` endpoint with its own token: 22 tools listed for each. Results, 13 of 13 checks passing:

- Each company reads its own catalog only: 5 products, 2 suppliers, different names and no shared product ids.
- A created purchase order #17 from its own catalog; B could not read it (`not in the connected company's records`) and B's order list omitted it.
- B could not create an order with A's supplier or product id; A could not read B's order #18.
- The draft round trip worked for A (start, add line, view, clear) and B's draft started empty, so drafts are per user and per company.
- `get_inventory_kpis` returned A's figures (5 active products, 3 low, stock value 2044.50, 2 waiting for approval, 1 awaiting delivery).

**Bug found and fixed during this test.** `get_stock_levels`, `get_inventory_kpis` and `list_purchase_orders` grouped by an id column alone, but the tenant tables' primary keys are composite `(org_id, id)`, so PostgreSQL rejected each query and the tools returned their generic failure text. The three `GROUP BY` clauses now include `org_id` (and the supplier's key), the real-Postgres isolation suite runs the same grouped reads as a regression check, and the staging Worker was redeployed. Typecheck and 33 unit tests pass, and `npm run test:isolation` passes.

**Production resources (free plan, account `humemaisrarali@gmail.com`):**

| Resource | Value |
| --- | --- |
| Worker | `learn-mcp-step-21` at `https://learn-mcp-step-21.humemaisrarali.workers.dev` |
| Production version | `7c4dee57-3392-46c6-8624-dd32f23eb19f` (2026-12-12, after the eval fixes below) |
| D1 sign-in database | `learn-mcp-step-21-auth-prod` / `d3bfc846-2a12-4259-92f1-7197789964c9` (separate from staging) |
| Hyperdrive config | `1b4cfe709e1540baa0bfb2d0dc976588` (shared with staging, query caching off) |
| Neon | project `stockroom-inventory`, schema `inventory` (shared with staging; branch separation needs a paid plan) |
| Durable Object | `InventoryState` in the production Worker |

**Production test, 2026-12-11.** Fresh production companies (wholesaler `personal-yPUeBtGF5PqWJOdgsyJiERUrEZ0yksRb`, grocer `personal-tFsAHKWkL8WCSeESaRQLXbQ6NEyJCFiV`) were created on the production D1 and seeded with the two catalogs. Each completed the full OAuth flow against production and called the live `/mcp` endpoint: 22 tools each, and the same 13 of 13 checks passed (own catalog only, no shared supplier names or product ids, A's order #26 unreadable by B, B's order #27 unreadable by A, cross-company create refused, draft per user and company, KPI figures returned).

**First production deploy issue and fix.** When staging and production shared one D1 database but used different `BETTER_AUTH_SECRET` values, the OAuth token exchange returned HTTP 500 in production: Better Auth stores its JWT signing key in D1 encrypted with that Worker's secret, so production could not decrypt the key staging had created. Fixed by creating the dedicated production D1 (`learn-mcp-step-21-auth-prod`), applying both auth migrations, and selecting the database by mode in `cloudflare.config.ts`; production was redeployed and the full live test passed. Only Neon and Hyperdrive remain shared, because their free-plan slots are full.

**Confirmation-fallback fix found during the ChatGPT pass.** ChatGPT does not use elicitation, so destructive tools answer with the two-call fallback summary and a sealed token. The first call failed output validation in ChatGPT because `approve_purchase_order` and `update_company_playbook` declared only their success shape. The fix exports `confirmationPending` from `src/security.ts` and lets both tools' output schemas accept it as a union; `test/security.test.ts` now parses the fallback through that schema. Production was redeployed and the retry reached the "type APPROVE ORDER" step in ChatGPT.

**Two more defects found and fixed during the client evaluation.** (1) The purchase-order widget served no HTML, so Claude and ChatGPT showed "There was a problem displaying content": `src/widgets.ts` looked up the bundle with the object key (`purchaseOrder`) but the bundle is named after the file (`purchase-order`). The kind is now derived from the resource URI, and the new `test/widget-resources.test.ts` asserts every widget URI maps to bundled HTML. (2) In text-only turns, list results named suppliers and products without their ids, so the model would not chain a supplier to a product to an order and refused P13 even though the tools existed; `search_products`, `get_stock_levels` and `list_suppliers` now include `supplier id`/`product id` in the text summary and their descriptions say the draft and order tools need those ids. Production was redeployed as `7c4dee57-3392-46c6-8624-dd32f23eb19f`; typecheck and all 34 unit tests pass after both fixes.


## Known limits and fallbacks (say these to a client)

- **Free-plan shape:** staging shares the single Neon database and Hyperdrive config with production, because the free account's Hyperdrive and Neon slots are full; the D1 sign-in databases are separate per environment. A staging test that writes is therefore a production write to that data. The first paying client should move to paid plans (or a fresh account) with separate staging data.
- **Approval is in-chat:** a manager approves by asking; there are no email or push notifications. The audit log and `list_purchase_orders` show what is waiting.
- **Catalog upkeep:** products and suppliers come from the seed script or SQL; there is no product-editing tool yet, which keeps the write surface small.
- **Drafts** expire after 24 hours and belong to one user; a second person cannot take over a draft, which is intentional.
- **Limits:** 50 lines per order, quantities 1–10,000, notes 500 characters, SKU 40 characters, lists at most 50 rows per page; 20 writes per user per minute.
- **Extensions:** Skills is an extension; clients without it still work through the tools. Widgets are MCP Apps; text-only clients get text answers.
- **Language:** all tool text is English.

## Setup steps for a new client (or a second deployment)

1. **Cloudflare:** one account with Workers, D1 and Hyperdrive; create the D1 database `learn-mcp-step-NN-auth` and apply the auth migrations (`cf d1 migrations apply <database-id> --local` first, then remote).
2. **Neon:** one project and branch per client; run `npm run db:migrate` with the owner connection string in the git-ignored `.env.migrations` (it creates the schema, the connector role and the RLS policies).
3. **Connector password:** run `ALTER ROLE stockroom_step21_connector WITH PASSWORD '<new value>';` in the Neon SQL editor or your own terminal; never in git or chat. Paste it only into the Hyperdrive config and `.dev.vars`.
4. **Hyperdrive:** create a config for the branch (`npx cf hyperdrive create`) with query caching off, and put its id in `cloudflare.config.ts`; the Worker holds no connection string.
5. **Secrets:** in your own terminal, `npx cf workers secrets update BETTER_AUTH_SECRET` and `... CONFIRMATION_SECRET`; generate fresh values per deployment.
6. **Deploy:** `npm run deploy:staging`, connect the staging URL in Claude and ChatGPT, run one read-only tool, then `npm run deploy`.
7. **People:** sign in once to create the company and its first owner; invite staff and managers from the chat with `invite_member` (manager only).
8. **Data:** `npm run db:seed -- <orgIdA> <orgIdB>` for two sample companies, or load the client's own catalog with SQL.
9. **Playbook:** a manager calls `update_company_playbook` with the client's reorder rules and approvers.

## Evaluation

`evals/prompts.json` holds 25 realistic prompts: 15 from a stockroom worker and 10 from a manager, each with the expected tool and screen. The automated script needs a paid Claude API key, so for the zero-cost route the same prompts are run by hand in claude.ai, Claude Desktop and ChatGPT, one pass per client, recording the tool chosen, the screen shown and whether the answer was right.

Results (fill in after the client pass; a prompt fails if it calls a wrong or unknown tool, shows the wrong screen, or gives a wrong number):

| Client | Passing | Notes |
| --- | --- | --- |
| claude.ai | 25/25 | Every prompt routed to the expected tool and screen, including the two-call confirmation for approval (P11) and the playbook update (P21, completed after typing SAVE PLAYBOOK). P13 first failed on IDs before the text-summary fix and passed on the redeployed connector with order #34; P15–P16 used Anatolia Foods and Basmati Rice because Fresh Fields and eggs are not in this wholesaler's catalog, as in the ChatGPT pass. P18 discarded the draft, so P19 correctly refused an empty submit; submitting was verified with a re-drafted order that created #35. Widgets (stock table, KPI dashboard, reorder form, purchase-order card) rendered in the conversation. |
| Claude Desktop | not run | claude.ai uses the same connector and model; the submission checklist accepts either client, so Desktop is left for a final spot check before the demo. |
| ChatGPT | 23/25 | P11: the approval confirmation reached "type APPROVE ORDER", then ChatGPT's own safety check blocked the retry, so order #28 stayed pending. P21: the update tool asked for SAVE PLAYBOOK correctly, but ChatGPT did not send the sealed-token retry and the playbook stayed unchanged. Everything else routed, screened and answered correctly. Seeded ids differ from the file, so P10–P12 used orders #28/#29; Fresh Fields and eggs are not in this wholesaler's catalog, so P15–P16 used Anatolia Foods and Basmati Rice. P18 discarded the draft, so P19 correctly refused an empty submit; submitting was verified with a re-drafted order that created #33. Widgets rendered in the conversation, with the KPI and reorder screens captured from "Open app in tab". |

Skills fallback check: neither claude.ai nor ChatGPT exposed the Skills extension during the pass, and in both the prompts still completed through `get_stock_levels`, the draft tools and `create_purchase_order`; the playbook was read and changed through `get_company_playbook` and `update_company_playbook`. Claude Desktop was not run; claude.ai uses the same connector and model.

## Three-minute demo script

1. **0:00–0:30 — Connect and orient.** Show the connector in Claude, ask "how is the stockroom doing?" The manager sees the KPI dashboard: products low, stock value, orders waiting.
2. **0:30–1:15 — Find and fix a gap.** Ask "what is running low?" → stock table. Ask "build an order for the rice and oil from Anatolia" → reorder form; add 20 rice, 15 oil; submit. The order appears as pending approval with a manager-waiting note.
3. **1:15–1:55 — Approval and delivery.** Switch to the manager, ask to approve order #1; type `APPROVE ORDER` at the confirmation. Then "the delivery arrived" → stock movements recorded, stock table shows the new levels.
4. **1:55–2:30 — Know-how and audit.** Ask "run the weekly reorder review" and show the `weekly-reorder-review` skill plus the company playbook being applied. Ask "what did we do today?" → audit log rows.
5. **2:30–3:00 — Boundary.** Ask for another company's supplier by id; the server answers "not in the connected company's records". Close with the price and the next client step.

## Price

**Suggested price: $149 per company per month**, with onboarding at $750 one-off for a catalog load and playbook setup.

Reasoning. The real cost to serve is small and mostly fixed: Workers Paid $5/month, Neon Launch about $19/month, a domain and email about $3/month, so roughly $30/month for the whole deployment until dozens of companies join; at 25 companies that is about $1.20 per company. Support and onboarding dominate: budget 1–2 hours per company per month at a Pakistan-based FDE rate, about $15–$30. The price therefore reflects the value: avoiding one stockout on a fast-moving line usually pays the month, and the app removes the weekly spreadsheet ritual. I would sell the **weekly reorder review as a service first** (a reviewed order list delivered each Monday, priced per review, about $60–$100 per week for a small distributor), because that sells an outcome the owner can judge immediately, and then convert the client to the $149 self-serve product once they trust it. The free tier is for development and the first demo only; the first paying client pays for the paid plans, which also unblocks separate staging data.

## Required reading

I would sell the weekly reorder review first, not the connector. After reading [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it, the lesson I took is that a small distributor's owner does not want an MCP server; they want Monday's order list checked against their own reorder rules, with a short note on what is urgent. I would offer that to an owner with 10–40 staff who still orders by WhatsApp and spreadsheet, at $60–$100 per weekly review, using Stockroom Inventory as the engine behind the service. Once they see the stockouts it prevents, the same work becomes the $149/month product their staff run themselves; selling the result first also funds and proves the product before the client commits to a subscription.

## Practice

Practice: (write your answers to the fifteen practice questions here, in one line, before opening the key)

## Validation and defence

- **Client validation:** see `CLIENT.md` (discovery notes, proposal, price, demo feedback, five acceptance tests with results).
- **Screenshots:** `claude.png` and `chatgpt.png` in this folder, at least three screens each chosen from intent.
- **Demo video (up to three minutes):** [Watch the Stockroom Inventory client demo](https://drive.google.com/file/d/1UobUSpwocE-RmCVx9B09_QN7l2Rndc-y/view?usp=drivesdk)
- **Project defence (up to ten minutes):** [Watch the Step 21 project defence](https://drive.google.com/file/d/1OxUundHGsC2uA1vFWeg7dHNO8cbrmvuf/view?usp=drivesdk)

## Open questions for the client

- Does the client want staff to record goods out and stock counts in the chat too, or is purchasing enough for version one?
- Who approves orders above a threshold, and should the threshold live in the playbook?
- Should the catalog gain editing tools, or stay under the FDE's control for now?

## Reflection

What I learned: to start from the client's brief and keep only the tools the job needs. The capstone needed inventory, drafts and one company playbook, so I removed the sales modules the earlier steps had added and built only what Stockroom Inventory asked for.

What was hard and how I got past it: the Free plan ran out of Hyperdrive and Neon slots for a separate staging database, and proving isolation against the real database was harder than trusting the code. I read the limits, reused the closest resources, wrote the sharing down honestly in these notes, and built an isolation suite that attacks the tenant boundary.

What I will learn next on my own: how to sell and support the first paying client, starting with the weekly reorder review as a service.
