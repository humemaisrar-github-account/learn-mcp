# Step 17 — Testing and Observability

Live `/mcp` URL: https://learn-mcp-step-17.humemaisrarali7.workers.dev/mcp

## What this step adds

- **Tests in the Workers runtime** with Vitest and `@cloudflare/vitest-plugin`: the unit and
  integration suites now cover the tenant transaction, RLS, sales isolation, skills, imports,
  import authority, report publishing and summary, events isolation and the security audit.
- **Architecture as the control** (`ARCHITECTURE.md`): the server's boundaries written down as
  five rules, enforced by `scripts/check-architecture.sh`, which CI runs on every push.
- **Observability** (`OBSERVABILITY.md`): one structured JSON log line per tool call with
  `trace_id` but no arguments or results, custom spans (`mcp.tool`, `db.transaction`,
  queue and workflow sends) in `wrangler.jsonc`, and the existing `sales.audit_log` table for
  durable evidence.
- **Evals**: `evals/prompts.json` with 30 realistic prompts, one per tool, each with the
  expected tool, arguments and widget, plus the `npm run evals` script that checks tool choice
  through the Claude API and the read-only tools through the MCP connector.
- **CI**: `.github/workflows/step-17-testing.yml` runs typecheck, the test suite and the
  architecture check, then migrates the fixture database and runs all ten integration scripts
  against a `pgvector/pgvector:pg17` service container.

## Checks I ran locally

```text
npm run typecheck              clean (wrangler types && tsc)
npm test                       16 files, 89 tests passed
bash scripts/check-architecture.sh
                               architecture check passed: 5 rules, 34 source files.
```

To prove the architecture check fails when a boundary is crossed, I briefly imported `pg`
outside the tenant module in `src/company-settings.ts` and ran the check. It printed the text
saved in `evidence/architecture-check-failure.txt`:

```text
architecture violation [R1 pg driver import]: /c/Users/WIN 11 PRO/learn-mcp/step-17-testing-and-observability/src/company-settings.ts:1:import pg from "pg";
architecture check failed.
```

I removed the import and the check passed again.

## Evals: the zero-cost path

I have no Claude API credits, so I did not run the paid `npm run evals`. Following
[The Quratulain Zero-Cost AI Workflow](../../docs/quratulain-zero-cost-ai-workflow.md), the
script stays in the deliverable and the stronger evidence, the complete manual pass in both
clients, replaces the automated run. The full per-prompt table is in `evals/RESULTS.md`.

### Claude (claude.ai web, Sonnet, connector "Stockroom Step 17", OAuth, synthetic test company)

- First pass: **28/30**. Both misses were client behaviour, not description problems:
  prompt 3 (`answer_business_question`) answered from the chart already on screen instead of
  calling the tool, and prompt 21 (`approve_report`) skipped the tool because the run ID it was
  given did not exist in a fresh chat.
- Retried both in fresh single-turn chats: both then called the expected tool, and prompt 21
  got a clean "run not found" refusal instead of a fabricated answer.
- Final: **30/30**. No tool name, description or schema changed between passes.
- Writes and confirmation-gated tools were exercised for real (orders, policy, playbook,
  settings, invitation, removal refusals); widgets rendered for `get_sales_summary`,
  `list_orders` and the report tools.

### ChatGPT (custom MCP server, ChatGPT 6.2)

- Connector "Stockroom Step 17" added through **Settings → Plugins → Browse
  directory → Add → Add custom MCP server**, OAuth signed in to the same synthetic
  company.
- First pass: **29/30**. The one miss was prompt 6 (`create_order`): ChatGPT
  restated the order and asked "Shall I create this order?" without calling a
  tool. On "Yes, create it." it called `create_order` (after the client's own
  "Allow once" prompt) and created order 369.
- Final: **30/30**. The write prompts showed the server's typed confirmations
  (CLEAR DRAFT, SUBMIT DRAFT, SAVE POLICY, IMPORT ORDERS, SAVE SETTINGS, INVITE
  MEMBER, REMOVE MEMBER); the not-found report and import ids were refused
  cleanly instead of invented.
- Client differences: ChatGPT hides tool names in its "Worked for" summary, so
  tool choice is evidenced by the correct data and the confirmation text, and it
  rendered the widget for the sales and task apps but used a table for the orders
  list.

## Evidence in this folder

| File | What it shows |
| --- | --- |
| `claude.png` | `get_sales_summary` answer with the "Sales by month" widget in Claude |
| `screenshots/claude-chat-01.png` … `-05.png` | The sales-chart conversation, top to bottom |
| `screenshots/claude-report-chat-01.png` … `-07.png` | The report conversation: start, status retry, approval, final `published` status |
| `chatgpt.png` | `get_sales_summary` chart in the ChatGPT connector |
| `screenshots/chatgpt-chat-01.png` … `-05.png` | The ChatGPT sales-chart chat (question, widget, month rows), order 369, and the REMOVE MEMBER confirmation |
| `evals/chatgpt-pass.jsonl` | The 30 ChatGPT chats captured as accessibility text, one record per prompt |
| `trace.png` | A Cloudflare trace of `mcp.tool get_sales_summary` → `db.transaction` → `connect` (248 ms total) |
| `evidence/architecture-check-failure.txt` | The deliberate R1 failure printed by the architecture check |
| `ci.png` | Run #4 for `b93612c`: typecheck, unit tests, architecture check and 11 integration suites green against two separate database clusters |

## Trade-offs

- Logging every tool call with `head_sampling_rate: 1` keeps every request for debugging and
  costs more on a high-traffic Worker. Lower the rate when volume grows.
- Logs carry a `trace_id` and the redacted error type but never arguments or results, so a
  failed call can be timed and traced but not replayed from logs alone.
- The architecture check is a shell script over import lines, not a full dependency graph: it
  catches the boundaries listed in `ARCHITECTURE.md`, and a new boundary only counts once a
  rule is added.
- The manual eval pass is slower than the script and cannot run in CI, but it is the only way
  to see which widget the client actually renders.

## Reflection

What I learned: why a passing test suite and a passing eval are different evidence, and how a
trace turns "it felt slow" into "the 172 ms was spent waiting for the database connection".

What was hard: reading the Cloudflare trace view, where the rows are virtualized inside a small
scroll area, and getting a clean screenshot of the report flow when the first approval expired
and had to be retried with a fresh sealed confirmation.

What I will learn next on my own: how to keep an eval set honest as tools change, so that a
prompt that starts passing because a description was tuned is distinguishable from one that
passes because the model got better.
