# Step 00 readiness check

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | 24.22.1 in the workspace test shell. The default system version is 24.18.0. |
| npm | 12.0.2 |
| Git | 2.52.0.windows.1 |
| Wrangler | 4.169.1 |

## Readiness results

Codex ran the machine checks and worked through the examples below. These results record the assisted walkthrough.

| Check | Passed? | What I read |
| --- | --- | --- |
| Git and GitHub | Fork and local clone confirmed in GitHub Desktop. Reviewed the Step 00 notes diff and verified that the initial notes commit included only `NOTES.md`. | Step 00 instructions |
| Terminal | Verified in Codex. The required Node 24.22.1 runs from a local, Git-ignored installation. `STOCKROOM_ENV` is scoped to the terminal process, so an independently opened terminal did not see it. | Step 00 instructions |
| Reading TypeScript | Walked through in Codex. A quantity of 2.5 fails integer validation before the network call. `await fetch` waits for the response. A valid input followed by HTTP 404 returns `{ ok: false, message: "Stock service answered 404" }`. | Step 00 example |
| HTTP, JSON and APIs | Verified in Codex. The GitHub API answered HTTP 200 with `application/json; charset=utf-8` and `default_branch: "main"`. A missing public repo would give 404. A Bearer header carries an access token. | Step 00 instructions |
| SQL basics | Verified in an in-memory SQLite database. The query returned one row, `Karachi Foods | 500`. The join matches the foreign key `orders.customer_id` to `customers.id`, and the filter removes the order for 50 before grouping. | Step 00 example |
| Keeping secrets safe | Git confirmed that `.dev.vars` is ignored. Use it locally, use `wrangler secret put NEON_URL` for the deployed Worker, and rotate any key exposed in a public fork. | Step 00 instructions and `.gitignore` |
| Working with Claude in a Claude project | Tested with the Claude Desktop Code fallback. The web project has plan-first and no-commit instructions and includes selected files from the public fork. The local `MCP readiness exercise plan` session showed the `learn-mcp` folder and its permission mode. Claude proposed a plan and asked before reading the skill file. After read-only approval, Claude read `SKILL.md`. I also selected `/build-mcp-server` from the native picker. Claude identified remote Streamable HTTP both times. This check exercised approval in the conversation. It did not trigger a native shell permission dialog or change any files. | Step 00 instructions and checked-in server skill |

## Reflection

- I got hands-on practice with the seven readiness checks: Git, terminal, TypeScript reading, HTTP/JSON, SQL, secrets and Claude project setup.
- I used Codex for the local checks while setting up Claude Desktop. I found the bundled skill in the Code tab's command picker and saw Claude wait for approval before reading it.
- Next, I want to learn how to set up a full Claude project with skills and permissions for the actual step work.
