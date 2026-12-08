https://learn-mcp-step-02.humema-israr09.workers.dev/mcp

# Step 02 tool design

Run `npm ci`, `npm run typecheck`, and `npm test` from this folder. Use `npm run dev` to run the Worker and connect MCP Inspector over Streamable HTTP at `http://localhost:8787/mcp`. Local Wrangler uses the emulated `NOTES` namespace. To deploy this step in a different Cloudflare account, create a namespace with `npx wrangler kv namespace create learn-mcp-step-02-notes`, set its ID in `wrangler.jsonc`, and run `npm run deploy`. Use synthetic data in this unauthenticated step.

The Worker creates an MCP server for each request. KV stores notes outside the Worker, so later requests and other Worker instances can read them. Deletes and new notes can take time to become visible in other regions.

Hosts can use the read-only and destructive hints to decide how to display tools or ask for confirmation. Their approval behavior is controlled by the client.

## Tool design comparison

`src/bad-tool-example.ts` contains an unregistered tool named `do`. The name, optional inputs `a` and `b`, and missing description give the model little information about when to call it or which arguments to use. `create_note` names the action, explains what it saves, requires a bounded title and body, and returns a note ID for later calls. Those details make the intended tool selection and argument mapping testable.

## Client test prompts

Use a synthetic note and keep its returned ID for the sequence.

| Prompt | Expected call |
| --- | --- |
| Save a note titled “Warehouse cutoff” with the text “Friday shipments close at 3 pm.” | `create_note` |
| Show me the saved note titles and IDs without opening them. | `list_notes` |
| Read the full Warehouse cutoff note using the ID we just found. | `get_note` |
| Permanently delete that Warehouse cutoff test note using its ID. | `delete_note` |
| Try reading that same note again using the same ID. Tell me what the server returned. | `get_note` with a recoverable missing-note error once KV reflects the deletion |

## Verification

- Typecheck and the deployment dry run passed.
- Four Workers runtime tests passed. They verify tool discovery and annotations, the note lifecycle across requests, cursor pagination, and rejected input.
- MCP Inspector listed all four tools over the local Worker’s Streamable HTTP endpoint.
- On 2 December 2026, the public Worker listed all four tools and passed a synthetic note lifecycle test. The test created, listed, read and deleted its own note, rejected a malformed ID, and confirmed that the deleted note returned `note_not_found`.
- ChatGPT selected `list_notes` from a request to show titles and IDs. It also used `create_note`, `list_notes`, and `get_note` in sequence on a synthetic note. After one-time approval it used `delete_note`, then `get_note` reported that the ID no longer existed. `chatgpt.png` shows the initial interaction. `chatgpt-list-notes.jpg` shows the saved title and ID, and `chatgpt-get-note.jpg` shows the full note body with the same ID. Both captures are from the [original live chat](https://chatgpt.com/c/6b104546-deec-83ee-aefe-71d58113020b).
- Claude selected all four tools on a disposable note. Its first run exposed that the displayed text omitted the note ID. The updated Worker includes IDs and pagination cursors in text and returns the body when reading a note. Typecheck and all four Workers tests passed after the fix. On the updated deployment Claude listed and retrieved the test note, deleted it with one-time approval, and confirmed it could no longer read the ID. The live list tool call is captured in `claude.png`.

## Reflection

- I got hands-on experience getting started with an MCP app, setting up a Cloudflare Worker with KV, and deploying the notes tools.
- Getting the same flow to work in both clients was tricky. Claude's first response left out the note ID, so we added it to the text and tested again. It made me happy to see the actual results in both ChatGPT and Claude.
- Next, I want to learn how MCP resources and prompts work and try them myself.
