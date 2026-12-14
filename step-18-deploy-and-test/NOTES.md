https://learn-mcp-step-18.humemaisrarali.workers.dev/mcp

On 11 December 2026, staging passed a fresh synthetic OAuth run through sign-up, company selection, consent and PKCE. The authenticated MCP client listed the tools and verified all three self-contained widget resources. All 89 Worker tests passed outside the restricted Windows sandbox, where Miniflare initially reported D1 errors. Production returned Cloudflare HTTP 404 (error 1042) on `/mcp` and both OAuth discovery endpoints. The earlier production evidence below records the results before this outage.

On 12 December 2026 the production Worker was restored at its original URL. The four missing production queues were recreated and the old signing key was expired, so existing connectors had to sign in again. Both OAuth discovery endpoints return 200 and `/mcp` returns 401 without a token. A fresh synthetic OAuth account then completed sign-up, Personal company selection, consent and PKCE against production, listed the 22 tools, read all three self-contained widget resources and ran a signed-in `list_orders` call. In ChatGPT, the installed "Stockroom Step 18" connector answered "list two recent orders" with orders 365 and 364 (525.00 combined) and the orders widget, read-only; [chat](https://chatgpt.com/c/6b1c5c85-13a4-83e8-99f5-52e0f422b45a). claude.ai's Free plan allows one custom connector and Step 21 currently holds it, so the restored production server was verified there through the same synthetic OAuth flow rather than a second connector.

On 10 December 2026, the [Claude staging smoke test](https://claude.ai/chat/9502020f-5b6c-45ae-81b9-c38e200fb20d) completed OAuth and ran `list_orders` with limit 2 against staging. The Recent orders widget rendered with an empty list and a null cursor. This exercised sign-in, the tool call and the widget. See `claude-staging-smoke.jpg`.

## Environments and release

- **Production:** Worker `learn-mcp-step-18` at the URL above, with its own D1, KV namespace, Hyperdrive configs, queue, Workflow (`learn-mcp-step-18-sales-report`), Durable Objects and the Neon production branch.
- **Staging:** the `env.staging` block, deployed as `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.humemaisrarali7.workers.dev/mcp`). Staging moved to the second Free Cloudflare account on 9 December 2026 after its original Hyperdrive configs went missing. The replacement has its own D1, KV, two Hyperdrive configs, queues, Workflow and secrets, while retaining the existing staging Neon branches. The production endpoint is unchanged.
- **Development:** local `wrangler dev` against Neon branch `step-18`.
- Each environment has its own `BETTER_AUTH_SECRET`, set with `wrangler secret put` for that environment (and in the git-ignored local `.dev.vars`). Nothing secret is committed; `.dev.vars.example` holds placeholders only.
- I practised the release flow in `RELEASE.md`: `wrangler versions upload`, then `wrangler versions deploy`, then `wrangler rollback` to the earlier good version `4e732d0e-e8a7-4cb2-bd9c-9f149c8a8e83` to see that recovery works.
- CI is `.github/workflows/step-18-deploy.yml`. Run [48117667590](https://github.com/humemaisrar-github-account/learn-mcp/actions/runs/48117667590) passed typecheck, tests, architecture and all 11 integration suites. The staging deploy, staging eval and production deploy commands were skipped. The staging workflow now points to the restored URL and uses the separate `CLOUDFLARE_STAGING_API_TOKEN` secret when supplied.
- The CI gate now promotes production only after a successful staging deploy and a real automated staging eval, which needs both `ANTHROPIC_API_KEY` and `EVALS_MCP_TOKEN`; the eval results are saved as a workflow artifact. Without those secrets the workflow stops after the deployment steps and the zero-cost manual path in `RELEASE.md` applies.
- The [10 December GitHub Actions run](https://github.com/humemaisrar-github-account/learn-mcp/actions/runs/48596861655) passed typecheck, Workers Vitest, the architecture check and all 11 database integration suites. The free CI path also checks OAuth discovery on the existing staging Worker without a deploy token.
- After the staging redeploy, a synthetic OAuth account passed company selection, consent and PKCE. The authenticated MCP endpoint listed the tools and all three self-contained widgets, then `list_orders` returned an empty list for the empty company. The tenant-routing and sales-isolation integration suites passed against the existing staging Neon branches. A separate signed-in call to production returned an order.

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
- The CI deploy and eval commands require repository secrets. See `RELEASE.md` for the separate staging and production tokens and the eval credentials. The restored staging deployment and its checks were run manually.
- I did not run the paid `npm run evals` because I have no Claude API credits. Following the zero-cost workflow, `scripts/evals.ts` stays in the deliverable and the manual pass in claude.ai and ChatGPT is the evidence instead.
- Staging uses the final two Hyperdrive slots on the second Free Cloudflare account. Check capacity before adding another environment.
- Seed data is copied from the demo company, which is right for a bootcamp. A real client's production rows would arrive through imports or its own system.

## Project defence

[Watch the Step 18 project defence](https://drive.google.com/file/d/1Drdi0VjwYswSHVkPHSFpEpjO46ZRx3j5/view?usp=drivesdk)

## Reflection

What I learned: what "production" actually means for a connector: a separate Worker with its own secrets and data, a staging copy to break first, and a rollback that I proved works instead of hoping for one.

What was hard: getting the two clients to show the same widget from the same deployed server. claude.ai's Free plan only allows one custom connector, and ChatGPT's add-server flow hid the option I needed; once both connected to the same company, the matching numbers in both chats made it clear the server, not the client, was the source of truth.

What I will learn next on my own: how to run a real canary release, sending a small slice of traffic to a new version and watching the logs decide whether to promote it or roll it back.
