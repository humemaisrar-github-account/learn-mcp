https://learn-mcp-step-14.humemaisrarali7.workers.dev/mcp

# Step 14 notes: Long-running work with Tasks

## What this step adds

The server now advertises the Tasks extension (`io.modelcontextprotocol/tasks`, `TASKS_EXTENSION_ID_V2`) and registers `tasks/get`, `tasks/update` and `tasks/cancel` beside the report tools in `src/report-tasks.ts`. A client that sends the Tasks capability gets the report as a task: `start_sales_report` (and the step 13 widget tool `generate_sales_report`) returns a flat Task with `resultType: "task"` and no content, with the task ID set to the Workflow instance ID, so there is no separate task store to keep in sync. `tasks/get` maps the Workflow's current step and the `sales.reports` row to `working`, `input_required`, `completed`, `failed` or `cancelled`; `tasks/cancel` cancels the task and terminates its Workflow run.

A report can now cover any run of whole months, not just a year. Anything longer than 12 months needs the asker's confirmation first: with Tasks, the task goes to `input_required` with an elicitation and the Workflow waits up to one day on a `report-confirmed` event (`step.waitForEvent`). Without Tasks, a start of more than 12 months is refused with a clear message, because the server cannot ask the asker's permission through the fallback. Up to 24 months is allowed.

Clients that do not support Tasks keep working through the step 13 pair: the start tool returns a text fallback naming the run ID, and `get_report_status` / `approve_report` drive the same Workflow. No tool takes a company or user ID as input, and every task lookup is scoped with `forTenant` to the caller's company. Authority is re-checked at answer time and again in the Workflow's publish step: a member removed while the task waits in `input_required` ends as `cancelled`, and a demoted approver's approval is refused.

Infrastructure for this step: its own D1 `learn-mcp-step-14-auth` (`1f8073e9-d852-4df0-85f0-a81e940e1c7f`), KV namespace `6a7ba0bbae454c4d96dc380e7a42f172`, Neon branch `step-14` with the copied enterprise branch, reached through cache-disabled Hyperdrive configs `learn-mcp-step-14-shared` (`fe11ca4393b54a38beb164d785199844`) and enterprise (`b021ab615bb84514aa276e91674a340d`); Workflow `learn-mcp-step-14-sales-report`, queues `learn-mcp-step-14-order-imports` and its dead-letter queue; and migration `db/migrations/0013_task_reports.sql`, which adds the `stockroom_step14_connector` role, the report period columns (`from_month`, `month_count`, `progress_note`), the `confirming` and `cancelled` statuses and its grants.

## What I verified

- `npm run typecheck` is clean (`wrangler types` plus `tsc`).
- `npm test`: 65 tests in 14 files pass in the Workers runtime, including 7 in `test/report-tasks.test.ts`: the long-period question goes only to the asker, a finished report becomes the completed task's result, a failed or cancelled run maps to the matching task state, the created task carries no question or result, another company's task ID looks exactly like an unknown one for `tasks/get` and `tasks/cancel`, cancel stops the Workflow run, and a task from a still-member asker is not cancelled.
- `npm run test:report-summary`: against the real `step-14` shared branch, 230 orders were summarised across the 200-row page boundary (total `345.00`, twelve monthly rows, an empty year returning `0.00`).
- `npm run test:report-publish`: against the real branch, refused and published outcomes, idempotent retries and cross-company invisibility all pass.
- `npm run test:rls`: the row-level-security matrix passes with separate owner and `stockroom_step14_connector` logins.
- The live server returns `401` on `/mcp` with `WWW-Authenticate: Bearer resource_metadata=...`; `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server/api/auth` return `200`.
- **Claude (web, Free plan):** connected as the custom connector "Stockroom Step 14" (OAuth, company selection, consent for the personal company with 365 orders in 2025; the Step 13 connector was removed first because the Free plan allows one). Asked to start a 2025 report: **run `d34384c7-e3c9-40e3-917c-5dbafd71c60b`**, report `51a85bc3-955f-4e22-8d40-17b40328e313`, `awaiting_approval`. After approving through the `approve_report` elicitation and checking again: **`published`**, **revenue 93,166.00, 365 orders, 1,298 units**. A `generate_sales_report` probe returned the fallback text (run `5f93f076-3414-4078-b5d0-6840ca13e626`), which confirms that Claude web does not advertise the Tasks extension.
- **ChatGPT (custom MCP server):** added "Stockroom Step 14" through Plugins → Add custom MCP server with OAuth. The same flow with the fallback tools: **run `c27693db-acb7-4be9-bb00-95fd52f42b39`**, `running` with a progress note, then `awaiting_approval`, then after `approve_report` **`published`**, workflow `complete`, **revenue 93,166.00, 365 orders, 1,298 units**. A `generate_sales_report` probe opened the MCP App widget instead of returning a task; its iframe is sandboxed across origins, so the response itself could not be read, and no Tasks support was observed.
- **Tenant isolation:** a task ID from another company is answered exactly like an unknown one by `tasks/get` and `tasks/cancel`; every lookup and every Workflow read/write runs inside the caller's tenant transaction with forced row-level security.
- **Authority at run time:** `test/report-tasks.test.ts` removes the asker while the task waits in `input_required` and the task ends `cancelled`; the publish decision re-reads membership and role, so a demoted approver is refused and the report lands as `refused`, never `published`.

## Client support status

Checked on 7 December 2026: the MCP extensions client-support matrix lists no Tasks support for Claude web, Claude Desktop, Claude Code or ChatGPT, and my probes agree. Claude web confirmed it by returning the text fallback from `generate_sales_report`; ChatGPT opened the MCP App widget and never returned a Task. The server advertises the extension and returns task results as soon as a client sends the capability; until then learners use the step 13 fallback tools (`start_sales_report`, `get_report_status`, `approve_report` with the run ID), which drive the same Workflow. This is the support-status exception the step README allows.

## Screenshots

- `claude.png`: Claude finished listing the connector's tools and started the 2025 report; the frame shows **run ID `d34384c7-…`**, report ID `51a85bc3-…`, "Status: started" waiting for an administrator to approve with `approve_report`, and the message input bar.
- `claude-2.png`: Claude approved the run and checked again; the frame shows **run ID `d34384c7-…`**, "Final status: published", and **2025 revenue 93,166.00, 365 orders, 1,298 units**.
- `chatgpt.png`: ChatGPT (custom server "Stockroom Step 14") started the 2025 report; the frame shows the widget frame, **Run ID `c27693db-…`**, "Status: running", the period, the current step and the progress note.
- `chatgpt-2.png`: ChatGPT polled until approval, called `approve_report` and checked again; the frame shows **Run ID `c27693db-…`**, previous status `awaiting_approval`, approval sent `true`, **Final status: published**, workflow `complete`, and **revenue 93,166.00, 365 orders, 1,298 units**.

## Follow-up changes

No code changed after the final deploy. As with Step 13, the Free plan allows one custom connector, so the Step 13 connector in Claude was removed to install Step 14; Step 13's Worker, code, tag and evidence are untouched and its connector can be restored the same way.

## Reflection

What I learned: Tasks are not a second job system, they are a standard shape over the Workflow I already had, and mapping the Workflow's durable state to the task lifecycle is most of the work.
What was hard and how I got past it: a long period needs the asker's confirmation without a session, so I used the task's `input_required` state and a `waitForEvent` the Workflow can survive, and I tested the removal and cancel cases with the Workers runtime instead of trusting the happy path.
What I will learn next on my own: how Events could push a report's progress to a client instead of polling, and what changes when a client finally ships Tasks support.
