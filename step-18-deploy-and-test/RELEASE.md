# Release checklist

Use this for every production release. Read it before the first one, then follow it top to bottom. It lives in the repo so the team reviews changes to it like any other file.

## Environments

| | Development | Staging | Production |
| --- | --- | --- | --- |
| What runs | `npm run dev` on your laptop | Worker `learn-mcp-step-18-staging` | Worker `learn-mcp-step-18` |
| `/mcp` URL | `http://localhost:8787/mcp` | `https://learn-mcp-step-18-staging.humemaisrarali7.workers.dev/mcp` | `https://learn-mcp-step-18.humemaisrarali.workers.dev/mcp` |
| Neon branch | `step-18` | `step-18-staging` | `step-18-production` |
| Enterprise branch | `step-18-enterprise` | `step-18-enterprise-staging` | `step-18-enterprise-production` |
| D1 database | local Miniflare | `learn-mcp-step-18-auth-staging` | `learn-mcp-step-18-auth` |
| KV namespace | local Miniflare | `learn-mcp-step-18-staging-cache` | `learn-mcp-step-18-cache` |
| Hyperdrive | local connection strings | `learn-mcp-step-18-staging-shared`, `…-staging-enterprise` | `learn-mcp-step-18-shared`, `…-enterprise` |
| Queues | simulated locally | `learn-mcp-step-18-staging-order-imports` (+ DLQ), `…-staging-events` (+ DLQ) | `learn-mcp-step-18-order-imports` (+ DLQ), `…-events` (+ DLQ) |
| Workflow | simulated locally | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Secrets | `.dev.vars` | Wrangler secrets | Wrangler secrets |

No environment shares a database, cache, queue or secret with another. A change that needs a shared resource is not a release; it is a design change.

## Versioning and changelog

1. The version lives in `package.json`. Use `MAJOR.MINOR.PATCH`: a breaking tool-schema change bumps `MAJOR`, a new tool or widget bumps `MINOR`, a fix bumps `PATCH`.
2. Add the release to `CHANGELOG.md` under a dated heading before you deploy.
3. In GitHub Desktop, tag the commit that releases it (`v1.0.0`, then `v1.0.1`, …) and push the tag. The step tag `step-18-done` marks the bootcamp milestone; the version tag marks the software release.

## Before every release

- [ ] The step 18 CI run on `main` is green: typecheck, 89 unit tests, the architecture check and all eleven integration suites.
- [ ] The cross-tenant suite passes against **staging**, not only locally: `npm run test:rls`, `test:tenant-databases`, `test:query-scope`, `test:sales-isolation`, `test:skills`, `test:imports`, `test:import-authority`, `test:report-publish`, `test:report-summary`, `test:events-isolation`, `test:security-audit`.
- [ ] Staging ran the automated eval (`npm run evals` with `EVALS_MCP_URL` set to staging) and the pass rate did not drop. With no paid API key, do the same pass by hand in Claude and record the result in `NOTES.md`.
- [ ] `CHANGELOG.md` names what changed, in the user's terms.
- [ ] The change was tested in claude.ai, Claude Desktop and ChatGPT with `TEST-PLAN.md`.
- [ ] No secret, connection string or `.dev.vars` is in the diff.

## Deploying

Staging deploys when the CI tests pass on `main`, or by hand:

```bash
npm run deploy:staging
```

Production CI requires a successful staging deployment and automated staging eval before approval:

1. In GitHub, open the workflow run and approve the `production` environment. Configure that environment once (Settings → Environments → `production`) with yourself as a required reviewer.
2. The workflow deploys with `npx wrangler deploy`, then checks the two OAuth discovery URLs are still `200`.

For the zero-cost path, record the manual staging eval and complete the release checklist above before deploying production by hand:

```bash
npm run deploy          # production (the default environment)
```

CI needs these repository secrets (Settings → Secrets and variables → Actions):

| Secret | Used for |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Wrangler deploys; scope it to this account's Workers, D1, KV, Queues and Hyperdrive |
| `CLOUDFLARE_ACCOUNT_ID` | The production Cloudflare account |
| `CLOUDFLARE_STAGING_API_TOKEN` | Deploy token scoped to the staging Cloudflare account specified in `env.staging.account_id` |
| `ANTHROPIC_API_KEY` | Required for automated staging eval and CI promotion |
| `EVALS_MCP_TOKEN` | Required for the eval client to call the authenticated staging server |

A token in GitHub Actions is not a personal admin key. Create a scoped token for this repository, store it only as a secret, rotate it, and revoke it if the repo is ever public in a way you did not intend.

## Gradual rollout

For a risky change, do not send it to everyone at once:

```bash
npx wrangler versions upload
npx wrangler versions deploy
```

Wrangler lists the uploaded version; choose it at a small percentage first (for example 10), watch the metrics for a release window, then raise it to 100. `wrangler versions list` shows what is live and at what percentage. Gradual deploys are how you learn from a small share of real clients before everyone gets the change.

## Rollback

Fastest safe response to a bad release:

```bash
npx wrangler rollback <version-id>
```

That sends the previous version to 100% of traffic in one step. (In the dashboard: Workers → `learn-mcp-step-18` → Deployments → choose the last good version → Rollback.) Then fix the bug through the normal pipeline; do not hand-edit production.

Practice rollback (done for this step on 8 December 2026): deployed twice, rolled back to the first version with `wrangler rollback 4e732d0e-e8a7-4cb2-bd9c-9f149c8a8e83`, and confirmed the discovery URL still returned `200` afterwards. The live version ID after the rollback was the older one.

A rollback restores code, not data. If the release included a migration, check whether the old code still reads the new schema before you roll back; if it does not, roll forward with a fix instead.

## After every release

Watch for at least 30 minutes, an hour for a risky change:

- [ ] Workers Logs: no new error signatures; tool-call logs carry `requestId` and the company, never a token.
- [ ] Traces: tool-call durations are in their usual range; a slow tool shows which step slowed.
- [ ] Requests and errors per minute: no spike after the deploy.
- [ ] Queue depth and dead-letter queues: no growth in either environment.
- [ ] Workflow runs finish; no stuck `running` runs.
- [ ] Claude and ChatGPT still connect, and one read-only tool answers in each.

If any of these turns red, roll back first and diagnose second. The decision is time-sensitive; the diagnosis is not.

## Keeping environments apart

- Migrations run per branch: `npm run db:migrate:all` for development, and the same script against each environment's owner URL (kept in the git-ignored `.env.migrations`).
- D1 auth schema changes go to both databases in the same release (`wrangler d1 execute <db> --remote --file=migrations/0001_auth.sql`, then the next files in order).
- A secret is set per environment: `npx wrangler secret put BETTER_AUTH_SECRET --env staging` and again without `--env` for production. Never reuse a production secret in staging.
