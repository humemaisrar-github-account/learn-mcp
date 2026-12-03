[Live Step 05 MCP endpoint](https://learn-mcp-step-05.humema-israr09.workers.dev/mcp)

# Stockroom Step 05 sales database

D1 holds sign-in and organization membership. Postgres holds the sales data. An authenticated MCP request gets its company from the verified sign-in context. The business tools accept predefined questions and pass the company as a SQL parameter.

## From spreadsheet to 3NF

- The spreadsheet repeats customer details, and some cells contain multiple products. Use `SELECT customer_id, array_agg(DISTINCT city) FROM staging.flat_sales GROUP BY customer_id HAVING count(DISTINCT city) > 1` to reveal the update anomaly. Without a sale there is nowhere to insert a new customer, and deleting a customer's last sale loses their details.
- The 1NF view expands each product into a separate order line with atomic values. The 2NF migration separates header facts that depend on the order from line facts that depend on the whole order-line key.
- The 3NF tables separate customer and product facts from orders. Customer city is stored once per company and customer. The line's unit price deliberately stays with the sale because it records the amount charged at that time.

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : appears_in
    CATEGORIES ||--o{ PRODUCTS : groups
```

Every primary and foreign key includes `org_id`. An order or line cannot reference another company's records. The fixed queries filter by the authenticated company.

## Run the sales database

1. Use a dedicated Neon branch and save its connection string as `DATABASE_URL` in the ignored `.dev.vars` file.
2. Run `npm run db:migrate` from this folder. Each migration is recorded with a checksum.
3. Run `npm run db:seed -- YOUR_COMPANY_ID` with the ID of the company created through sign-in. The seed copies both spreadsheet and normalized demo rows and can be repeated.

## ChatGPT verification

The connected Stockroom Step 05 plugin explained the five sales tables with `describe_schema` and returned 31 orders for January 2025 and 365 orders across all twelve months with `answer_business_question`. The test used a synthetic company seeded with demo sales. [Test chat](https://chatgpt.com/c/6b11d861-0f5c-83ee-90fb-98b9313578fb)

## Claude verification

Claude called the same two tools against the synthetic company and matched the ChatGPT results. The first attempt surfaced only the tool summaries. The Worker was updated to return the results in both MCP text content and structured content, and the deployed retest showed all five tables and both order counts. [Test chat](https://claude.ai/chat/5a383565-4d66-4357-813d-d746bacdf352)

## Reflection draft

- I learned how to move a sales spreadsheet into separate Postgres tables and use a remote MCP server to answer business questions from them.
- The hardest part was connecting the deployed Worker to Neon and verifying the OAuth flow. I got past it by testing the migration, sign-in, company selection and tool calls separately.
- Next I want to learn how Postgres row-level security can enforce company isolation in the database itself.
