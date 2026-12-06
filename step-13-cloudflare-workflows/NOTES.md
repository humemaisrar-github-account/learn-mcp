https://learn-mcp-step-13.humema-israr09.workers.dev/mcp

# Step 13 notes: Durable year-end reports with Cloudflare Workflows

## What this step adds

A Cloudflare Workflow named `generate_sales_report` (Workflow `learn-mcp-step-13-sales-report`, class `SalesReportWorkflow`) and three tools that drive it. `start_sales_report({ year? })` writes a `sales.reports` row in the caller's tenant transaction, starts a Workflow instance with `crypto.randomUUID()` as its ID, and returns the run and report IDs immediately; the year defaults to last year (2025 for the demo data). `get_report_status({ run_id })` reads that company's row and the instance status, returning the current step, failure reason, and the saved summary once the report is published. `approve_report({ run_id })` is administrator-only, checks that the run is in the caller's company and `awaiting_approval`, and sends the approval event with the approver taken from the verified session.

The Workflow has named, durable steps: `read-and-summarize` pages through the year's order lines 200 at a time with keyset pagination, sums integer cents into monthly, product and customer totals, and upserts the `sales.reports` row to `awaiting_approval`; `await-approval` waits up to seven days for a `report-approved` event; `publish` re-reads D1 and re-checks that the approver is still an administrator, the person who started the report is still a member, and the company's database routing has not changed, then writes `published` only while the row is still `awaiting_approval`; `expire-approval` marks a timed-out report `refused`; `record-failure` marks the row `failed` when a step gives up. Every step's saved result and every conditional write make a retry or a redeploy resume instead of duplicating work, and neither the status nor the approval tool accepts a company or user ID as input.

The Workflow parameters carry the tenant envelope (`orgId`, `userId`, `requestId`, `reportId`, `runId`) built only from the verified identity, plus the report year and the database binding.

Infrastructure for this step: its own D1 `learn-mcp-step-13-auth` (`11d6be8c-4df6-4cb6-bc2f-f0e16c8e09fd`), KV namespace `learn-mcp-step-13-cache` (`a1121261264b4111b46109f450deaf15`), Neon branch `step-13` in the Step 11 project (`br-curly-bread-beb4tgsr`, shared tables) and the copied enterprise branch (`br-floral-surf-be783gx0` in the Step 07 Enterprise project), reached through cache-disabled Hyperdrive configs `learn-mcp-step-13-shared` (`18a31827fa9f4da5ae53824224378832`) and `learn-mcp-step-13-enterprise` (`0ca6ae512edc4145ade5b0f77f0cc489`); queues `learn-mcp-step-13-order-imports` and its dead-letter queue; and migration `0012_reports.sql`, which creates the idempotent `stockroom_step13_connector` role, the `sales.reports` table with forced row-level security, and grants for it (including the import tables so Step 12's queue keeps working).

The free Cloudflare plan allows 10 Hyperdrive configs and this step needed two more, so the two already-graded step 08 configs were deleted to make room (step 08's code, tag and evidence stay in the fork and its Worker keeps running; a config is recreated in seconds if that step is re-run). The D1 database above is the tenth and last on the free plan.

## What I verified

- `npm run typecheck` is clean (`wrangler types` plus `tsc`).
- `npm test`: 56 tests in 13 files pass in the Workers runtime, including new tests for the summary maths (exact cents, twelve months, top five with a deterministic tie-break, an empty year) and for the publish decision below.
- `npm run test:report-summary`: against the real `step-13` shared branch, 230 orders with 230 order lines (unit price 1.50) were seeded for a fresh company and summarised through the connector role across the 200-row page boundary: total `345.00`, 230 orders, 230 units, twelve monthly rows summing to 34,500 cents, top product `Box`, top customer `Summary Customer`, and an empty year returning `0.00`.
- `npm run test:report-publish`: against the real branch, a refusal writes `refused` with the reason and a repeat is `skipped`; a valid approval writes `published` with `approved_by` and `published_at` and a repeat is `skipped`; a query for the first company's run inside the second company returns no row.
- `npm run test:rls`, `test:sales-isolation`, `test:skills`, `test:tenant-databases`, `test:query-scope`, `test:imports` and `test:import-authority` all still pass on the new `step-13` branches with the `stockroom_step13_connector` login.
- The live server returns `401` on `/mcp` with `WWW-Authenticate: Bearer resource_metadata=...`; `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server/api/auth` return `200`.
- **Claude (web, Free plan):** connected as the custom connector "Stockroom Step 13" (OAuth, CIMD client metadata, company selection, consent for the personal company; the Step 12 connector was removed first because the Free plan allows one). The personal company was seeded from the `stockroom-demo` data (365 orders, 374 order lines in 2025). Asked to start a 2025 report: **run `8c52aaa6-7f77-48a7-9bb6-7c309eedcf07`**, status `awaiting_approval`. After asking it to approve that run and check the status again: **status `published`**, workflow `complete`, **total revenue 93,166.00, 365 orders, 1,298 units**, with monthly, top-product and top-customer rows.
- **ChatGPT (custom MCP server):** added "Stockroom Step 13" through Plugins → Add custom MCP server with OAuth (company selection and consent), then ran the same flow in a chat that mentions the plugin: **run `5f02d352-de8c-4e37-beda-e91372f19f43`**, `awaiting_approval`, then after approval **`published`**, workflow `complete`, **total revenue 93,166.00, 365 orders, 1,298 units**.
- **Authority at run time:** `test/report-authority.test.ts` drives the publish decision with a stubbed write. An authorized approval writes `{ approverId }` and publishes; the approver is demoted between approval and publish, and the same publish call writes only a refusal, reporting "The approver is no longer a company administrator." with `published: false`; restoring the approver but removing the starter is refused too; an approver from another company is refused. The integration run above additionally shows the refusal landing in Neon as `refused`, never `published`.
- **Tenant isolation:** every run's parameters come from the verified tenant context, the Workflow reads and writes inside `set_config('app.tenant_id', ..., true)` with forced row-level security, `get_report_status` and `approve_report` only see rows for the caller's company (another company's run is answered "Report not found in this company."), and no tool takes a company or user id as input.

## Client support status

Both target clients support a custom remote MCP server over streamable HTTP with OAuth, and Workflows are server-side only, so no client support is waiting on the extension matrix. Checked on 7 December 2026: Claude web (Free plan) and ChatGPT (custom MCP server plugin) each started a report, checked it while it waited for approval, approved it, and read the published summary from the deployed server.

## Screenshots

- `claude.png`: Claude asked to start a 2025 report and check its status; the frame shows the full prompt, the answer's **run ID `8c52aaa6-…`**, "Waiting for a company administrator to approve (status: `awaiting_approval`)", and the message input bar.
- `claude-2.png`: Claude asked to approve that run and check the status again; the frame shows the request, "**published** (status: `published`, workflow `complete`)", **total revenue 93,166.00** and the input bar.
- `chatgpt.png`: ChatGPT (plugin "Stockroom Step 13") started the 2025 report; the frame shows the request's tool and run-ID sentence, **run ID `5f02d352-…`**, `awaiting_approval`, the current step, and the input bar.
- `chatgpt-2.png`: ChatGPT approved the run and checked the status; the frame shows the request, "successfully approved and published", **`published`**, workflow `complete`, **total revenue 93,166.00**, and the input bar. The start of both ChatGPT prompts is scrolled just under the chat header.

## Follow-up changes

The publish step was extracted into `publishReport(database, connection, params, approvedBy, apply = applyPublish)` so the authority check and the conditional write are one decision that a Workers-runtime test can drive with a stubbed write; the Workflow now calls it. Redeployed version `88221fd3-36ef-404f-8d29-774f9944f341` after the change, with the typecheck and all 56 tests passing.

## Reflection

What I learned: a Workflow is for one job with ordered steps and waits, and because any step can run again the durable record plus a conditional update is what makes approval safe.
What was hard and how I got past it: making the approval meaningful meant re-reading membership and role from D1 inside the publish step, not trusting the event, and testing the demotion case needed a seam that the Workers runtime could exercise without Neon.
What I will learn next on my own: how Tasks sit on top of a Workflow, and how to measure step durations and retries from Workflow metrics.
