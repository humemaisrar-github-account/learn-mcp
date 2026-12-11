[Live Step 07 MCP endpoint](https://learn-mcp-step-07.tikhumitok.workers.dev/mcp)

On 10 December 2026, the [Claude redeploy test](https://claude.ai/chat/db6c86e4-530b-45b6-ba59-6369c58d70e9) signed in to the redeployed endpoint. `list_orders` returned an empty list and a null cursor for the selected Personal company. See `claude-redeploy.jpg`.

On 11 December 2026, Step 07 was redeployed to [its new MCP endpoint](https://learn-mcp-step-07.tikhumitok.workers.dev/mcp) on a Cloudflare Free account. It has its own D1 and KV and separate Hyperdrive configurations for the existing shared and dedicated Neon branches. A synthetic signup passed OAuth company selection, consent, PKCE and authenticated tool discovery. All 16 Worker tests passed.

The signed-in synthetic company was assigned to the dedicated enterprise binding. Both clients successfully called `get_company_settings` and `list_orders` against the new endpoint. Settings were unset and the company had no orders. [Claude prompt and result](claude-enterprise-restore.png) · [ChatGPT prompt](chatgpt-enterprise-prompt.jpg) · [ChatGPT result](chatgpt-enterprise-restore.png) · [Claude test chat](https://claude.ai/chat/4e790d8e-04d2-4ebf-b0d8-110193c7c471) · [ChatGPT test chat](https://chatgpt.com/c/6b1bf191-611c-83ee-aa63-3debc39fd011)

On 8 December 2026, Step 07 moved to a Cloudflare Free account with new dedicated D1 and KV bindings and separate Hyperdrive configurations for the existing shared and enterprise Neon branches. OAuth passed and a signed-in `list_orders` call returned the fixture order from a new shared-tier test company. The same order ID was refused when requested from a second test company. The dedicated Neon connector passed a direct read-only connection check.

The [ChatGPT redeploy test](https://chatgpt.com/c/6b183473-b13c-83ee-a2d9-8b268c4bad10) connected a separate fresh shared-tier test company and successfully returned an empty order list and a null cursor. See `chatgpt-redeploy.jpg`.

# Step 07 evidence

- Claude reconnected to the shared Personal company. It read order 365 and verified the administrator's saved settings of PKR, fiscal start month 7 and threshold 7000. [Claude test chat](https://claude.ai/chat/363f9585-3b36-42e8-8f1c-9265e350f00d)
- ChatGPT connected as a member of the dedicated Enterprise test company. It listed zero orders, received the same-company not-found message for shared order 365, and received a 403-style response for the attempted settings update. [ChatGPT test chat](https://chatgpt.com/c/6b147ffc-1888-83ee-afdd-57777e16b43b)
- A second synthetic user signed in as the Enterprise company owner in Claude, updated that company's test settings to USD, fiscal start month 1 and threshold 9100, and read them back. The shared company's order 365 was refused. See `claude-enterprise.png`. [Enterprise owner test chat](https://claude.ai/chat/e95c9007-d56d-4c6b-a6a9-f7f29c9ea001)
- The enterprise member's ChatGPT session subsequently read the same enterprise settings and again could not see order 365. See `chatgpt-enterprise-settings.png`.
- In a separate ChatGPT connection, the second synthetic user's shared Personal company returned its own order 365 in both the list and lookup tools. This account differed from the enterprise member account that was refused access to order 365. See `chatgpt-shared.png`. [Shared account test chat](https://chatgpt.com/c/6b148620-6d7c-83e8-ba1f-909eb7423d5f)
- The client screenshots are `claude.png` and `chatgpt.png`. After capturing them, a deployed OAuth regression verified that two overlapping authorizations using the same browser cookie produced tokens for two independent companies. See [TENANCY.md](TENANCY.md) for the database checks and fix.

## Reflection

- I learned how the same Stockroom tools can use a shared or dedicated database based on the company selected when connecting.
- The hardest part was verifying the company and role across clients. I checked the saved settings as an administrator and tried the same update as a member.
- Next I want to learn how tenant-scoped retrieval can cite relevant sources while keeping companies' documents apart.
