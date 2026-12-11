# Release checklist

Use this for every production release. Read it before the first one, then
follow it top to bottom. It lives in the repo so the team reviews changes to it
like any other file.

## Environments

| | Development | Staging | Production |
| --- | --- | --- | --- |
| What runs | `npm run dev` on your laptop | Worker `learn-mcp-step-21-staging` | Worker `learn-mcp-step-21` |
| `/mcp` URL | `http://localhost:8787/mcp` | `https://learn-mcp-step-21-staging.humemaisrarali.workers.dev/mcp` | `https://learn-mcp-step-21.humemaisrarali.workers.dev/mcp` |
| Neon project | `stockroom-inventory` (local Hyperdrive connection string) | `stockroom-inventory` | `stockroom-inventory` |
| D1 database | local Miniflare | `learn-mcp-step-21-auth` | `learn-mcp-step-21-auth-prod` |
| Hyperdrive | local connection string | `learn-mcp-step-21` config | `learn-mcp-step-21` config |
| Durable Objects | local Miniflare | `InventoryState` in staging | `InventoryState` in production |
| Secrets | `.dev.vars` | Worker secrets | Worker secrets |

**On the free plan, staging and production share the production Neon database
and the one Hyperdrive config; the D1 sign-in databases are separate.** Each
environment has its own `BETTER_AUTH_SECRET`, and Better Auth stores its JWT
signing key encrypted with that secret, so a single shared D1 database makes the
second environment fail token exchange with HTTP 500. Staging is therefore a
code and configuration rehearsal: it proves the new build, the OAuth discovery
URLs and the widget bundle, but a schema migration runs once, against the shared
database. Treat every staging test that writes as a production test. A paid
account, or deleting an older step's config, lifts the Hyperdrive/Neon limit;
until then, this is the honest free-plan trade-off.

## Versioning and changelog

1. The version lives in `package.json` (currently `1.0.0`). A breaking
   tool-schema change bumps `MAJOR`, a new tool or widget bumps `MINOR`, a fix
   bumps `PATCH`.
2. Add the release to `CHANGELOG.md` under a dated heading before you deploy.
3. In GitHub Desktop, tag the commit that releases it (`v1.0.0`, then
   `v1.0.1`, …) and push the tag. The step tag `step-21-done` marks the
   bootcamp milestone; the version tag marks the software release.

## Before every release

- [ ] CI on `main` is green: typecheck, 33 unit tests, the architecture check,
      and the isolation and injection suite against a real Postgres.
- [ ] `CHANGELOG.md` names what changed, in the user's terms.
- [ ] Staging deployed with `npm run deploy:staging` and its two OAuth
      discovery URLs answer `200`.
- [ ] The 25-prompt eval in `evals/prompts.json` was run by hand in claude.ai,
      Claude Desktop and ChatGPT (no paid API key), with the pass rate recorded
      in `NOTES.md`.
- [ ] The change was tested in all three clients with a realistic prompt.
- [ ] No secret, connection string or `.dev.vars` is in the diff.

## Deploying

Staging, from this folder:

```bash
npm run deploy:staging
```

Production, after staging is accepted:

```bash
npm run deploy
```

Both commands build the widgets first (`predeploy`), bundle the Worker with the
Cloudflare Vite plugin, and deploy with the Cloudflare CLI (`cf`). The Worker
name and `BETTER_AUTH_URL` come from `cloudflare.config.ts`, which switches on
`--mode staging`.

The first production deploy is by hand because the Worker secrets do not exist
yet. Set them once, each in your own terminal, and paste the value at the
prompt:

```bash
npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-21
npx cf workers secrets update CONFIRMATION_SECRET --worker learn-mcp-step-21
```

Then apply the D1 auth migrations to the remote database (the same files as
local), and keep the Neon owner URL in the git-ignored `.env.migrations` for
`npm run db:migrate` and `npm run db:seed`.

CI (`.github/workflows/step-21-capstone.yml`) runs the tests on every push. Its
deploy jobs run only when these repository secrets exist (Settings → Secrets
and variables → Actions):

| Secret | Used for |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Deploys; scope it to this account's Workers, D1, Hyperdrive and Durable Objects |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account |

The workflow skips the deploy with a notice when the token is absent; that is
the zero-cost path. Without the secrets, releasing by hand with the two
commands above is the supported route.

## Gradual rollout

For a risky change, upload a version before sending it to everyone:

```bash
npx cf workers versions create
npx cf workers deployments create --worker learn-mcp-step-21 \
  --versions '[{"version_id":"<new-version-id>","percentage":10}]'
```

List versions with `npx cf workers versions list` and raise the percentage once
the logs and traces look normal.

## Rollback

Fastest safe response to a bad release: deploy the last good version to 100% of
traffic.

```bash
npx cf workers versions list
npx cf workers deployments create --worker learn-mcp-step-21 \
  --versions '[{"version_id":"<last-good-version-id>","percentage":100}]'
```

(In the dashboard: Workers → `learn-mcp-step-21` → Deployments → choose the
last good version → Rollback.)

A rollback restores code, not data. If the release included a Neon migration,
check whether the old code still reads the new schema before you roll back; if
it does not, roll forward with a fix instead. Never edit production by hand.

## After every release

Watch for at least 30 minutes:

- [ ] Workers Logs: no new error signatures; tool-call lines carry the company
      and a trace id, never a token.
- [ ] Traces: tool-call durations are in their usual range.
- [ ] Requests and errors per minute: no spike after the deploy.
- [ ] Claude and ChatGPT still connect, and one read-only tool and one widget
      answer in each.
- [ ] `list_audit_log` shows the smoke-test calls for the right company.

If any of these turns red, roll back first and diagnose second.
