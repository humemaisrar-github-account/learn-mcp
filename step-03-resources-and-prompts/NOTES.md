https://learn-mcp-step-03.humema-israr09.workers.dev/mcp

# Step 03 resources and prompts

The notes tools let the model search for IDs, read full notes and perform writes. The `note://{id}` resources expose note text for a host to attach as context. Keeping both read paths lets the app work with clients that only expose tools.

The user-selected `summarize_notes` prompt returns a set of instructions for listing and reading notes. Its optional tag is a topic hint for the model because Step 03 notes have no stored tag field. Hosts vary in whether they surface MCP prompts. Step 10 teaches skills that a compatible model can select when a task calls for the procedure.

The Cloudflare Agents handler serves tools, resources, and prompts. The upstream MCP SDK handler serves the subscription stream on the same endpoint because the Agents wrapper rejects a custom event bus. The bus retains only the latest invalidation in the isolate. Each open stream checks it every 250 ms and emits from its own request context. Concurrent changes can coalesce, and clients can refresh the KV-backed list after reconnecting or when another Worker handles the write.

Run `npm install`, `npm run typecheck`, and `npm test` from this folder. Start `npm run dev` and use MCP Inspector on `http://localhost:8787/mcp` to create a synthetic note, list resources, read its URI, and get `summarize_notes` with and without a tag.

The deployed Worker uses the dedicated `learn-mcp-step-03-notes` KV namespace. To deploy in another Cloudflare account, create a namespace with `npx wrangler kv namespace create learn-mcp-step-03-notes`, update its ID in `wrangler.jsonc`, then run `npm run deploy`.

Typecheck and seven Workers tests passed, including both subscription notifications. A public HTTPS test retrieved the tagged prompt, created a disposable note, found and read it as a resource, and deleted the test note.

## Claude + ChatGPT verification

The live client captures are `claude.png` and `chatgpt.png`.

Independently verified in MCP Inspector on the deployed endpoint. `inspector-prompt.png` shows the `summarize_notes` response with the shipping tag. `inspector-resource.png` shows the actual note text read by URI. The disposable note was deleted after capture.

A separate public subscription test received the acknowledgement, then timed out waiting for the create notification. The test did not establish whether both requests reached the same isolate.

- Claude Free connected and called list_notes. The chat exposed the notes tools and reported that the resource picker and summarize_notes prompt were unavailable.
- In the verified ChatGPT web test, the Stockroom Step 03 plugin connected and called `list_notes`. The chat reported that its MCP resource picker and `summarize_notes` prompt were unavailable. The Inspector screenshots cover both features separately.

## Watch the notification locally

Start Wrangler, then run the first command in PowerShell. Wait for `notifications/subscriptions/acknowledged` before running the second in another PowerShell window.

```powershell
'{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}' |
  curl.exe -sSN http://localhost:8787/mcp -H "Accept: application/json, text/event-stream" -H "Content-Type: application/json" -H "Mcp-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" --data-binary "@-"
```

```powershell
'{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Subscription test","body":"Synthetic note."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}' |
  curl.exe -sS http://localhost:8787/mcp -H "Accept: application/json, text/event-stream" -H "Content-Type: application/json" -H "Mcp-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" --data-binary "@-"
```

Look for `notifications/resources/list_changed` in the first window. Use the returned ID to delete the synthetic note when done.

## Reflection

- I learned how the three MCP primitives (tools, resources, prompts) differ and when to use each: tools for actions the model performs, resources for data the user attaches, and prompts for reusable message templates.
- Getting subscription notifications to work reliably required understanding Cloudflare's isolate model; live delivery remains an area to explore further.
- Next: Step 04 adds authorization (Better Auth + D1), which will require understanding how each user's company context flows through tool calls.
