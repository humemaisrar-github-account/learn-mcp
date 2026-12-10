import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./tenant.ts";

const facts = `WITH facts AS (
  SELECT o.order_id, o.ordered_on, c.name AS customer, c.city, p.name AS product, p.category,
         i.quantity, i.quantity * i.unit_price AS amount
  FROM sales.orders o
  JOIN sales.customers c USING (org_id, customer_id)
  JOIN sales.order_items i USING (org_id, order_id)
  JOIN sales.products p USING (org_id, product_id)
  WHERE o.org_id = $1
)`;

const questions = {
  monthly_revenue: "SELECT to_char(ordered_on, 'YYYY-MM') label, sum(amount)::text value FROM facts GROUP BY 1 ORDER BY 1",
  top_products: "SELECT product label, sum(amount)::text value FROM facts GROUP BY product ORDER BY sum(amount) DESC, product LIMIT 10",
  top_customers: "SELECT customer label, sum(amount)::text value FROM facts GROUP BY customer ORDER BY sum(amount) DESC, customer LIMIT 10",
  revenue_by_city: "SELECT city label, sum(amount)::text value FROM facts GROUP BY city ORDER BY sum(amount) DESC, city LIMIT 25",
  revenue_by_category: "SELECT category label, sum(amount)::text value FROM facts GROUP BY category ORDER BY sum(amount) DESC, category LIMIT 25",
  units_by_product: "SELECT product label, sum(quantity)::text value FROM facts GROUP BY product ORDER BY sum(quantity) DESC, product LIMIT 25",
  monthly_order_count: "SELECT to_char(ordered_on, 'YYYY-MM') label, count(DISTINCT order_id)::text value FROM facts GROUP BY 1 ORDER BY 1",
  average_order_value: "SELECT 'Average order value' label, round(sum(amount)/nullif(count(DISTINCT order_id),0),2)::text value FROM facts",
  total_revenue: "SELECT 'Total revenue' label, coalesce(sum(amount),0)::text value FROM facts",
  orders_by_city: "SELECT city label, count(DISTINCT order_id)::text value FROM facts GROUP BY city ORDER BY count(DISTINCT order_id) DESC, city LIMIT 25",
};

const question = z.enum(Object.keys(questions) as [keyof typeof questions, ...(keyof typeof questions)[]]);
const metric = z.object({ label: z.string(), value: z.string().nullable() });
const metrics = z.array(metric);
const columns = z.array(z.object({ table_name: z.string(), column_name: z.string(), data_type: z.string() }));
const keys = z.array(z.object({ table_name: z.string(), definition: z.string() }));
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const comparisons = {
  customer_city_conflicts: {
    flat: `SELECT customer_id::text label, string_agg(DISTINCT city, ', ' ORDER BY city) value
      FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_id HAVING count(DISTINCT city) > 1 ORDER BY customer_id LIMIT 25`,
    normalized: `SELECT c.customer_id::text label, c.city value FROM sales.customers c
      WHERE c.org_id = $1 AND EXISTS (SELECT 1 FROM staging.flat_sales f
      WHERE f.org_id = c.org_id AND f.customer_id = c.customer_id GROUP BY f.customer_id HAVING count(DISTINCT f.city) > 1)
      ORDER BY c.customer_id LIMIT 25`,
    explanation: "The flat spreadsheet can repeat conflicting cities. The customer table stores one canonical city for each customer.",
  },
  total_revenue: {
    flat: `SELECT 'Total revenue' label, coalesce(sum((items->0->>'quantity')::integer * (items->0->>'unit_price')::numeric),0)::text value
      FROM staging.flat_sales WHERE org_id = $1`,
    normalized: `${facts} ${questions.total_revenue}`,
    explanation: "The spreadsheet calculation counts the first product in each cell. Normalized order items count each product line.",
  },
};

function result(summary: string, structuredContent: Record<string, unknown>) {
  // Some MCP clients expose only the text content to the model.
  return {
    content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(structuredContent)}` }],
    structuredContent,
  };
}

export function registerSalesTools(server: McpServer, orgId: string, connectionString: string | undefined) {
  async function read<T>(operation: Parameters<typeof forTenant<T>>[2]) {
    if (!connectionString) return { content: [{ type: "text" as const, text: "The sales database is not configured." }], isError: true };
    try {
      return await forTenant(connectionString, orgId, operation);
    } catch {
      return { content: [{ type: "text" as const, text: "The sales database could not answer the request. Try again shortly." }], isError: true };
    }
  }

  server.registerTool("describe_schema", {
    description: "Explain the Stockroom sales tables, columns and keys. Use for questions about database structure.",
    inputSchema: z.object({}).strict(), outputSchema: z.object({ columns, keys }), annotations: readOnly,
  }, () => read(async (client) => {
    const columnResult = await client.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = $1 ORDER BY table_name, ordinal_position`, ["sales"]);
    const keyResult = await client.query(`SELECT c.relname AS table_name, pg_get_constraintdef(k.oid) AS definition
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND k.contype IN ('p','u','f') ORDER BY c.relname, k.conname`, ["sales"]);
    return result("Sales tables and their keys.", { columns: columns.parse(columnResult.rows), keys: keys.parse(keyResult.rows) });
  }));

  server.registerTool("answer_business_question", {
    description:
      "Answer one of ten predefined questions about sales for your company as plain numbers, with no chart or cards. Use only when the user names one specific metric, such as total revenue, average order value, revenue by city, or units by product. For a whole period, for how the business is doing, or for key numbers, use get_sales_kpis instead.",
    inputSchema: z.object({ question }).strict(), outputSchema: z.object({ question, rows: metrics }), annotations: readOnly,
  }, ({ question }) => read(async (client) => {
    const { rows } = await client.query(`${facts} ${questions[question]}`, [orgId]);
    return result(`Found ${rows.length} results for ${question}.`, { question, rows: metrics.parse(rows) });
  }));

  server.registerTool("compare_designs", {
    description: "Compare spreadsheet and normalized sales results for conflicting customer cities or total revenue for your company.",
    inputSchema: z.object({ question: z.enum(["customer_city_conflicts", "total_revenue"]) }).strict(),
    outputSchema: z.object({ flat: metrics, normalized: metrics, explanation: z.string() }), annotations: readOnly,
  }, ({ question }) => read(async (client) => {
    const comparison = comparisons[question];
    const flat = await client.query(comparison.flat, [orgId]);
    const normalized = await client.query(comparison.normalized, [orgId]);
    return result(comparison.explanation, { flat: metrics.parse(flat.rows), normalized: metrics.parse(normalized.rows), explanation: comparison.explanation });
  }));
}
