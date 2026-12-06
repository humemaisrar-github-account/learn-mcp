https://learn-mcp-step-11.humema-israr09.workers.dev/mcp

# Step 11 notes: Per-user state with Durable Objects

## What this step adds

One `UserState` Durable Object class, defined and bound in the same Worker that serves `/mcp`, with SQLite-backed storage and an alarm. There is one object per signed-in user per company, named only from the verified token through the tenant helper (`org:<orgId>:user:<userId>`), never from a tool's input. Each object holds that person's draft order and the times of their recent write calls.

Four draft tools build an order over several messages: `add_to_draft` (same product merges the quantities, capped at 1000, and customer and product are validated inside the tenant transaction first), `view_draft` (read-only), `clear_draft` (destructive) and `submit_draft` (reads the draft, writes it through the same `createOrder` as `create_order`, then clears the draft). Every tool without `readOnlyHint` is wrapped by `attachWriteLimit`, so at most 20 write calls per user per minute pass; a refused call gets a clear message with the wait. An alarm deletes a draft that nobody has touched for 24 hours.

Infrastructure for this step: its own D1 `learn-mcp-step-11-auth`, KV namespace `learn-mcp-step-11-cache` (binding `COMPANY_CACHE`), Neon project "Stockroom Step 11" (`lingering-union-18214443`) with branch `step-11` (shared tables) and the copied enterprise branch, both reached through cache-disabled Hyperdrive configs `learn-mcp-step-11-shared` and `learn-mcp-step-11-enterprise`, and migration `0010_connector_role.sql`. That migration creates the idempotent `stockroom_step11_connector` role with the same least-privilege grants as before, and conditionally revokes the leftover `stockroom_step10_connector` role when it exists. The free Cloudflare plan allows 10 Hyperdrive configs and this step needed two more, so the step 06 config (that step is already graded and its Worker keeps its own config) was removed to make room; a config is recreated in seconds if that step is ever re-run.

The enterprise branch already contained the step 10 playbook table but its migration ledger row for `0009_company_playbook.sql` carried a different checksum, so that row was reconciled after confirming the table and its constraints matched; the migration runner then saw a consistent ledger on both databases.

## What I verified

- `npm run typecheck` is clean (`wrangler types` plus `tsc`).
- `npm test`: 39 tests in 10 files pass in the Workers runtime, including 6 for the Durable Object (merge, cap, customer mix, submit, alarm, clear) and 2 for the write limit wrapper.
- `npm run test:rls`, `test:sales-isolation`, `test:skills`, `test:tenant-databases` and `test:query-scope` all pass against the Neon `step-11` branch with the `stockroom_step11_connector` login.
- The live server returns `401` on `/mcp` with `WWW-Authenticate: Bearer resource_metadata=...`; `/.well-known/oauth-protected-resource` and `/api/auth/.well-known/oauth-authorization-server` return `200`.
- **Claude (web, Free plan):** connected as the custom connector "Stockroom Step 11" (OAuth, CIMD client metadata, company selection, consent for the personal company). In a chat: add 3 units of product 1, then 2 more of the same product, then view â†’ the draft shows 5 units and says it is not submitted. A second message, "Now submit my draft order", triggered the write-approval prompt (the call was allowed once) and the server recorded **order 369**, 1 line (product 1, 5 units), total **150.00**, and the draft afterwards is `null`. An earlier sitting with one combined prompt recorded order 368 with the same total and a cleared draft. The Free plan allows one custom connector, so the "Stockroom Step 10" connector was removed first to free the slot.
- **ChatGPT:** created the personal plugin "Stockroom Step 11" through Plugins â†’ Add custom MCP server with OAuth. In the chat: add 3 units, then "add 2 more units of the same productâ€¦ then show my draft" â†’ the table shows previous quantity 3, added 2, total 5, "Draft saved", with `add_to_draft` and `view_draft` executed. "Yes, submit my draft order now" recorded **order 367**, 1 line, total **150.00**, draft state afterwards `null`, with `submit_draft` and a confirming `view_draft` executed.
- **The exact limit, on the deployed server:** a scripted OAuth client for the same company sent bursts of write calls. Inside one 60-second window every call past the twentieth was refused with "Rate limit reached: at most 20 write calls per user per minute. Try again in N seconds; retrying sooner will also be refused." In a fresh window exactly 20 calls succeeded and the next 5 were refused. Claude on this account paces its calls about three seconds apart, so a single Claude chat cannot reach 21 calls in one minute; the limit therefore could only be proven honestly with the scripted client against the same Worker.
- **Neon spot checks:** order 366 belongs to customer 1 and holds one line (product 1, quantity 5, unit price 30.00 = 150.00); orders 367 and 369 are recorded in the same company's database through `submit_draft`.
- **Tenant isolation:** every object name comes from the verified company and user ids, the object itself is fetched through the single tenant helper, and the cross-tenant suites above still pass; no draft tool takes a company or user id as input.

## Client support status

Both target clients support a custom remote MCP server over streamable HTTP with OAuth; this step uses no extension, so nothing here is waiting on a client matrix. Checked on 6 December 2026: Claude web (Free plan) and ChatGPT Plugins each ran the four draft tools against the deployed server. The Free plan's one-custom-connector limit means the previous step's connector is removed whenever a new step is connected.

## Screenshots

- `claude.png`: Claude asked to add 3 units, then 2 more, and to show (not submit) the draft. Claude answered with the draft table â€” product 1, 5 units, ordered 2026-12-06 â€” and that the draft is still a draft.
- `claude-2.png`: Claude asked to submit the draft. It shows the submit confirmation was allowed and the result: order ID 369, 1 line (product 1, 5 units), total 150.00, and the draft afterwards is empty (`null`).
- `chatgpt.png`: ChatGPT asked to add 2 more units of the same product and show the draft. The answer shows previous quantity 3, added quantity 2, total quantity 5, "Draft saved", and `add_to_draft` plus `view_draft` executed, with no order submitted.
- `chatgpt-2.png`: ChatGPT asked to submit the draft. The answer shows order ID 367, 1 line, total 150.00, draft state afterwards `null`, with `submit_draft` executed and `view_draft` confirming the draft is empty.

## Follow-up changes

Draft submission now uses one persistent revision ID per draft and writes the order and an idempotency receipt in the same tenant transaction. Clearing uses the submitted revision, so completion cannot erase a newer draft.

Deployed follow-up version `8ef74db4-93b6-439b-bff6-7d449984e28c` after applying the migration to both Step 11 branches. The live OAuth smoke test passed. A fresh synthetic account sent 21 concurrent write calls: 20 succeeded and one was refused with “Rate limit reached: at most 20 write calls per user per minute. Try again in 55 seconds”. The MCP protocol test filled a disposable account's quota. An invalid-ID probe in each client then showed the Worker's real refusal without creating a draft or order. See [Claude rate-limit evidence](claude-rate-limit.png) and [ChatGPT rate-limit evidence](chatgpt-rate-limit.png). The concurrent draft submission and retry test passed on disposable PostgreSQL.

## Reflection

What I learned: a Durable Object is one named instance with its own storage and one-at-a-time execution, so a draft built over several tool calls and an exact per-minute write count both fit there, behind an object name derived only from the verified company and user.
What was hard and how I got past it: proving the exact 20-per-minute refusal was impossible to show inside a Claude chat because Claude paces calls about three seconds apart, so I proved it with a scripted OAuth client against the same deployed Worker, and the two extra Hyperdrive configs did not fit the free plan until I removed the already-graded step 06 config.
What I will learn next on my own: how alarms are scheduled and retried at scale, and when queued background work should replace a Durable Object for per-user state.
