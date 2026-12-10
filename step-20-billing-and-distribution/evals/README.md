# Evals: 20 prompts for the intent-driven dashboard

An eval is a realistic prompt plus the tool (and arguments and widget) a good
assistant should choose. The prompts in `prompts.json` cover each dashboard
intent: KPI cards, the sales chart, the orders table, one order, the order form,
a sales report, the named business questions, the schema, the design comparison
and policy search. They do not test whether the database has the right rows;
they test whether the model, reading your tool names, descriptions and the
monthly-sales-review skill, chooses the right screen.

Run them after any change to a tool name, description, schema or set of tools.
A test can pass while an eval fails: the code works, but the model stops
choosing the tool, or chooses the right tool and the wrong widget.

## What is in the folder

| File | What it is |
| --- | --- |
| `prompts.json` | The 20 prompts: `id`, `prompt`, `kind` (`read` or `write`), `expectedTool`, `expectedArgs` (a subset) and `widget` (`ui://...` for tools that render one, otherwise `null`) |
| `results.md` | The automated run's table (written by `npm run evals`) |
| `results.json` | The same results as data, for scripts |
| `RESULTS.md` | The manual pass in claude.ai (or Claude Desktop) and ChatGPT: first-pass and final results, and what changed |

## The automated run

`npm run evals` has two parts:

1. **Choice-only.** It reads `tools/list` from the server over MCP, sends every
   prompt to the Claude API with those tool definitions, and checks which tool
   and arguments the model chose. Nothing runs on the server, so write tools
   are safe here. It also checks that the chosen tool carries the expected
   widget in its `_meta.ui.resourceUri`.
2. **MCP connector.** It attaches the server to a Messages API request through
   the MCP connector, so the API really calls the read-only tools and returns
   `mcp_tool_use` blocks. Write tools are excluded: the connector would run
   them. Widgets are not returned by the connector, so they are only checked in
   part 1 and in the manual pass.

Prepare these values (in `.dev.vars` locally, or in your shell):

| Variable | Meaning |
| --- | --- |
| `ANTHROPIC_API_KEY` | A Claude API key with a little credit. Each run costs a few cents |
| `EVALS_MCP_URL` | The deployed server's MCP URL (defaults to this step's Worker) |
| `EVALS_MCP_TOKEN` | An OAuth access token for the server, if it requires sign-in |
| `EVALS_MODEL` | Optional model ID (defaults to `claude-sonnet-4-6`) |

To get an access token, run `npx @modelcontextprotocol/inspector`, connect to
the `/mcp` URL with Streamable HTTP, finish the OAuth flow, and copy the
`access_token`. The token is a secret: keep it out of git and out of the
results.

Then:

```bash
npm run evals
```

It writes `results.md` and `results.json` and exits non-zero if any prompt
fails. Read the failures as a description problem first: a prompt that picks a
neighbouring tool usually means two tool descriptions overlap.

## The manual pass (required)

Every release also needs a manual pass in **claude.ai (or Claude Desktop)** and
in **ChatGPT**, because the clients compose tool calls differently and only
they render widgets.

1. Connect the server in the client and sign in to a company.
2. Send each prompt from `prompts.json` as its own message, in a fresh chat if
   the client keeps history.
3. Record, per prompt and per client: did the model call the expected tool,
   with the expected arguments, and render the expected widget? Record the
   **first pass** as it happened, then fix tool descriptions and re-run the
   failures to get the **final** result. Keep both columns.
4. Write the results in `RESULTS.md`, with the date, the server URL and the
   client versions.

Do not paste real customer data into a chat to make an eval pass. The seeded
demo company is enough.

## If you have no Claude API credits

Follow [The Quratulain Zero-Cost AI Workflow](../../docs/quratulain-zero-cost-ai-workflow.md):
keep the `npm run evals` script (it is part of the deliverable), skip the paid
run, and do the complete manual pass instead: all 20 prompts in both clients,
with first-pass and final results in `RESULTS.md`. Say why in `NOTES.md`. The
manual pass is the stronger evidence anyway, because it also shows the widgets.
