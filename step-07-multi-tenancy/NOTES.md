[Live Step 07 MCP endpoint](https://learn-mcp-step-07.humema-israr09.workers.dev/mcp)

# Step 07 evidence

- Claude reconnected to the shared Personal company. It read order 365 and verified the administrator's saved settings of PKR, fiscal start month 7 and threshold 7000. [Claude test chat](https://claude.ai/chat/363f9585-3b36-42e8-8f1c-9265e350f00d)
- ChatGPT connected as a member of the dedicated Enterprise test company. It listed zero orders, received the same-company not-found message for shared order 365, and received a 403-style response for the attempted settings update. [ChatGPT test chat](https://chatgpt.com/c/6b147ffc-1888-83ee-afdd-57777e16b43b)
- The client screenshots are `claude.png` and `chatgpt.png`. After capturing them, a deployed OAuth regression verified that two overlapping authorizations using the same browser cookie produced tokens for two independent companies. See [TENANCY.md](TENANCY.md) for the database checks and fix.

## Reflection draft

- I learned how the same Stockroom tools can use a shared or dedicated database based on the company selected when connecting.
- The hardest part was verifying the company and role across clients. I checked the saved settings as an administrator and tried the same update as a member.
- Next I want to learn how tenant-scoped retrieval can cite relevant sources while keeping companies' documents apart.
