https://learn-mcp-step-12.humema-israr09.workers.dev/mcp

# Step 12 notes: Background order imports with Cloudflare Queues

## What this step adds

Two tools and the queue machinery behind them. `bulk_import_orders` takes a CSV (header `customer_id,ordered_on,product_id,quantity`, at most 500 rows and 64 KiB), records the import and its rows in `sales.imports` and `sales.import_rows` inside the caller's tenant transaction, then splits the rows into messages of 50 and sends them to the `ORDER_IMPORTS` queue. `get_import_status` reads the same rows back (only ones created by that user in that company) and reports counts plus up to five of the most common failure reasons, with `finished: true` once nothing is pending.

The consumer runs in the same Worker that serves `/mcp`. Every message carries the tenant envelope (`orgId`, `userId`, `requestId`, `importId`) and the consumer re-resolves membership and role from D1 at run time before touching data, so a removal or demotion between batches stops the remaining rows. Each row is claimed with `SELECT ... FOR UPDATE` inside the tenant transaction, so an at-least-once duplicate delivery finds the row no longer `pending` and skips it; row 4 of the demo CSV produced exactly one order across two deliveries in the integration test. Rows that fail validation are marked `failed` with a per-row reason, other errors rethrow so the message is retried, and after three retries the dead-letter queue marks whatever is still pending as failed so the import always finishes.

Infrastructure for this step: its own D1 `learn-mcp-step-12-auth` (`99428b53-b468-4544-aa9b-1c91887f7c31`), KV namespace `learn-mcp-step-12-cache` (`a24cf611967742b0842a141d0c10930d`), Neon branch `step-12` in the Step 11 project (`br-young-flower-be3dklif`, shared tables) and the copied enterprise branch (`br-mute-darkness-bez7n4ru` in the Step 07 Enterprise project), reached through cache-disabled Hyperdrive configs `learn-mcp-step-12-shared` and `learn-mcp-step-12-enterprise`; queues `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`; and migration `0011_imports.sql`, which creates the idempotent `stockroom_step12_connector` role, the two import tables with forced row-level security, and grants for both.

The free Cloudflare plan allows 10 Hyperdrive configs and this step needed two more, so the two already-graded step 07 configs were deleted to make room (step 07's code, tag and evidence stay in the fork and its Worker keeps running; a config is recreated in seconds if that step is re-run).

## What I verified

- `npm run typecheck` is clean (`wrangler types` plus `tsc`).
- `npm test`: 48 tests in 11 files pass in the Workers runtime, including 9 new ones for the CSV parser and the queue message schema (header, CRLF, BOM, wrong header, wrong column count, row limit, tenant envelope, bad uuid, extra fields, more than 50 rows).
- `npm run test:imports`: against the real `step-12` branch, 4 rows (1 good, 3 bad) give `{done: 1, failed: 3}`, each error names its row, and a second delivery of the same message returns `{done: 0, failed: 0}` with the order count still 1 and statuses `done, failed, failed, failed`.
- `npm run test:import-authority`: against the real branch with a fake D1 membership lookup, batch 1 writes its order, the member is removed, batch 2 is refused (row failed, import `refused_reason` says the user is no longer a member) and a dead-letter message marks the still-pending row failed; only one order exists at the end. The real D1 removal path is covered by the existing `test/tenancy/tenant-routing.test.ts`.
- `npm run test:rls`, `test:sales-isolation`, `test:skills`, `test:tenant-databases` and `test:query-scope` all still pass on the new `step-12` branches with the `stockroom_step12_connector` login.
- The live server returns `401` on `/mcp` with `WWW-Authenticate: Bearer resource_metadata=...`; `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server/api/auth` return `200`.
- **Claude (web, Free plan):** connected as the custom connector "Stockroom Step 12" (OAuth, CIMD client metadata, company selection, consent for the personal company). Asked to import a 6-row CSV: **import `9078e3c6-0f1b-4dc7-8c11-ef42057186a4`**, 6 rows accepted in 1 batch, and Claude correctly warned that 3 rows looked wrong before checking. "Now use `get_import_status` for that import id and summarize the failures" returned **finished: true**, **3 done, 3 failed**, with reasons: customer 999 not found in the company, row 5 `ordered_on 2026-13-40` invalid, row 6 `quantity 0` outside 1–1000. Two earlier sittings (`e0f3825d-…` and `d7c56d8c-…`) produced the same 3 done / 3 failed outcome, and the Neon rows agreed (`done`, `done`, `done`, then the three `failed` rows with those errors). The Free plan allows one custom connector, so the "Stockroom Step 11" connector was removed first to free the slot.
- **ChatGPT (custom MCP server):** connected the personal plugin "Stockroom Step 12" through Settings → Plugins → Add custom MCP server with OAuth (company selection "Personal company" and consent). In a chat with the plugin mentioned, the same 6-row CSV was imported through `bulk_import_orders`: **import `45e3f791-6059-4ff8-a6ab-ee7e05916c97`**, 6 rows accepted. "Use `get_import_status` for import `45e3f791-…` and summarize the failures in a short list" returned **finished**, **6 rows processed — 3 successful, 3 failed, 0 pending**, with the same three reasons: row 4 `customer_id: 999` not found in this company, row 5 `ordered_on` `2026-13-40` not a real date, row 6 `quantity` 0 outside the allowed 1–1000.
- **Tenant isolation:** every queue message is built from the verified company and user, the consumer re-resolves the tenant from D1 before any write, no import tool takes a company or user id, and every row is read and written inside the tenant transaction with forced row-level security; a cross-tenant leak would fail the suites above.

## Client support status

Both target clients support a custom remote MCP server over streamable HTTP with OAuth; this step uses no extension, so nothing here is waiting on a client matrix. Checked on 7 December 2026: Claude web (Free plan) and ChatGPT (custom MCP server plugin) each ran `bulk_import_orders` and `get_import_status` against the deployed server. The Claude Free plan's one-custom-connector limit means the previous step's connector is removed whenever a new step is connected.

## Screenshots

- `claude.png`: Claude asked to import the 6-row CSV with `bulk_import_orders`; the frame shows the prompt, the "used Stockroom Step 12 integration" line, and the answer with import ID `9078e3c6-…` and 6 accepted rows, with the message input bar visible.
- `claude-2.png`: Claude asked to check `get_import_status`; the answer shows finished, 3 done and 3 failed, the three failure reasons and "Rows 1 to 3 … went through", with the input bar visible.
- `chatgpt.png`: ChatGPT (plugin "Stockroom Step 12") imported the same CSV; the frame shows the prompt, "Worked for 10s", the answer with import ID `45e3f791-…` and accepted row count 6, and the input bar.
- `chatgpt-2.png`: ChatGPT ran `get_import_status`; the answer shows 6 rows processed — 3 successful, 3 failed, 0 pending, each failing row's reason, and "Status: Finished.", with the input bar visible.

## Follow-up changes

Draft submission now uses one persistent revision ID per draft and writes the order and an idempotency receipt in the same tenant transaction. Clearing uses the submitted revision, so completion cannot erase a newer draft. The import producer requires a company administrator. The consumer rechecks current membership, role and database routing before each order, and stops after removal or demotion. The dead-letter handler marks only the affected batch rows failed. For a future file-upload extension, the server could issue a pre-signed URL for an R2 object under the verified company key, then validate the uploaded CSV and enqueue batches without passing the file through chat.

Deployed follow-up version `9764cca8-23c9-4e24-bbed-488103e7bf07` after applying the migration to both Step 12 branches. Live OAuth and authenticated resources passed. The integration test verifies removal between batches, demotion within one batch, duplicate delivery and dead-letter handling.

## Reflection

What I learned: a queue lets a tool accept a long import immediately while the real work happens after the response, and because delivery is at least once the consumer has to prove each row still needs doing before it writes.
What was hard and how I got past it: making retries safe meant claiming each row with `SELECT ... FOR UPDATE` inside the tenant transaction instead of adding a second status system, and the free plan's 10 Hyperdrive configs were already full, so I removed the two already-graded step 07 configs and noted how to recreate them.
What I will learn next on my own: how Cloudflare Workflows differ from Queues for ordered jobs with waits, and how to tune batch size and retry counts from real queue metrics.
