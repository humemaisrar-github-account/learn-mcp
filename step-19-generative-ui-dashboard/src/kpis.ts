import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { sanitizeUntrustedText } from "./security.ts";
import { forTenant } from "./tenant.ts";
import { widgets } from "./widget-uris.ts";

// Periods are anchored to the newest order in the company's data, not the wall clock, so the
// demo data never makes a KPI card look empty. The model maps "this quarter" to latest_quarter.
export const kpiPeriods = [
  "latest_month",
  "previous_month",
  "latest_quarter",
  "previous_quarter",
  "latest_year",
  "previous_year",
] as const;

export type KpiPeriod = (typeof kpiPeriods)[number];

export const periodLabels: Record<KpiPeriod, string> = {
  latest_month: "Latest month",
  previous_month: "Previous month",
  latest_quarter: "Latest quarter",
  previous_quarter: "Previous quarter",
  latest_year: "Latest year",
  previous_year: "Previous year",
};

const totalsSql = `WITH anchor AS (
  SELECT date_trunc('month', max(ordered_on))::date AS month_start
  FROM sales.orders WHERE org_id = $1
), bounds AS (
  SELECT
    CASE $2
      WHEN 'latest_month' THEN month_start
      WHEN 'previous_month' THEN (month_start - interval '1 month')::date
      WHEN 'latest_quarter' THEN date_trunc('quarter', month_start)::date
      WHEN 'previous_quarter' THEN (date_trunc('quarter', month_start) - interval '3 months')::date
      WHEN 'latest_year' THEN date_trunc('year', month_start)::date
      WHEN 'previous_year' THEN (date_trunc('year', month_start) - interval '1 year')::date
    END AS start,
    CASE
      WHEN $2 IN ('latest_month', 'previous_month') THEN 1
      WHEN $2 IN ('latest_quarter', 'previous_quarter') THEN 3
      ELSE 12
    END AS months
  FROM anchor
), period_window AS (
  SELECT start, (start + make_interval(months => months))::date AS finish,
         (start - make_interval(months => months))::date AS previous_start
  FROM bounds
)
SELECT w.start::text AS start, w.finish::text AS finish, w.previous_start::text AS previous_start,
       current_totals.revenue::text, current_totals.orders, current_totals.units,
       previous_totals.revenue::text AS previous_revenue,
       previous_totals.orders AS previous_orders, previous_totals.units AS previous_units
FROM period_window w
CROSS JOIN LATERAL (
  SELECT coalesce(sum(i.quantity * i.unit_price), 0) AS revenue,
         count(DISTINCT o.order_id)::integer AS orders,
         coalesce(sum(i.quantity), 0)::integer AS units
  FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
  WHERE o.org_id = $1 AND o.ordered_on >= w.start AND o.ordered_on < w.finish
) current_totals
CROSS JOIN LATERAL (
  SELECT coalesce(sum(i.quantity * i.unit_price), 0) AS revenue,
         count(DISTINCT o.order_id)::integer AS orders,
         coalesce(sum(i.quantity), 0)::integer AS units
  FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
  WHERE o.org_id = $1 AND o.ordered_on >= w.previous_start AND o.ordered_on < w.start
) previous_totals`;

const leaderSql = (table: "products" | "customers", column: "name"): string => `WITH anchor AS (
  SELECT date_trunc('month', max(ordered_on))::date AS month_start
  FROM sales.orders WHERE org_id = $1
), bounds AS (
  SELECT start, (start + make_interval(months => months))::date AS finish
  FROM (
    SELECT
      CASE $2
        WHEN 'latest_month' THEN month_start
        WHEN 'previous_month' THEN (month_start - interval '1 month')::date
        WHEN 'latest_quarter' THEN date_trunc('quarter', month_start)::date
        WHEN 'previous_quarter' THEN (date_trunc('quarter', month_start) - interval '3 months')::date
        WHEN 'latest_year' THEN date_trunc('year', month_start)::date
        WHEN 'previous_year' THEN (date_trunc('year', month_start) - interval '1 year')::date
      END AS start,
      CASE
        WHEN $2 IN ('latest_month', 'previous_month') THEN 1
        WHEN $2 IN ('latest_quarter', 'previous_quarter') THEN 3
        ELSE 12
      END AS months
    FROM anchor
  ) picked
)
SELECT leader.label, leader.revenue::text
FROM bounds w
LEFT JOIN LATERAL (
  SELECT t.${column} AS label, sum(i.quantity * i.unit_price) AS revenue
  FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
  JOIN sales.${table} t USING (org_id, ${table === "products" ? "product_id" : "customer_id"})
  WHERE o.org_id = $1 AND o.ordered_on >= w.start AND o.ordered_on < w.finish
  GROUP BY t.${column} ORDER BY sum(i.quantity * i.unit_price) DESC, t.${column} LIMIT 1
) leader ON true`;

const totalsRow = z.object({
  start: z.string().nullable(),
  finish: z.string().nullable(),
  previous_start: z.string().nullable(),
  revenue: z.string(),
  orders: z.number().int(),
  units: z.number().int(),
  previous_revenue: z.string(),
  previous_orders: z.number().int(),
  previous_units: z.number().int(),
});

const leaderRow = z.object({ label: z.string().nullable(), revenue: z.string().nullable() });

export type Totals = {
  revenue: number;
  orders: number;
  units: number;
};

export type Leader = { label: string; revenue: number } | null;

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The share of change against the previous period, or "new" when there was nothing before. */
export function formatChange(current: number, previous: number): string | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous === 0) return current > 0 ? "new" : null;
  const change = ((current - previous) / previous) * 100;
  const rounded = Math.round(change * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

export type KpiCard = {
  id: "revenue" | "orders" | "average_order_value" | "units" | "top_product" | "top_customer";
  label: string;
  value: string;
  detail: string | null;
  change: string | null;
};

/** Turns the raw period totals into the six cards the KPI widget shows. */
export function composeKpiCards(current: Totals, previous: Totals, product: Leader, customer: Leader): KpiCard[] {
  const average = current.orders > 0 ? current.revenue / current.orders : null;
  return [
    { id: "revenue", label: "Revenue", value: money.format(current.revenue), detail: null, change: formatChange(current.revenue, previous.revenue) },
    { id: "orders", label: "Orders", value: current.orders.toLocaleString("en-US"), detail: null, change: formatChange(current.orders, previous.orders) },
    { id: "average_order_value", label: "Average order value", value: average === null ? "—" : money.format(average), detail: null, change: null },
    { id: "units", label: "Units sold", value: current.units.toLocaleString("en-US"), detail: null, change: formatChange(current.units, previous.units) },
    { id: "top_product", label: "Top product", value: product?.label ?? "—", detail: product ? money.format(product.revenue) : null, change: null },
    { id: "top_customer", label: "Top customer", value: customer?.label ?? "—", detail: customer ? money.format(customer.revenue) : null, change: null },
  ];
}

const card = z.object({
  id: z.enum(["revenue", "orders", "average_order_value", "units", "top_product", "top_customer"]),
  label: z.string(),
  value: z.string(),
  detail: z.string().nullable(),
  change: z.string().nullable(),
});

const resultSchema = z.object({
  period: z.object({
    label: z.string(),
    start: z.string().nullable(),
    end: z.string().nullable(),
    previous_label: z.string(),
  }),
  cards: z.array(card),
});

export type KpiResult = z.infer<typeof resultSchema>;

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function registerKpiTools(server: McpServer, orgId: string, connectionString: string | undefined) {
  async function read<T>(operation: Parameters<typeof forTenant<T>>[2]) {
    if (!connectionString) return { content: [{ type: "text" as const, text: "The sales database is not configured." }], isError: true };
    try {
      return await forTenant(connectionString, orgId, operation);
    } catch {
      return { content: [{ type: "text" as const, text: "The sales database could not answer the request. Try again shortly." }], isError: true };
    }
  }

  server.registerTool("get_sales_kpis", {
    description:
      "Show KPI cards for a sales health check or period overview, including revenue, orders, average order value, units, top product and top customer. For 'How are we doing this quarter?', use this tool with latest_quarter. For 'Give me the key numbers for last month', use latest_month. Relative periods anchor to the latest data, and the widget shows the actual dates.",
    inputSchema: z.object({
      period: z.enum(kpiPeriods).describe(
        "For 'last month' or the most recent month, use latest_month (the newest month with an order). Use previous_month only for the month before that newest data month. For 'this quarter', use latest_quarter.",
      ),
    }).strict(),
    outputSchema: resultSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgets.kpis } },
  }, ({ period }) => read(async (client) => {
    const { rows } = await client.query(totalsSql, [orgId, period]);
    const totals = totalsRow.parse(rows[0]);
    const productRows = await client.query(leaderSql("products", "name"), [orgId, period]);
    const customerRows = await client.query(leaderSql("customers", "name"), [orgId, period]);
    const product = leaderRow.parse(productRows.rows[0] ?? { label: null, revenue: null });
    const customer = leaderRow.parse(customerRows.rows[0] ?? { label: null, revenue: null });

    const current: Totals = { revenue: Number(totals.revenue), orders: totals.orders, units: totals.units };
    const previous: Totals = { revenue: Number(totals.previous_revenue), orders: totals.previous_orders, units: totals.previous_units };
    const cards = composeKpiCards(current, previous, product.label ? { label: sanitizeUntrustedText(product.label, 200), revenue: Number(product.revenue) } : null,
      customer.label ? { label: sanitizeUntrustedText(customer.label, 200), revenue: Number(customer.revenue) } : null);

    const structuredContent: KpiResult = {
      period: {
        label: totals.start ? periodLabels[period] : "No sales data",
        start: totals.start,
        end: totals.finish,
        previous_label: totals.previous_start ? "previous period" : "no earlier period",
      },
      cards: totals.start ? cards : [],
    };
    const summary = totals.start
      ? `${periodLabels[period]}: ${cards[0].value} revenue, ${cards[1].value} orders.`
      : "No sales data is available for this company yet.";
    return { content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(structuredContent)}` }], structuredContent };
  }));
}
