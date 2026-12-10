[Live Step 06 MCP endpoint](https://learn-mcp-step-06.humemaisrarali.workers.dev/mcp)

On 10 December 2026, the [Claude redeploy test](https://claude.ai/chat/fa52b646-7d3f-45e9-bbf3-acb996eb4ec4) signed in to the redeployed endpoint. `get_sales_summary` grouped by month and returned zero groups with `truncated: false` for the selected company. See `claude-redeploy.jpg`.

On 8 December 2026, Step 06 moved to a Cloudflare Free account with capacity for a dedicated Hyperdrive config. The Worker has a new D1 auth database and uses the existing Step 06 Neon branch. OAuth company selection and consent passed, and a signed-in `list_orders` call returned the fixture order from a new synthetic test company. The saved client captures are from the original deployment. Reconnect clients to the new URL and use a test account on the new auth database.

The [ChatGPT redeploy test](https://chatgpt.com/c/6b1833d8-ba94-83ee-be3d-d21b65442729) signed in to a separate fresh synthetic company and called `list_orders` with limit 1. It correctly returned zero orders and a null cursor. See `chatgpt-redeploy.jpg`.

# Step 06 production data tools

Cloudflare D1 is dedicated to Step 06 authentication. The Neon `step-06` branch is a child of `step-05`, and `step-06-dev` is its development child. Both new branches have migration 0005 applied.

The `SALES_DB` Hyperdrive binding uses the direct Step 06 Neon connection with full TLS certificate and hostname verification. Query caching is disabled. The local Worker uses the dev branch connector URL from `.dev.vars`. Keep the owner URLs in the ignored `.env.migrations` file as `DATABASE_URL` for migration and seed commands and `STEP06_DEV_OWNER_URL` for the rollback-only `npm run test:rls` check.

## Tenant boundary

An authenticated request resolves its company from the token and D1 membership. The sales tools open a transaction through `forTenant`, which sets `app.tenant_id` for that transaction. Every business table has forced row-level security. Composite foreign keys keep order lines, customers and products within one company. The connector role can select business rows and insert orders and lines. Its privileges exclude schema changes and truncation. Keep Hyperdrive query caching disabled because the same SQL can run under different transaction-local company settings.

The current price is initialized from the most recent observed sale for each product in the copied demo catalog. New order lines preserve that catalog price as a historical snapshot. The order header and lines commit together.

## Checks completed

- TypeScript typecheck and 12 Workers tests passed. The local test runner uses December 4 compatibility because that is the newest date supported by its pinned workerd version. The Worker config uses the Step 06 creation date.
- A local PostgreSQL fixture verified cursor pagination, date and ID filters, all three summary groupings, company-scoped queries and creating an order at the expected catalog prices.
- The local database matrix verified forced row security, connector privileges, no-company reads, visibility across companies and cross-company insert rejection. An intentionally permissive write policy failed the matrix. The policy was restored and the matrix passed again.
- The D1 auth migration succeeded on the dedicated remote database.
- `npm run test:rls` passed on Neon dev using separate owner and connector logins.
- Local Wrangler verified OAuth, two pages, the monthly summary, and a transactional write. It read the saved synthetic order back through the MCP endpoint on the dev branch.

## Security regression checks

- In the isolated PostgreSQL fixture, changing the orders policy to accept every write made the matrix fail. Restoring the tenant policy made it pass.
- The Neon dev matrix runs a company query with no transaction context, with context, and again after rollback on the same connection. The query can see rows only in the scoped transaction. This catches an execution path outside `forTenant`.
- `npm run test:query-scope` checks the SQL independently of database policies. It rejects a query when its company predicate is removed. RLS still hides other-company rows when a query runs inside the correctly scoped transaction, so a visibility check alone cannot detect the missing predicate.
- `npm run test:sales-isolation` calls the six sales tool handlers using the Neon dev connector. It checks both companies, common schema visibility, and identical errors for missing and other-company order references.

## Live client evidence

- The deployed Worker completed OAuth, returned matching cursor pages and a monthly sales summary, and created and read back a synthetic order through Hyperdrive.
- Claude returned pages `365, 364, 363` and `362, 361, 360`, then created order `366` with one line totalling `30.00`. The evidence is in `claude.png`. [Claude test chat](https://claude.ai/chat/1a51041a-6f7c-4452-aedd-45a1aedfab06)
- ChatGPT used the same demo company after the Claude write. It returned pages `366, 365, 364` and `363, 362, 361`, then created order `367` with one line totalling `60.00`. The evidence is in `chatgpt.png`. [ChatGPT test chat](https://chatgpt.com/c/6b143fa1-6398-83ee-8a96-cb1266a1f02b)

## Reflection

- I learned how Hyperdrive pools database connections and how Postgres uses a transaction-local company ID to keep sales data separate.
- The hardest part was verifying the production connection and the write flow. I got past it by checking the Neon certificate chain, testing with the restricted database role, and comparing tool results in Claude and ChatGPT.
- Next I want to learn how to route different companies to shared or dedicated databases while keeping the same isolation tests.
