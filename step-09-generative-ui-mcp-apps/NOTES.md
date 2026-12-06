Live MCP URL: https://learn-mcp-step-09.humema-israr09.workers.dev/mcp

# Step 09 · Stockroom MCP Apps

Step 09 has its own Worker, D1 sign-in database, KV namespace, two persistent Neon branches and two cache-disabled Hyperdrive configurations. The authenticated Worker registers three self-contained React resources using standard MCP Apps metadata. Data and writes still use the same tenant-resolved server tools. The client supplies order inputs, while the Worker derives company membership from OAuth and enforces PostgreSQL row-level security.

| Request | Tool and widget |
| --- | --- |
| Show my three latest orders | `list_orders` and the orders table |
| Chart monthly revenue | `get_sales_summary` and the revenue chart |
| Open a form to enter an order | `open_order_form`, with a confirmed `create_order` callback |

Run `npm ci`, `npm run typecheck` and `npm test` in this folder. The pre-scripts build the widgets. To retest the authenticated resources locally, apply D1 migrations, start the local Worker with `npm run dev`, then run `npm run test:oauth`. Each independent HTML bundle is about 894 kB raw and 219 kB compressed; each imports dependencies at build time and makes no third-party resource requests from the iframe.

## Verification

- TypeScript and 19 Workers tests passed. OAuth and all three authenticated HTML resource registrations passed on both the local Worker and the live server.
- Sales isolation verified that an empty company could neither see another company's orders and chart groups nor create orders using its customer and product IDs. The dedicated database routing test verified independent settings and RLS without a company predicate.
- In the inherited bge-m3 evaluation, the correct cited rule appeared in the top three for 10/10 answerable questions and the server abstained on 2/2 unrelated ones.
- In [Claude web](https://claude.ai/chat/312f1737-0399-4dc2-83cc-8e17a1a7f783), the table, chart, and form all rendered. The form created synthetic order 366 for 30.00. See `claude.png` and `claude-order.png`.
- In [ChatGPT](https://chatgpt.com/c/6b153bed-5358-83ee-b2bf-89505708e8d0), the table rendered the actual rows including order 366. The chart rendered when requested separately. In the [form test](https://chatgpt.com/c/6b153d8c-1360-83ee-b196-380b1ede89d0), the valid callback created order 367 for 60.00 after refreshing the plugin tool schema. See `chatgpt.png` and `chatgpt-order.png`.
- For an unknown product ID, ChatGPT surfaced an uncertain callback outcome. The form warned against automatic retry. **Continue in chat** passed the draft and asked chat to check for an existing order before seeking confirmation. The same sales tool rejects foreign or unknown catalog IDs.
- Both web clients rendered using the standard MCP Apps bridge. The widgets apply host theme variables with light and dark fallbacks. Claude Desktop and a manual dark-mode check were not part of this recorded pass.

## Reflection draft for learner review

- I learned how one MCP server can use standard resources to display different React widgets in Claude and ChatGPT.
- The hardest part was testing the order button across hosts. I compared the form results, refreshed the tool schema and checked that the fallback never retries a write automatically.
- Next I want to learn how to make reusable MCP skills available only to the right company.
