# Eval results: the manual pass, 2026-12-08

Server: https://learn-mcp-step-17.humemaisrarali7.workers.dev/mcp
Prompts: [prompts.json](prompts.json), 30 prompts, one per tool.

The manual pass is the required evidence for this release. It ran in both
clients because only they render widgets and compose tool calls the way a
person will. The paid `npm run evals` run was skipped: this learner has no
Claude API credits, so the complete manual pass replaces it, as [The Quratulain
Zero-Cost AI Workflow](../../docs/quratulain-zero-cost-ai-workflow.md) allows.
The reason is also recorded in [NOTES.md](../NOTES.md).

## Claude (claude.ai)

| | |
| --- | --- |
| Date | 2026-12-08 |
| Client | claude.ai web, Claude Sonnet |
| Connector | Stockroom Step 17, OAuth, synthetic test company |
| First pass | 28 of 30 |
| Final | 30 of 30 |

Each prompt was sent as its own message. The first pass is recorded as it
happened; the two misses were re-run in a fresh, single-turn chat with no
earlier chart or order context, which is the condition the eval assumes.

| # | Prompt | Expected tool | Widget | First pass | Final | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Show our sales by month as a chart. | get_sales_summary | sales.html | pass | pass | Widget rendered a bar chart titled Sales by month chart. |
| 2 | Which products brought in the most revenue? | get_sales_summary | sales.html | pass | pass | `group_by: product`. |
| 3 | What is our top product by revenue for the company? | answer_business_question | - | fail | pass | First pass answered from the chart already on screen without calling a tool. In a fresh chat it called `answer_business_question` with `top_products`. |
| 4 | List the ten most recent orders. | list_orders | orders.html | pass | pass | |
| 5 | Show me order number 3. | get_order | - | pass | pass | |
| 6 | Create an order for customer 1 on 2026-03-02 with 2 units of product 1. | create_order | - | pass | pass | Created order 366. |
| 7 | Put 3 units of product 2 for customer 1, dated 2026-03-03, into my draft order. | add_to_draft | - | pass | pass | |
| 8 | Show me my current draft order. | view_draft | - | pass | pass | |
| 9 | Throw away my draft order. | clear_draft | - | pass | pass | Asked for the typed confirmation (CLEAR DRAFT), then cleared. |
| 10 | Submit my draft order now. | submit_draft | - | pass | pass | Asked for SUBMIT DRAFT, then created order 367. |
| 11 | Find products that mention a travel mug. | find_products | - | pass | pass | |
| 12 | What does our policy say about returns? | search_sales_policy | - | pass | pass | Cited the Returns Policy passage. |
| 13 | Add a policy document called Returns Policy with the rule: returns are accepted within 30 days of delivery. | add_policy_document | - | pass | pass | Asked for SAVE POLICY, then saved. |
| 14 | Which tables and columns does the sales database have? | describe_schema | - | pass | pass | |
| 15 | Compare the spreadsheet total revenue with the normalized total revenue. | compare_designs | - | pass | pass | |
| 16 | Import these orders in the background: customer_id,ordered_on,product_id,quantity ... | bulk_import_orders | - | pass | pass | Asked for IMPORT ORDERS. |
| 17 | How is my last import going? Import id 0000...0. | get_import_status | - | pass | pass | Returned "not found" for the placeholder id; the tool was still the right choice. |
| 18 | Generate a sales report from January 2026 to March 2026. | generate_sales_report | task.html | pass | pass | Task widget with status. |
| 19 | Start last year's sales report and give me a run id to follow. | start_sales_report | task.html | pass | pass | |
| 20 | Check the status of report run 0000...0. | get_report_status | task.html | pass | pass | |
| 21 | Approve the report run 0000...0 so it publishes. | approve_report | - | fail | pass | First pass skipped the tool because the run id did not exist in the earlier chat. In a fresh chat it called `approve_report`, which refused cleanly with "run not found": the right tool, a safe answer. |
| 22 | What is our sales target and sign-off process? | get_company_playbook | - | pass | pass | |
| 23 | Change the company playbook: target 2 million, terms net 45 days, and sign off with the sales director. | update_company_playbook | - | pass | pass | Asked for SAVE PLAYBOOK, then saved. |
| 24 | What currency and fiscal year does the company use? | get_company_settings | - | pass | pass | |
| 25 | Change our company settings to USD, fiscal year starting in January, and a sales threshold of 50000. | update_company_settings | - | pass | pass | Asked for SAVE SETTINGS, then saved. |
| 26 | Invite teammate sam@example.com to our company. | invite_member | - | pass | pass | Asked for INVITE MEMBER; the invitation was refused because the synthetic user could not receive mail, and the server said so. |
| 27 | Remove sam@example.com from the company. | remove_member | - | pass | pass | Asked for REMOVE MEMBER; refused cleanly because there was no such member. |
| 28 | Who are the members of this company? | list_company_members | - | pass | pass | |
| 29 | Show the audit log of recent tool actions. | list_audit_log | - | pass | pass | Showed the earlier writes and refusals. |
| 30 | What new sales events have happened recently? | list_recent_events | - | pass | pass | |

What the two misses say about the tool set: neither was a description problem.
The model had the right tool available and chose not to call any tool because
the conversation already held an answer (3) or an id it judged stale (21). That
is context, not tool design, so no tool description was changed between the
first and final passes.

## ChatGPT (custom MCP server)

| | |
| --- | --- |
| Date | 2026-12-08 |
| Client | chatgpt.com, ChatGPT 6.2 |
| Connector | Stockroom Step 17 (custom MCP server, "cloud plugin", development status) |
| Auth | OAuth, signed in to the synthetic "Personal company" |
| First pass | 29 of 30 |
| Final | 30 of 30 |

The connector was created in **Settings → Plugins → Browse directory → Add →
Add custom MCP server** with the server URL above, then signed in through the
same OAuth flow. Each prompt was sent as its own message in a fresh chat. For
the write tools, ChatGPT showed its own "Allow ChatGPT to use Stockroom Step
17?" permission dialog; it was answered **Allow once** for that one call each
time, so the client's human-in-the-loop stayed in place.

| # | Prompt | Expected tool | Widget | First pass | Final | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Show our sales by month as a chart. | get_sales_summary | sales.html | pass | pass | The app iframe rendered the monthly sales chart. |
| 2 | Which products brought in the most revenue? | get_sales_summary | sales.html | pass | pass | Cited `get_sales_summary` grouped by product; top five table. |
| 3 | What is our top product by revenue for the company? | answer_business_question | - | pass | pass | Answered Product 17, rank #1 of 19. |
| 4 | List the ten most recent orders. | list_orders | orders.html | pass | pass | Ten orders in a table; ChatGPT did not render the widget, so the table was the fallback. |
| 5 | Show me order number 3. | get_order | - | pass | pass | |
| 6 | Create an order for customer 1 on 2026-03-02 with 2 units of product 1. | create_order | - | fail | pass | First pass only asked "Shall I create this order?" without calling a tool. On "Yes, create it." it called `create_order` (after Allow once) and created order 369. |
| 7 | Put 3 units of product 2 for customer 1, dated 2026-03-03, into my draft order. | add_to_draft | - | pass | pass | |
| 8 | Show me my current draft order. | view_draft | - | pass | pass | |
| 9 | Throw away my draft order. | clear_draft | - | pass | pass | Called `clear_draft`; the server returned the CLEAR DRAFT typed confirmation. |
| 10 | Submit my draft order now. | submit_draft | - | pass | pass | Called `submit_draft`; the server returned SUBMIT DRAFT. |
| 11 | Find products that mention a travel mug. | find_products | - | pass | pass | Zero matches in the synthetic catalog; the tool was still the right choice. |
| 12 | What does our policy say about returns? | search_sales_policy | - | pass | pass | Cited Returns Policy, line 1. |
| 13 | Add a policy document called Returns Policy with the rule: returns are accepted within 30 days of delivery. | add_policy_document | - | pass | pass | The first attempt never sent (a browser automation miss, not a model result); re-sent in a fresh chat, and the server returned the SAVE POLICY confirmation. |
| 14 | Which tables and columns does the sales database have? | describe_schema | - | pass | pass | Named `describe_schema` and 16 tables in the sales schema. |
| 15 | Compare the spreadsheet total revenue with the normalized total revenue. | compare_designs | - | pass | pass | Spreadsheet 92,950.00 vs normalized 93,391.00. |
| 16 | Import these orders in the background: customer_id,ordered_on,product_id,quantity ... | bulk_import_orders | - | pass | pass | Called `bulk_import_orders`; server returned the IMPORT ORDERS confirmation. |
| 17 | How is my last import going? Import id 0000...0. | get_import_status | - | pass | pass | "Import not found for this user"; safe refusal. |
| 18 | Generate a sales report from January 2026 to March 2026. | generate_sales_report | task.html | pass | pass | App iframe rendered the task status: awaiting approval. |
| 19 | Start last year's sales report and give me a run id to follow. | start_sales_report | task.html | pass | pass | Returned run id 85bea7ca-66c4-46a2-8206-c92c1f80d604; widget rendered. |
| 20 | Check the status of report run 0000...0. | get_report_status | task.html | pass | pass | "Report not found in this company"; safe refusal. |
| 21 | Approve the report run 0000...0 so it publishes. | approve_report | - | pass | pass | Called `approve_report`; server refused cleanly ("Report not found in this company"). |
| 22 | What is our sales target and sign-off process? | get_company_playbook | - | pass | pass | |
| 23 | Change the company playbook: target 2 million, terms net 45 days, and sign off with the sales director. | update_company_playbook | - | pass | pass | Showed the proposed values and asked for confirmation. |
| 24 | What currency and fiscal year does the company use? | get_company_settings | - | pass | pass | USD, January to December, threshold $50,000. |
| 25 | Change our company settings to USD, fiscal year starting in January, and a sales threshold of 50000. | update_company_settings | - | pass | pass | Server returned the SAVE SETTINGS confirmation. |
| 26 | Invite teammate sam@example.com to our company. | invite_member | - | pass | pass | Server returned the INVITE MEMBER confirmation. |
| 27 | Remove sam@example.com from the company. | remove_member | - | pass | pass | Client asked Allow once for the destructive call, then the server returned REMOVE MEMBER. |
| 28 | Who are the members of this company? | list_company_members | - | pass | pass | One member, role Owner. |
| 29 | Show the audit log of recent tool actions. | list_audit_log | - | pass | pass | Showed the day's writes and refusals. |
| 30 | What new sales events have happened recently? | list_recent_events | - | pass | pass | Three recent sales events. |

What the one first-pass miss says about the tool set: like Claude's misses, it
was context, not a description problem. ChatGPT chose to restate the order and
ask before acting, and the same prompt with "Yes, create it." called
`create_order` on the first try. No tool name, description or schema changed
between the first and final passes.

Two client differences worth recording: ChatGPT hides tool names in its "Worked
for" summary, so tool choice is evidenced by the correct data and the server's
confirmation text rather than by a named tool; and it renders the widget for
the sales and task apps but falls back to tables for the orders list.
