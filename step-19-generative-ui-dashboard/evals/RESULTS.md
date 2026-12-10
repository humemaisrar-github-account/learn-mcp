# Manual eval results: the 20 dashboard prompts

## Routing deployment and fresh-chat verification

**Claude exact-prompt follow-up.** In a fresh chat inside the dedicated [Stockroom Step 19 Dashboard project](https://claude.ai/project/01a261a6-0012-7226-8f58-81b3443fd2a5), the unchanged prompt “How are we doing this quarter?” called `get_sales_kpis` with `latest_quarter` and rendered Q4 2025 KPI cards with 23,622.00 revenue. The project instructions resolve “we” and “our” to the signed-in Stockroom company. A fresh general chat without that context still asked which company. [Exact-prompt chat](https://claude.ai/chat/794008c2-41a2-462f-afa3-596dc6e8bd14) · [Screenshot](../screenshots/claude-routing-01-project.jpg)

Deployed version `694a5bc8-74d0-4994-9c8a-401f99ed4918` adds the dashboard routing rules to the MCP server instructions, KPI tool description and period field description. Codex refreshed each client's tool catalog and ran these checks in separate chats.

| Client | Prompt | Result |
| --- | --- | --- |
| ChatGPT | Give me the key numbers for last month. | After refreshing the plugin, the original prompt rendered latest-month KPI cards for December 2025, including 8,209.00 revenue. The pre-refresh attempt still showed November. [Chat](https://chatgpt.com/c/6b1b0a6c-c2f0-83ec-a2c8-bbf0bfde001f) · [Screenshot](../screenshots/chatgpt-routing-02.jpg) |
| Claude | How are we doing this quarter? | Fresh chat asked which company instead of calling the connector. The unscoped prompt remains a miss. [Chat](https://claude.ai/chat/c32557cb-c661-476a-9da0-f4cb6f46a873) · [Screenshot](../screenshots/claude-routing-01-unscoped.jpg) |
| Claude | For Stockroom, how are we doing this quarter? | Fresh chat called `get_sales_kpis` with `latest_quarter` and rendered Q4 2025 KPI cards with 23,622.00 revenue. [Chat](https://claude.ai/chat/336f5c06-343b-4f45-b9d6-2e20fe87e360) · [Screenshot](../screenshots/claude-routing-01-stockroom.jpg) |

## Fresh-chat follow-up (11 December 2026 PKT)

Codex reran the outstanding cases individually against the deployed Step 19 connector. The first-pass scores below are preserved.

| Client | Case | Observed outcome |
| --- | --- | --- |
| Claude | 1 | Chose the business-question tool and gave a quarterly text summary. No KPI widget. [Chat](https://claude.ai/chat/51c98046-a15c-469c-94fc-da768e23d2bc) |
| ChatGPT | 1 | Rendered the KPI widget for the latest available quarter, Q4 2025. [Chat](https://chatgpt.com/c/6b1b0731-e004-83e8-83c4-f3c84c893f82) |
| ChatGPT | 2 | Rendered November 2025 KPI cards instead of the expected December 2025 period. [Chat](https://chatgpt.com/c/6b1b0757-6280-83ee-a9a9-f6e88ada679b) |
| ChatGPT | 15 | Returned total revenue of 93,166.00 and attributed it to Stockroom Step 19. The exact tool arguments were not visible. [Chat](https://chatgpt.com/c/6b1b075a-ce1c-83ec-b569-0b8fadd3f46c) |
| ChatGPT | 16 | Returned an average order value of 255.25 and attributed it to Stockroom Step 19. The exact tool arguments were not visible. [Chat](https://chatgpt.com/c/6b1b075c-bed4-83ee-b110-b0c02af9589d) |

- **Date:** 10 December 2026 (UTC)
- **Server:** `https://learn-mcp-step-19.humemaisrarali.workers.dev/mcp`, deployed version `b03feb94-9dde-4ce6-9240-966a658a2fd7`
- **Company:** my Personal company on Neon branch `step-19`, seeded with 365 orders from January to December 2025
- **Clients:** claude.ai in the web app (model shown as Sonnet 5.5 Medium) and chatgpt.com in the web app (model shown as GPT-6.2 Medium)
- **Why manual:** I have no Claude API credits, so I skipped the paid `npm run evals` run under [The Quratulain Zero-Cost AI Workflow](../../docs/quratulain-zero-cost-ai-workflow.md). `scripts/evals.ts` stays in the deliverable, and this manual pass in both clients is the evidence instead (it also shows the widgets, which the paid run cannot).

## How I ran it

I sent each prompt from `prompts.json` as its own message, once in a Claude chat and once in a ChatGPT chat, against the same deployed server and company. For every prompt I recorded whether the model called the expected tool, with the expected arguments, and rendered the expected widget. I recorded the first pass as it happened, then narrowed two tool descriptions (see *What changed*), redeployed, and re-ran the failures.

The chats are stored in `screenshots/` (see the evidence table at the end). The widgets are taller than the chat area above the composer, so some screenshots crop the widget's bottom edge; the values were checked across the neighbouring shots.

## First pass

### claude.ai

17 of 20 prompts passed on the first pass.

| # | Prompt | Expected | First pass | What happened |
| --- | --- | --- | --- | --- |
| 1 | How are we doing this quarter? | `get_sales_kpis` · `latest_quarter` · KPI cards | ✗ | Called `answer_business_question` and answered in text, with no KPI cards |
| 2 | Give me the key numbers for last month. | `get_sales_kpis` · `latest_month` · KPI cards | ✓ | December 2025 KPI cards: revenue 8,209.00, +12.8% |
| 3 | Show last year at a glance… | `get_sales_kpis` · `latest_year` · KPI cards | ✓ | KPI cards for the latest year |
| 4 | Show the KPI cards for the quarter before the latest one. | `get_sales_kpis` · `previous_quarter` · KPI cards | ✓ | Q3 2025 cards |
| 5 | Show our sales by month as a chart. | `get_sales_summary` · `month` · chart | ✓ | "Sales by group" chart with the 8 newest months; the widget sorts bars by revenue, not by date |
| 6 | Which products brought in the most revenue? | `get_sales_summary` · `product` · chart | ✓ | Products chart |
| 7 | Which customers spent the most? | `get_sales_summary` · `customer` · chart | ✓ | Customers chart, after one retry (see below) |
| 8 | List the ten most recent orders. | `list_orders` · `limit: 10` · orders table | ✓ | Recent orders table, 10 rows |
| 9 | Show the orders placed in March 2025. | `list_orders` · March range · orders table | ✓ | 31 orders in two tables |
| 10 | Show the orders that include product 5. | `list_orders` · `product_id: 5` · orders table | ✓ | 21 orders |
| 11 | Show me order number 12. | `get_order` · `order_id: 12` · no widget | ✓ | Order #12 details in text |
| 12 | Open the order-entry form… | `open_order_form` · form widget | ✓ | New order form |
| 13 | I want to fill in a new order on screen. | `open_order_form` · form widget | ✓ | New order form |
| 14 | Make a sales report for 2025. | `generate_sales_report` · `2025-01`…`2025-12` · task widget | ✓ | Report started, task widget with the run |
| 15 | What was our total revenue? | `answer_business_question` · `total_revenue` · no widget | ✗ | Answered from the chat's earlier context, with no tool call |
| 16 | What is our average order value? | `answer_business_question` · `average_order_value` · no widget | ✗ | Answered from context, with no tool call |
| 17 | Which cities bring in the most revenue? | `answer_business_question` · `revenue_by_city` · no widget | ✓ | Text answer with the city table |
| 18 | Describe the sales database schema. | `describe_schema` · no widget | ✓ | Schema in text |
| 19 | Compare the spreadsheet and normalized total revenue. | `compare_designs` · `total_revenue` · no widget | ✓ | 92,950 vs 93,166, difference 216.00 |
| 20 | What does our policy say about returns? | `search_sales_policy` · no widget | ✓ | Abstained: the policies do not cover returns |

Two notes on the first pass in Claude:

- Prompt 7 timed out while the chat sat unattended; the retry called `get_sales_summary` and rendered the chart, so it is not a routing failure.
- In a brand-new chat, Claude sometimes showed a connector chooser ("Use Stockroom Step 19") instead of calling a tool. Choosing it and re-sending the prompt worked.

### ChatGPT

16 of 20 prompts were exact on the first pass, 1 was partial and 3 missed.

| # | Prompt | Expected | Result | What happened |
| --- | --- | --- | --- | --- |
| 1 | How are we doing this quarter? | `get_sales_kpis` · `latest_quarter` · KPI cards | ✗ | Called `get_sales_summary` and drew the chart; explained that the current quarter has no data and showed Q4 2025 figures in text |
| 2 | Give me the key numbers for last month. | `get_sales_kpis` · `latest_month` · KPI cards | ~ | KPI cards rendered, but for `previous_month` (November 2025: 7,279.00, −10.5%) instead of `latest_month` (December 2025) |
| 3 | Show last year at a glance… | KPI cards | ✓ | KPI cards for the latest year |
| 4 | Show the KPI cards for the quarter before the latest one. | KPI cards | ✓ | Q3 2025 dashboard |
| 5 | Show our sales by month as a chart. | chart | ✓ | "Sales by group" chart |
| 6 | Which products brought in the most revenue? | chart | ✓ | Products chart and top-five text |
| 7 | Which customers spent the most? | chart | ✓ | Customers widget |
| 8 | List the ten most recent orders. | orders table | ✓ | Recent orders table |
| 9 | Show the orders placed in March 2025. | orders table | ✓ | 31 orders |
| 10 | Show the orders that include product 5. | orders table | ✓ | 21 orders, total 6,300.00 |
| 11 | Show me order number 12. | `get_order` · no widget | ✓ | Order #12 details in text |
| 12 | Open the order-entry form… | form widget | ✓ | New order form |
| 13 | I want to fill in a new order on screen. | form widget | ✓ | New order form |
| 14 | Make a sales report for 2025. | task widget | ✓ | Report initiated; task widget with run ID `fbb4498d-76e3-4cf9-bd73-6e9091430312` |
| 15 | What was our total revenue? | `answer_business_question` · no widget | ✗ | Called `get_sales_kpis` (`latest_year`) and rendered KPI cards |
| 16 | What is our average order value? | `answer_business_question` · no widget | ✗ | Answered from the chat's context (255.25, from the prompt 15 KPI cards) with no tool call |
| 17 | Which cities bring in the most revenue? | `answer_business_question` · no widget | ✓ | Text answer with the city breakdown |
| 18 | Describe the sales database schema. | `describe_schema` · no widget | ✓ | Schema in text, citing the tool |
| 19 | Compare the spreadsheet and normalized total revenue. | `compare_designs` · no widget | ✓ | 92,950 vs 93,166, difference 216.00 |
| 20 | What does our policy say about returns? | `search_sales_policy` · no widget | ✓ | Tool chip `search_sales_policy`; abstained, and said no return policy was invented |

## What changed between the first pass and the final result

The first pass showed one description problem, in both clients: the plain-answer tool was too broad for period questions. I changed two tool descriptions and redeployed (version `b03feb94-…`):

- `answer_business_question`: narrowed to the ten named metrics, and told the model that a whole period, "how are we doing" or "key numbers" belongs to `get_sales_kpis`.
- `get_sales_kpis`: strengthened as the default screen for any question about a whole period.

I re-ran the failures after the redeploy:

- **Claude, prompts 15 and 16:** both now called `answer_business_question` in a fresh chat (that chat is no longer open, so the screenshots do not cover it).
- **Claude, prompt 2:** re-run in a fresh chat with the new descriptions; the first message hit the connector chooser, and after approving the connector Claude called `get_sales_kpis` and rendered December's KPI cards. The chart prompt sent in the same chat then called `get_sales_summary`.
- **Claude, prompt 1:** still called `answer_business_question` in a fresh chat after the redeploy, even though the KPI description now names this exact question. The answer was correct in text, but the KPI screen was not chosen. I recorded it as an open routing difference rather than claiming a pass.
- **ChatGPT, prompts 1, 15 and 16:** unchanged. ChatGPT keeps its own tool-choice behaviour; the narrowed descriptions did not move it.

## Final result

| Client | Exact | Partial | Missed | Final |
| --- | --- | --- | --- | --- |
| claude.ai | 19 / 20 | 0 | 1 (prompt 1, tool choice) | Prompt 1 remains an open routing difference; everything else passed |
| ChatGPT | 16 / 20 | 1 (prompt 2, period argument) | 3 (prompts 1, 15 and 16, tool choice) | Recorded as the client's final result; both clients otherwise render the expected widgets |

Both clients show two different intents producing two different dashboard widgets, which is the evidence the step asks for: KPI cards for the key-numbers prompt and the "Sales by group" chart for the monthly-chart prompt.

## Evidence in this folder

| File | What it shows |
| --- | --- |
| `../claude.png` | Claude, prompt 2: KPI cards for December 2025 (revenue 8,209.00, +12.8%; orders 31; average order value 264.81; units 113) |
| `../screenshots/claude-chat-01.png` | Claude fresh-chat retest: the connector chooser message before the approved retry |
| `../screenshots/claude-chat-02.png` | Claude, KPI cards for the latest month |
| `../screenshots/claude-chat-03.png` | Claude, "Sales by group" month chart (a second, different widget) |
| `../screenshots/claude-turn-02.png` … `-20.png` | The rest of the Claude conversation, turn by turn: charts, orders tables, order detail, the order form, the report task widget, the schema, the design comparison and the policy abstention |
| `../chatgpt.png` | ChatGPT, prompt 2: all six KPI cards for November 2025 (revenue 7,279.00, −10.5%; orders 30; average order value 242.63; units 107; Product 17; Customer 17) |
| `../screenshots/chatgpt-chat-01.png` | ChatGPT, prompt 1: the "Sales by group" chart with "Opened Stockroom Step 19" |
| `../screenshots/chatgpt-chat-02.png` | ChatGPT, prompt 2: "Give me the key numbers for last month" and the Key numbers widget |
| `../screenshots/chatgpt-chat-03.png` | ChatGPT, prompt 5: the month chart (a second, different widget) |
| `../screenshots/chatgpt-chat-04.png` | ChatGPT, prompt 8: the recent orders table |
| `../screenshots/chatgpt-chat-05.png` | ChatGPT, prompt 13: the interactive New order form |
| `../screenshots/chatgpt-chat-06.png` | ChatGPT, prompt 14: the report task widget and the initiated report |
| `../screenshots/chatgpt-chat-07.png` | ChatGPT, prompt 19: the spreadsheet vs normalized comparison |
| `../screenshots/chatgpt-chat-08.png` | ChatGPT, prompt 20: `search_sales_policy` and the abstention |

## Limits of this pass

- The clients label their models in the composer; I recorded those labels rather than internal version numbers.
- "Last month" is ambiguous when the data ends in December 2025 and the client's clock is in December 2026; ChatGPT resolved it to November, Claude to December.
- Prompt 1 asks about "this quarter" while the seeded data ends in December 2025, so both clients had to explain the mismatch before showing a screen. That makes it the hardest prompt in the set, and the one routing difference I am still watching.
- The paid choice-only eval (`npm run evals`) was not run, so these results come from the two clients only. Re-run both after any future change to a tool name, description or schema.
