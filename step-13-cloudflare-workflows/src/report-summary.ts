import type { Client } from "pg";

export type SummarySourceRow = {
  month: string;
  order_id: number;
  product: string;
  customer: string;
  quantity: number;
  unit_price_cents: number;
};

export type ReportSummary = {
  year: number;
  date_from: string;
  date_to: string;
  total_revenue: string;
  order_count: number;
  units: number;
  monthly_revenue: { month: string; revenue: string }[];
  top_products: { product: string; revenue: string }[];
  top_customers: { customer: string; revenue: string }[];
};

const money = (cents: number) => (cents / 100).toFixed(2);

function top(entries: Map<string, number>, limit = 5) {
  return [...entries.entries()]
    .sort(([a, left], [b, right]) => right - left || a.localeCompare(b))
    .slice(0, limit)
    .map(([label, cents]) => ({ label, revenue: money(cents) }));
}

export function summarizeRows(rows: SummarySourceRow[], year: number): ReportSummary {
  const monthly = new Map<string, number>();
  for (let month = 1; month <= 12; month += 1) {
    monthly.set(`${year}-${String(month).padStart(2, "0")}`, 0);
  }
  const products = new Map<string, number>();
  const customers = new Map<string, number>();
  const orders = new Set<number>();
  let total = 0;
  let units = 0;
  for (const row of rows) {
    const amount = row.unit_price_cents * row.quantity;
    total += amount;
    units += row.quantity;
    orders.add(row.order_id);
    monthly.set(row.month, (monthly.get(row.month) ?? 0) + amount);
    products.set(row.product, (products.get(row.product) ?? 0) + amount);
    customers.set(row.customer, (customers.get(row.customer) ?? 0) + amount);
  }
  return {
    year,
    date_from: `${year}-01-01`,
    date_to: `${year}-12-31`,
    total_revenue: money(total),
    order_count: orders.size,
    units,
    monthly_revenue: [...monthly.entries()].map(([month, cents]) => ({ month, revenue: money(cents) })),
    top_products: top(products).map(({ label, revenue }) => ({ product: label, revenue })),
    top_customers: top(customers).map(({ label, revenue }) => ({ customer: label, revenue })),
  };
}

const pageSize = 200;

// Reads the year in pages with a keyset cursor, so a year of orders never has to
// fit in one query's memory. The caller runs this inside the tenant transaction.
export async function buildYearSummary(client: Client, orgId: string, year: number): Promise<ReportSummary> {
  const rows: SummarySourceRow[] = [];
  let cursor = { date: "1900-01-01", order: 0, line: 0 };
  for (;;) {
    const { rows: page } = await client.query<{
      month: string; ordered_on: string; order_id: number; line_no: number; product: string;
      customer: string; quantity: number; unit_price: string;
    }>(
      `SELECT to_char(o.ordered_on, 'YYYY-MM') AS month, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on,
              o.order_id, i.line_no, p.name AS product, c.name AS customer,
              i.quantity, i.unit_price::text AS unit_price
       FROM sales.order_items i
       JOIN sales.orders o USING (org_id, order_id)
       JOIN sales.customers c USING (org_id, customer_id)
       JOIN sales.products p USING (org_id, product_id)
       WHERE o.org_id = $1 AND o.ordered_on >= $2::date AND o.ordered_on < $3::date
         AND (o.ordered_on, o.order_id, i.line_no) > ($4::date, $5::integer, $6::integer)
       ORDER BY o.ordered_on, o.order_id, i.line_no
       LIMIT $7`,
      [orgId, `${year}-01-01`, `${year + 1}-01-01`, cursor.date, cursor.order, cursor.line, pageSize],
    );
    if (page.length === 0) break;
    for (const row of page) {
      rows.push({
        month: row.month,
        order_id: row.order_id,
        product: row.product,
        customer: row.customer,
        quantity: row.quantity,
        unit_price_cents: Math.round(Number(row.unit_price) * 100),
      });
    }
    const last = page[page.length - 1];
    cursor = { date: last.ordered_on, order: last.order_id, line: last.line_no };
    if (page.length < pageSize) break;
  }
  return summarizeRows(rows, year);
}
