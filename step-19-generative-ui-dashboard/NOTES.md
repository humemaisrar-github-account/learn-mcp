https://learn-mcp-step-19.humemaisrarali.workers.dev/mcp

Step 19 turns the sales server into an intent-driven dashboard: the KPI tool and its card widget, the chart and table widgets, the New order form, the report task widget and the shared `monthly-sales-review` skill are all live on the Worker above. I ran the 20-prompt eval from `evals/prompts.json` by hand in claude.ai and ChatGPT, because I have no Claude API credits. The full results, with first-pass and final columns, are in `evals/RESULTS.md`.

## Environments and release

- **Routing follow-up:** Worker version `694a5bc8-74d0-4994-9c8a-401f99ed4918` is live. TypeScript and all 97 Workers tests passed. With refreshed tools, ChatGPT rendered December 2025 for the original last-month prompt. Claude rendered Q4 2025 KPI cards when the prompt named Stockroom. The bare quarter prompt still asked which company. See `evals/RESULTS.md` for the chats and screenshots.

- **Worker:** `learn-mcp-step-19`, deployed with `npx wrangler deploy`. The final version is `b03feb94-9dde-4ce6-9240-966a658a2fd7`, after the SQL fix and the tool-description change below.
- **Own resources:** D1 sign-in database, KV namespace, Hyperdrive config (query caching off), queue with its dead-letter queue, Workflow `learn-mcp-step-19-sales-report`, Durable Objects, and Neon branch `step-19` copied from the step 18 branch. Nothing is shared with an earlier step.
- **Enterprise binding in this step:** `ENTERPRISE_SALES_DB` points to the same Hyperdrive config as `SALES_DB` (`c4bb9970…`), because the Neon project had 10 of 10 branches and there was no slot for a `step-19-enterprise` branch. In step 19 a dedicated-tier company is therefore routed to the `step-19` branch, where forced row-level security still keeps each company's rows apart. The dashboard widgets do not depend on the tier. Step 20 brings back a separate `step-20-enterprise` branch with its own Hyperdrive config, and `npm run test:tenant-databases` there checks the physical routing.
- **Capacity on the Free plan:** Hyperdrive 7 of 10, Neon branches 10 of 10, D1 databases 6 of 10, queues 10 of 10. The next step needs cleanups or an upgrade; the note is in `docs/costs-and-cleanup.md`.
- **Secrets:** `BETTER_AUTH_SECRET` and the rest live in the deployed secret store (set in my own terminal) and in the git-ignored `.dev.vars` locally. `.dev.vars.example` holds placeholders only; no secret, token or connection string is committed.
- **Data:** the Personal company on branch `step-19` was seeded with `scripts/seed.ts` under its tenant context: 365 sales rows, 24 customers, 19 products, 3 categories, 365 orders and 374 order items, covering January to December 2025.

## Bug found and fixed

The KPI query in `src/kpis.ts` used a CTE named `window`, which Postgres reserves, so `get_sales_kpis` failed. I renamed it `period_window`, deployed, and confirmed the KPI cards rendered. In the same deploy I narrowed `answer_business_question` and strengthened `get_sales_kpis` after the first eval pass showed the plain-answer tool stealing whole-period questions.

## Cross-client test

- A fresh Claude chat in the Stockroom Step 19 Dashboard project passed the unchanged prompt “How are we doing this quarter?” using `get_sales_kpis` and the Q4 2025 KPI cards. The project supplies the company context for “we.” See `evals/RESULTS.md` for the exact chat and screenshot.

- On 11 December 2026 PKT, Codex reran the outstanding prompts in fresh chats. ChatGPT rendered Q4 KPI cards on the quarterly retry. Claude still chose a text answer, and the ChatGPT month retry displayed November instead of the expected December. The two scalar answers matched the seeded data; the visible trace did not confirm their exact tool arguments. Chat links and outcomes are in `evals/RESULTS.md`.
- `npm run test:sales-isolation` passed against the Step 19 Neon connector with the restricted database role. For month, quarter and year, the seeded company received six KPI cards, and a separate empty tenant received no cards, dates or comparison period.

The plan is the 20 prompts in `evals/prompts.json`, run as separate messages in both clients against the same deployed server and the same company. Summary; the detail is in `evals/RESULTS.md`:

- **claude.ai (Sonnet 5.5 Medium):** 17 of 20 exact on the first pass; two context-answer misses were fixed by the description change and pass in a fresh chat. The final result is 19 of 20, with prompt 1 still choosing the text tool over the KPI screen. KPI cards for "key numbers" and the "Sales by group" chart for the monthly chart are the two different widgets in `claude.png` and `screenshots/claude-chat-02.png`, `-03.png`.
- **ChatGPT (GPT-6.2 Medium):** 16 of 20 exact, 1 partial (the KPI cards for prompt 2 used the previous month instead of the latest) and 3 misses (prompts 1, 15 and 16, where ChatGPT chose a different tool or answered from context). Its series shows the monthly chart, the recent orders table, the interactive order form, the report task widget, `compare_designs` and the `search_sales_policy` abstention, with "Opened Stockroom Step 19" visible.
- Both clients compose tool calls differently, so a few routing differences remain; none of them returns wrong data, and every expected widget rendered somewhere in both clients.

### Evidence in this folder

| File | What it shows |
| --- | --- |
| `claude.png` | Claude, KPI cards for December 2025 (revenue 8,209.00, +12.8%) |
| `screenshots/claude-chat-01.png` … `-03.png` | The fresh-chat retest: the connector chooser, the KPI cards, the month chart |
| `screenshots/claude-turn-02.png` … `-20.png` | The rest of the Claude conversation turn by turn: charts, orders tables, order 12, the order form, the report task widget, the schema, the design comparison and the policy abstention |
| `chatgpt.png` | ChatGPT, all six KPI cards for November 2025 |
| `screenshots/chatgpt-chat-01.png` … `-08.png` | The ChatGPT conversation at its key turns: chart, KPI cards, month chart, orders table, order form, report task widget, design comparison, policy abstention |
| `screenshots/chatgpt-turn-01.png`, `-02.png` | Extra shots of the chart and KPI widget tops with the "Opened Stockroom Step 19" line |

## Checks I ran

```text
npm run typecheck                  clean
npm test                           17 files, 97 tests passed in the Workers runtime
scripts/check-architecture.sh      5 rules, 35 files, clean
npx wrangler deploy                learn-mcp-step-19 deployed (b03feb94-…)
GET /mcp without a token           401
```

Practice: not recorded yet (15 scenario questions; mark them before opening the key).

## Trade-offs

- The server lives on `workers.dev` rather than a custom domain; a custom domain would mean changing every connector URL and the token audience together.
- The Free-plan quotas are nearly used (Neon branches 10 of 10, queues 10 of 10), so the capstone needs a cleanup or an upgrade first.
- I did not run the paid `npm run evals`. `scripts/evals.ts` stays in the deliverable and the manual pass in both clients is the evidence, which is also the only way to see the widgets.
- The widgets are taller than the chat area above the composer, so a single screenshot cannot always show a whole widget; the values were checked across the neighbouring shots.
- Seed data is copied from the demo company, which is right for a bootcamp. A real client's rows would arrive through imports.

## Reflection

What I learned: generative UI is chosen by the model, so the tool descriptions and the skill are as much part of the product as the widgets; a screen that never appears is a description problem first, not a code problem.

What was hard: getting both clients to choose the same screen for the same intent. Claude answered whole-period questions in text until I narrowed the plain-answer tool, and ChatGPT still prefers its own tool for a few prompts; keeping the first-pass column honest and re-running failures in fresh chats was the only way to see what really changed.

What I will learn next on my own: how to design a small automated eval that scores tool choice per intent, so a description change is tested in minutes instead of by scrolling two long chats.
