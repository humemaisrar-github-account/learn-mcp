https://learn-mcp-step-18.humemaisrarali.workers.dev/mcp

## Environments and release

- **Production:** Worker `learn-mcp-step-18` at the URL above, with its own D1, KV namespace, Hyperdrive configs, queue, Workflow (`learn-mcp-step-18-sales-report`), Durable Objects and the Neon production branch.
- **Staging:** the `env.staging` block, deployed as `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.humemaisrarali.workers.dev/mcp`). Both endpoints answer HTTP 401 without a token, which is what I expect from the auth layer.
- **Development:** local `wrangler dev` against Neon branch `step-18`.
- Each environment has its own `BETTER_AUTH_SECRET`, set with `wrangler secret put` for that environment (and in the git-ignored local `.dev.vars`). Nothing secret is committed; `.dev.vars.example` holds placeholders only.
- I practised the release flow in `RELEASE.md`: `wrangler versions upload`, then `wrangler versions deploy`, then `wrangler rollback` to the earlier good version `4e732d0e-e8a7-4cb2-bd9c-9f149c8a8e83` to see that recovery works.
- CI is `.github/workflows/step-18-deploy.yml`. Run [48117667590](https://github.com/humemaisrar-github-account/learn-mcp/actions/runs/48117667590) was green: a `pgvector/pgvector:pg17` service, a second enterprise cluster on 5433, owner roles, migrations and all 11 integration suites. The staging deploy, staging eval and production deploy jobs are gated on repository secrets; they skip with a notice until `CLOUDFLARE_API_TOKEN` (and, for the eval, `ANTHROPIC_API_KEY`) are added.
- Free-plan headroom after this step: Hyperdrive 9/10 configs, Neon 9/10 branches, D1 5/10 databases, Queues 8/10.

## Cross-client test plan on production

The plan itself is in `TEST-PLAN.md`. The two screenshots show it run against the production Worker, not staging:

- **Claude (claude.ai):** connector "Stockroom Step 18" added with OAuth (CIMD), signed in and chose my Personal company, then asked for the sales summary. The reply called `get_sales_summary` (the tool is named in the connector tag) and rendered the "Sales by group" widget with real monthly data. `claude.png`.
- **ChatGPT (custom MCP server):** added through **Plugins → Add → Add custom MCP server**, OAuth to the same company. "Show me the sales summary by month with the sales chart." showed "Opened Stockroom Step 18" and the same widget with the same numbers. `chatgpt.png`.
- claude.ai's Free plan allows one custom connector, so I removed the old Step 17 connector first; the production connector is the one still installed.
- The production company has real rows because I seeded it from the demo company with `scripts/seed.ts`: 365 flat sales rows, 24 customers, 19 products, 3 categories, 365 orders and 374 order items, all copied under the tenant context of that company.
- The Claude chat also keeps an earlier attempt from before that seeding, when the chart came back empty and Claude explained the company had no products or orders; after seeding, the retried answer corrects itself with the 365 orders and 93,166 total. That is why the chat screenshots show both the empty attempt and the corrected one.

### Evidence in this folder

| File | What it shows |
| --- | --- |
| `claude.png` | `get_sales_summary` answer with the "Sales by group" widget in claude.ai |
| `screenshots/claude-chat-01.png` … `-10.png` | The whole Claude conversation top to bottom: the request, the permission question, the tool runs, the empty-chart explanation, the retried answer with the widget, and the final analysis |
| `chatgpt.png` | The "Sales by group" widget in the ChatGPT connector |
| `screenshots/chatgpt-chat-01.png` … `-08.png` | The whole ChatGPT conversation top to bottom: the question, "Opened Stockroom Step 18", the widget, the month table, key insights and the tool-execution details |

## Checks I ran

```text
npm run typecheck              clean
npm test                       passed in the Workers runtime
npx wrangler deploy            production deployed
npx wrangler deploy --env staging
                               staging deployed
npx wrangler versions upload / versions deploy / rollback
                               practised, rollback restored the earlier version
```

Practice: 1 C, 2 A, 3 B, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 A

## Trade-offs

- The server lives on `workers.dev` rather than a custom domain. That is free and works today, but a custom domain gives a stable, branded hostname and its own TLS; when I move, every connector URL and the token audience must change together.
- The CI deploy and eval jobs are written but skip until repository secrets exist. I chose not to create a Cloudflare API token just for the bootcamp; adding `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `ANTHROPIC_API_KEY` turns them on with no workflow change.
- I did not run the paid `npm run evals` because I have no Claude API credits. Following the zero-cost workflow, `scripts/evals.ts` stays in the deliverable and the manual pass in claude.ai and ChatGPT is the evidence instead.
- The free plan leaves one Hyperdrive config and one Neon branch free, so another environment (or a large enterprise tenant) needs cleanup first. `docs/costs-and-cleanup.md` lists what to remove.
- Seed data is copied from the demo company, which is right for a bootcamp. A real client's production rows would arrive through imports or its own system.

## Project defence

Project defence link pending.

## Reflection

What I learned: what "production" actually means for a connector: a separate Worker with its own secrets and data, a staging copy to break first, and a rollback that I proved works instead of hoping for one.

What was hard: getting the two clients to show the same widget from the same deployed server. claude.ai's Free plan only allows one custom connector, and ChatGPT's add-server flow hid the option I needed; once both connected to the same company, the matching numbers in both chats made it clear the server, not the client, was the source of truth.

What I will learn next on my own: how to run a real canary release, sending a small slice of traffic to a new version and watching the logs decide whether to promote it or roll it back.
