https://learn-mcp-step-10.humema-israr09.workers.dev/mcp

# Step 10 notes: Skills over MCP

## What this step adds

A shared `monthly-sales-review` skill and a per-company `company-playbook` skill, served through the Skills over MCP extension (`skills/list`, `skills/get`, `resources/read`). The company skill is rendered from the caller's own row in `sales.company_playbook` inside the tenant transaction, and an admin-only `update_company_playbook` tool writes those fields as plain data with the table's CHECK limits. Every skill result is returned with `cacheScope: "private"`, and the company skill's digest changes whenever its playbook changes.

Infrastructure for this step: its own D1 `learn-mcp-step-10-auth`, KV cache namespace `learn-mcp-step-10-cache` (binding `COMPANY_CACHE`), Neon branches `step-10` (shared project) and `step-10` (enterprise project) copied from the step 09 branches, the dev branch migrated for local tests, two cache-disabled Hyperdrive configs (`learn-mcp-step-10-shared`, `learn-mcp-step-10-enterprise`), and the new migration `0009_company_playbook.sql`. Migration 0009 also revokes the owner's leftover `TRUNCATE` on the step 08 policy tables, which the RLS matrix now checks.

## What I verified

- `npm test`: 31 tests in 8 files pass in the Workers runtime (skills list/get/read, playbook rendering, cache hints, OAuth discovery, tenant routing, company members).
- `npm run test:rls`, `test:sales-isolation`, `test:tenant-databases`, `test:skills`, `test:query-scope`: pass against the Neon step-10 development branch with the `stockroom_step10_connector` login.
- `npm run test:oauth` against a local `wrangler dev` on port 8789: sign-up, personal company selection, consent, PKCE exchange and the protected MCP call all pass, and the three widgets stay self-contained.
- Public `https://learn-mcp-step-10.humema-israr09.workers.dev/mcp` returns `401` with `WWW-Authenticate: Bearer resource_metadata=...` when unauthenticated, and `/.well-known/oauth-protected-resource/mcp` returns `200`.
- Production end-to-end script with two separate OAuth company tokens: `tools/list` shows 19 tools including `update_company_playbook`; each company saved a different playbook; `skills/list` lists the shared skill plus its own `skill://company-playbook/SKILL.md`; `resources/read` returns only that company's text and never the other company's; the shared skill carries no company data; skill entries report `cacheScope: "private"`.
- Retrieval carried over from step 08 was re-embedded with real bge-m3 on Workers AI: `npm run embed` embedded 5 passages and 19 products per company, and `npm run eval:retrieval` found the cited rule in the top three for 10/10 answerable questions and abstained on 2/2 unrelated ones.
- **Claude (web, Free plan):** added the deployed server as the custom connector "Stockroom Step 10" (OAuth, CIMD `client.json` discovery, company selection → consent for the "Personal company" org). The plugin page lists all 19 tools under Interactive, Read-only and Write/delete. In a chat, Claude called `update_company_playbook` (sales_target 120000, product_terms "Stockroom sales assistant", sign_off "Thanks, Humema") and then `get_company_playbook`, and showed the identical saved values. The Free plan allows one custom connector, so the step 09 connector was removed and replaced by this one.
- **ChatGPT:** created the server as the personal plugin "Stockroom Step 10" (Plugins → Add → Add custom MCP server, OAuth), and its OAuth flow completed through the same company selection and consent pages for "Personal company". "Try in chat" attached the plugin, and ChatGPT called `update_company_playbook` then `get_company_playbook` and reported identical values.

## Client support status

Checked https://modelcontextprotocol.io/extensions/client-matrix on 6 December 2026, then tested the deployed server in both clients:

- **Claude (web and Desktop):** does not advertise the Skills extension yet (`io.modelcontextprotocol/skills`). The server's tools work over OAuth, including `get_company_playbook`; without extension support the client shows no `skills/list` / `skills/get` and no skill files.
- **ChatGPT:** lists Skills as **Partial**. The custom MCP server can be added through Plugins (no paid-plan wall on this account), and its tools run; no skills surface appeared in the plugin's chat, so the extension's skill files were not exercised there either.
- **MCP Inspector:** Skills **Partial** (it has a skill-verification command).

So the monthly-sales-review skill and the company playbook are visible in clients that implement the extension; in Claude and ChatGPT today the same procedure is reached through the tools themselves, and the playbook is read and written through `get_company_playbook` / `update_company_playbook`.

## Screenshots

- `claude.png`: the Claude chat after the round-trip, with the expanded "Used Stockroom Step 10 integration" panel showing the searched tools, `Update company playbook` and `Get company playbook` calls.
- `chatgpt.png`: the ChatGPT chat ("Update playbook fields") showing "Company playbook successfully updated and verified", the saved-field table from `get_company_playbook`, and the line that both `update_company_playbook` and `get_company_playbook` returned identical values.

## Project defence

Link to be added after the milestone recording (step 10 is a defence milestone): it works, one tool end to end, one tenant-isolation decision, one change I made.

## Reflection

What I learned: a skill is not a hidden prompt but a catalog the server builds per verified company, so the same URI can carry different bytes for different tenants and the digest is what makes approval honest.
What was hard and how I got past it: the RLS matrix failed on tables step 08 added after step 05's TRUNCATE sweep, and I fixed it in the new migration instead of patching the database by hand only; the free Neon plan's branch limit meant using the existing `dev` branch for local tests.
What I will learn next on my own: how a client negotiates one extension's capabilities and how an approval flow re-prompts when a skill's digest changes.
