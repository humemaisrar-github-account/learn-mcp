# Cross-client test plan

Run this against the production server, then repeat the short pass against staging before each release. Tick a box only after you see the result in that client. A tick in Claude is not a tick in ChatGPT: the same server behaves differently in each host, and that difference is what this plan finds.

- **Production:** `https://learn-mcp-step-18.humemaisrarali.workers.dev/mcp`
- **Staging:** `https://learn-mcp-step-18-staging.humemaisrarali7.workers.dev/mcp`

Sign in with the Stockroom demo account and choose the same company in every client, so results are comparable. Widgets need a host that supports MCP Apps: claude.ai and Claude Desktop render them today; in ChatGPT, where support is still rolling out, the tool must still answer with text. Record what you see, not what you expect.

## 1. Connect and sign in

| Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| Add the server as a connector and complete sign-in | [ ] | [ ] | [ ] |
| The tool list appears, with 31 tools | [ ] | [ ] | [ ] |
| `list_my_companies` shows your company | [ ] | [ ] | [ ] |
| Reconnecting reuses the same account and company | [ ] | [ ] | [ ] |
| A tool call refused by the server shows a readable error, not a crash | [ ] | [ ] | [ ] |

## 2. Company, members and audit

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `get_company_settings` | Returns the company's settings, never another company's | [ ] | [ ] | [ ] |
| `update_company_settings` | Change one setting, re-read it, then change it back | [ ] | [ ] | [ ] |
| `list_company_members` | Lists members with roles | [ ] | [ ] | [ ] |
| `invite_member` | Invite a second address; the result names the role | [ ] | [ ] | [ ] |
| `remove_member` | Remove that invite; a repeat removal is refused cleanly | [ ] | [ ] | [ ] |
| `list_audit_log` | Newest entries are security events, scoped to this company | [ ] | [ ] | [ ] |
| `get_company_playbook` | Returns the company playbook | [ ] | [ ] | [ ] |
| `update_company_playbook` | Edit one line, read it back, restore it | [ ] | [ ] | [ ] |

## 3. Catalog and orders

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `describe_schema` | Describes the sales tables without exposing other companies' rows | [ ] | [ ] | [ ] |
| `find_products` | Finds products by name; an empty search returns an empty list, not an error | [ ] | [ ] | [ ] |
| `create_order` | Creates a small order after a confirmation; a repeated submit does not duplicate it | [ ] | [ ] | [ ] |
| `list_orders` | Returns a page of orders with **orders widget** (claude.ai/Desktop); text fallback in ChatGPT | [ ] | [ ] | [ ] |
| `get_order` | Returns the order just created, with line items | [ ] | [ ] | [ ] |
| `open_order_form` | Opens the **order form widget**; in a text-only host it explains the fields instead | [ ] | [ ] | [ ] |
| `get_sales_summary` | Returns monthly totals and renders the **sales widget** | [ ] | [ ] | [ ] |

## 4. Drafts

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `add_to_draft` | Adds a line to the draft; a second call adds another line | [ ] | [ ] | [ ] |
| `view_draft` | Shows the current draft and its revision | [ ] | [ ] | [ ] |
| `submit_draft` | Submits once; a stale revision is refused without duplicating the order | [ ] | [ ] | [ ] |
| `clear_draft` | Clears the draft; `view_draft` then shows it empty | [ ] | [ ] | [ ] |

## 5. Bulk imports

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `bulk_import_orders` | Queues a small CSV and returns an import ID | [ ] | [ ] | [ ] |
| `get_import_status` | Polls to a finished state with per-row results | [ ] | [ ] | [ ] |

## 6. Reports and tasks

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `start_sales_report` | Starts the Workflow and returns a run ID; the **task widget** shows progress | [ ] | [ ] | [ ] |
| `get_report_status` | Polls the same run to `complete`; the task widget updates | [ ] | [ ] | [ ] |
| `approve_report` | Publishes a completed report; a second approval is refused | [ ] | [ ] | [ ] |
| `generate_sales_report` | Builds the report summary; totals match `get_sales_summary` | [ ] | [ ] | [ ] |

## 7. Events

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `list_recent_events` | Lists recent events for this company only | [ ] | [ ] | [ ] |

## 8. Retrieval and answers

| Tool | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `answer_business_question` | Answers with a citation, or abstains when the passages do not cover it | [ ] | [ ] | [ ] |
| `search_sales_policy` | Returns passages with document and line, never another company's policy | [ ] | [ ] | [ ] |
| `add_policy_document` | Adds a policy, then `search_sales_policy` finds it | [ ] | [ ] | [ ] |
| `compare_designs` | Compares two product designs with a recommendation | [ ] | [ ] | [ ] |

## 9. Widgets

| Widget | What to check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| `ui://stockroom/orders.html` | Renders the order list, respects the light/dark theme, paginates | [ ] | [ ] | [ ] |
| `ui://stockroom/order.html` | Renders the order form; Create order asks for confirmation | [ ] | [ ] | [ ] |
| `ui://stockroom/sales.html` | Renders the sales chart from `get_sales_summary` | [ ] | [ ] | [ ] |
| `ui://stockroom/task.html` | Renders report progress and updates after a poll | [ ] | [ ] | [ ] |

In a client where a widget does not render, the tool must still answer with text. Write that down: it is a compatibility result, not a bug in the server, and it is the reason each host gets its own pass.

## 10. Same server, every host

- [ ] All three clients use the same production URL and the same company.
- [ ] Nothing private (a token, another company's data, a customer's address) is visible in any screenshot.
- [ ] Any difference between clients is written down here or in `NOTES.md` with the tool name.
