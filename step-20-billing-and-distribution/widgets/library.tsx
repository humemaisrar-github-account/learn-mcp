import type { ReactNode } from "react";
import { z } from "zod";

// The widget library: one small, themed set of components the widgets compose from. Each piece
// takes plain props, renders untrusted text as text, and asks the host for colours through the
// CSS custom properties the app applies from the host context.

export const formatAmount = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <main className="card"><h1>{title}</h1>{children}</main>;
}

export const orderPage = z.object({
  orders: z.array(z.object({ order_id: z.number(), ordered_on: z.string(), customer: z.string(), total: z.string() })),
  next_cursor: z.unknown(),
});

export function OrdersTable({ data }: { data: z.infer<typeof orderPage> }) {
  if (!data.orders.length) return <p>No orders match this request.</p>;
  return <><div className="scroll"><table>
    <thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Customer</th><th scope="col">Total</th></tr></thead>
    <tbody>{data.orders.map((order) => <tr key={order.order_id}><td>#{order.order_id}</td><td>{order.ordered_on}</td><td>{order.customer}</td><td>{formatAmount.format(Number(order.total))}</td></tr>)}</tbody>
  </table></div>{Boolean(data.next_cursor) && <footer>More orders are available. Ask for the next page in chat.</footer>}</>;
}

export const salesSummary = z.object({
  groups: z.array(z.object({ label: z.string(), revenue: z.string(), orders: z.number() })),
  truncated: z.boolean(),
});

export type BarGroup = { label: string; value: number; note?: string };

export function BarChart({ groups, ariaLabel, emptyText, truncated }: { groups: BarGroup[]; ariaLabel: string; emptyText: string; truncated?: boolean }) {
  const max = Math.max(1, ...groups.map((group) => group.value));
  if (!groups.length) return <p>{emptyText}</p>;
  return <><ol aria-label={ariaLabel}>{groups.map((group) => (
    <li className="bar" key={group.label}><span>{group.label}</span>
      <b aria-hidden="true" style={{ width: `${group.value / max * 100}%` }} />
      <span>{formatAmount.format(group.value)}{group.note ? ` · ${group.note}` : ""}</span></li>
  ))}</ol>{truncated && <footer>Only the highest-revenue groups are shown.</footer>}</>;
}

export function SalesChart({ data }: { data: z.infer<typeof salesSummary> }) {
  return <BarChart ariaLabel="Revenue by group" emptyText="No sales match this request." truncated={data.truncated}
    groups={data.groups.map((group) => ({ label: group.label, value: Number(group.revenue), note: `${group.orders} orders` }))} />;
}

export const kpiResult = z.object({
  period: z.object({ label: z.string(), start: z.string().nullable(), end: z.string().nullable(), previous_label: z.string() }),
  cards: z.array(z.object({
    id: z.enum(["revenue", "orders", "average_order_value", "units", "top_product", "top_customer"]),
    label: z.string(), value: z.string(), detail: z.string().nullable(), change: z.string().nullable(),
  })),
});

function deltaKind(change: string): "up" | "down" | "flat" {
  if (change.startsWith("+")) return "up";
  if (change.startsWith("-")) return "down";
  return "flat";
}

export function KpiGrid({ data }: { data: z.infer<typeof kpiResult> }) {
  if (!data.cards.length) return <p>No sales data is available for this company yet.</p>;
  return (
    <>
      <p className="period">{data.period.label}{data.period.start && data.period.end ? ` · ${data.period.start} to ${data.period.end}` : ""}</p>
      <dl className="kpis">{data.cards.map((card) => (
        <div className="kpi" key={card.id}>
          <dt>{card.label}</dt>
          <dd>{card.value}</dd>
          {(card.detail || card.change) && <small>
            {card.detail}
            {card.change && <span className={`delta ${deltaKind(card.change)}`} title={`Change from the ${data.period.previous_label}`}>{card.change}</span>}
          </small>}
        </div>
      ))}</dl>
    </>
  );
}

export const reportSummary = z.object({
  total_revenue: z.string(),
  order_count: z.number(),
  units: z.number(),
  monthly_revenue: z.array(z.object({ month: z.string(), revenue: z.string() })),
  top_products: z.array(z.object({ product: z.string(), revenue: z.string() })),
  top_customers: z.array(z.object({ customer: z.string(), revenue: z.string() })),
});

export function ReportFigures({ data }: { data: z.infer<typeof reportSummary> }) {  return (
    <>
      <dl className="stats">
        <div><dt>Revenue</dt><dd>{formatAmount.format(Number(data.total_revenue))}</dd></div>
        <div><dt>Orders</dt><dd>{data.order_count.toLocaleString("en-US")}</dd></div>
        <div><dt>Units</dt><dd>{data.units.toLocaleString("en-US")}</dd></div>
      </dl>
      <BarChart ariaLabel="Revenue by month" emptyText="No revenue to chart."
        groups={data.monthly_revenue.map((month) => ({ label: month.month, value: Number(month.revenue) }))} />
      {data.top_products.length > 0 && <>
        <h2>Best products</h2>
        <ol className="best">{data.top_products.map((entry) => (
          <li key={entry.product}>{entry.product} <span>{formatAmount.format(Number(entry.revenue))}</span></li>
        ))}</ol>
      </>}
      {data.top_customers.length > 0 && <>
        <h2>Best customers</h2>
        <ol className="best">{data.top_customers.map((entry) => (
          <li key={entry.customer}>{entry.customer} <span>{formatAmount.format(Number(entry.revenue))}</span></li>
        ))}</ol>
      </>}
    </>
  );
}

export const planResult = z.object({
  plan: z.object({ id: z.enum(["free", "pro", "team"]), name: z.string(), price: z.string(), status: z.string() }),
  usage: z.object({
    period: z.string(),
    calls_used: z.number(), calls_limit: z.number(),
    report_units_used: z.number(), report_units_limit: z.number(),
    resets_on: z.string(),
  }),
  upgrade: z.object({
    allowed: z.boolean(),
    url: z.string().nullable(),
    plans: z.array(z.object({
      id: z.string(), name: z.string(), price: z.string(),
      calls_limit: z.number(), report_units_limit: z.number(),
    })),
  }),
  listing_mode: z.string(),
});

export function PlanCard({ data, onUpgrade }: { data: z.infer<typeof planResult>; onUpgrade: (url: string) => void }) {
  const { usage } = data;
  const callsPercent = Math.min(100, Math.round((usage.calls_used / usage.calls_limit) * 100));
  const reportPercent = Math.min(100, Math.round((usage.report_units_used / usage.report_units_limit) * 100));
  const upgradeUrl = data.upgrade.allowed ? data.upgrade.url : null;
  return (
    <>
      <dl className="stats">
        <div><dt>Plan</dt><dd>{data.plan.name}</dd></div>
        <div><dt>Price</dt><dd>{data.plan.price}</dd></div>
        <div><dt>Status</dt><dd>{data.plan.status}</dd></div>
      </dl>
      <h2>This month ({usage.period})</h2>
      <label>Tool calls: {usage.calls_used} of {usage.calls_limit}
        <progress value={usage.calls_used} max={usage.calls_limit} aria-label={`Tool calls: ${callsPercent}% used`} />
      </label>
      <label>Report units: {usage.report_units_used} of {usage.report_units_limit}
        <progress value={usage.report_units_used} max={usage.report_units_limit} aria-label={`Report units: ${reportPercent}% used`} />
      </label>
      <p className="period">Resets on {usage.resets_on}</p>
      {upgradeUrl && (
        <button type="button" className="primary" onClick={() => onUpgrade(upgradeUrl)}>
          Upgrade outside the chat
        </button>
      )}
    </>
  );
}
