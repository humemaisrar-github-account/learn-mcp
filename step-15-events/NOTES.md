https://learn-mcp-step-15.humemaisrarali7.workers.dev/mcp

## Events

`order.created` and `sales.threshold_reached` are recorded in Postgres in the same transaction as the order. Polling and `list_recent_events` read those committed rows. The webhook consumer receives the tenant envelope through the queue, loads the event with tenant scope, and rechecks the recipient's current membership before delivery.

Subscriptions live in one Durable Object per company. That lets a company-wide alert reach its subscriptions without searching every user's object. The object holds all subscriptions for that company, so the server derives its name from the verified company and checks membership before delivery. The monthly threshold marker lives in Postgres so concurrent orders can claim the threshold only once.

Example flow: create a test order and confirm `order.created` with its order ID. In a test company whose configured monthly threshold falls between the totals before and after the order, verify `sales.threshold_reached`, then use the event's month to start a sales report or open the sales widget.

## Verification

- Local TypeScript typecheck and 75 Workers tests passed, including subscription isolation and expiration.
- Both Step 15 Neon branches applied the draft receipt and event dispatch migrations. After earlier connection timeouts, the Neon integration passed with the shared connector. It verified both event types, threshold deduplication, queue replay after a failed send, cross-company isolation, signed webhook delivery and rejection of a removed subscriber.
- Wrangler confirmed the Step 15 deployment and its queue and scheduled triggers. Step 15 D1 had no pending migrations. With the Better Auth secret configured, the unsigned MCP endpoint returned HTTP 401 and OAuth protected resource metadata returned HTTP 200.
- A synthetic account completed live sign-up, company selection, consent and PKCE. Its OAuth token loaded the protected tool list and read all three widget resources. A live `list_recent_events` call returned the expected empty list for a new test company.
- The [MCP client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no Events support for Claude web or Desktop and webhook support for ChatGPT. The implementation advertises poll and webhook and provides `list_recent_events`. The two chat tests below exercised the fallback tool. The signed webhook was verified separately in the integration test.
- [Claude live test](https://claude.ai/chat/b99c421c-e876-4246-b77f-5a4e073a19ec) created one order with two units of a synthetic product in the Step 15 Personal test company. [ChatGPT live test](https://chatgpt.com/c/6b17247a-d780-83ec-9480-7b86aa3555e6) read the same two events without making any writes.
- Both tools returned `order.created` (`eef64ea1-6864-4e2c-8262-d8cb4dbfdf1b`, order 1, USD 120.00) and `sales.threshold_reached` (`d15835f8-22f5-4124-a3ba-bdc53ca08986`, December 2026, USD 120.00 against a USD 100 threshold).
- A scheduled Worker relays committed events to the queue once a minute. It marks each batch only after the queue accepts it. A failed send leaves the rows pending for the next run. Delivery is at least once, and receivers can deduplicate by event ID.
- Client evidence: `claude.png` and `chatgpt.png` show both events from the live run with their matching IDs. `claude-2.png` shows the original demo-order prompt and Step 15 connector use. `chatgpt-2.png` shows the original read-only prompt, tool name and first returned event.

[Watch the Step 15 project defence (1:53)](https://drive.google.com/file/d/1ul062nnETE_QKZdRAinDlWCwRtFX-I8M/view)

## Reflection

- I learned why the order and its event need to be saved together. If the queue is down, the event is still there for the Worker to pick up later.
- The hardest part was figuring out whether Claude and ChatGPT were showing the same events. Seeing the event IDs match made it click for me, and the Neon test showed that a different company couldn't read them.
- Next, I'd like to learn how to spot failed deliveries and decide when an event should open a widget or start a report.
