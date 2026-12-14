import type { ReactNode } from "react";
import { z } from "zod";

// The widget library: one small, themed set of components the four screens
// compose from. Every untrusted string is rendered as text, and colours come
// from the host through CSS custom properties.

export const formatMoney = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <main className="card"><h1>{title}</h1>{children}</main>;
}

export const stockRow = z.object({
  product_id: z.number(),
  sku: z.string(),
  name: z.string(),
  supplier_id: z.number(),
  supplier_name: z.string(),
  unit_price_cents: z.number(),
  reorder_point: z.number(),
  on_hand: z.number(),
  low_stock: z.boolean(),
});

export const stockPage = z.object({ products: z.array(stockRow), total: z.number() });

export function StockTable({ data }: { data: z.infer<typeof stockPage> }) {
  if (!data.products.length) return <p>No products match this request.</p>;
  return (
    <>
      <div className="scroll"><table>
        <thead><tr><th scope="col">Product</th><th scope="col">SKU</th><th scope="col">On hand</th><th scope="col">Reorder at</th><th scope="col">Price</th><th scope="col">Supplier</th></tr></thead>
        <tbody>{data.products.map((product) => (
          <tr key={product.product_id}>
            <td>{product.name}{product.low_stock ? " — LOW" : ""}</td>
            <td>{product.sku}</td>
            <td>{product.on_hand}</td>
            <td>{product.reorder_point}</td>
            <td>{formatMoney.format(product.unit_price_cents / 100)}</td>
            <td>{product.supplier_name}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <footer>{data.total} product{data.total === 1 ? "" : "s"} in this view.</footer>
    </>
  );
}

export const kpiResult = z.object({
  active_products: z.number(),
  low_stock_products: z.number(),
  stock_value_cents: z.number(),
  pending_approvals: z.number(),
  awaiting_delivery: z.number(),
});

export function KpiGrid({ data }: { data: z.infer<typeof kpiResult> }) {
  const cards = [
    { label: "Active products", value: data.active_products.toLocaleString() },
    { label: "Low stock", value: data.low_stock_products.toLocaleString() },
    { label: "Stock value", value: formatMoney.format(data.stock_value_cents / 100) },
    { label: "Waiting for approval", value: data.pending_approvals.toLocaleString() },
    { label: "Awaiting delivery", value: data.awaiting_delivery.toLocaleString() },
  ];
  return <dl className="kpis">{cards.map((card) => (
    <div className="kpi" key={card.label}><dt>{card.label}</dt><dd>{card.value}</dd></div>
  ))}</dl>;
}

export const poLine = z.object({
  product_id: z.number(), name: z.string(), quantity: z.number(), unit_price_cents: z.number(),
});

export const poDetail = z.object({
  po_id: z.number(),
  status: z.enum(["draft", "pending_approval", "approved", "received", "cancelled"]),
  supplier_id: z.number(),
  supplier_name: z.string(),
  note: z.string().nullable(),
  total_cents: z.number(),
  lines: z.array(poLine),
  created_by: z.string(),
  approved_by: z.string().nullable(),
  created_at: z.string(),
  approved_at: z.string().nullable(),
  received_at: z.string().nullable(),
});

const statusLabel: Record<z.infer<typeof poDetail>["status"], string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  approved: "Approved",
  received: "Received",
  cancelled: "Cancelled",
};

export function PoCard({ data }: { data: z.infer<typeof poDetail> }) {
  return (
    <>
      <div className="po-head">
        <div className="po-ident">
          <span className="po-kicker">Purchase order</span>
          <strong>#{data.po_id}</strong>
        </div>
        <span className={`badge badge-${data.status}`}>{statusLabel[data.status]}</span>
      </div>
      <dl className="stats">
        <div><dt>Supplier</dt><dd>{data.supplier_name}</dd></div>
        <div><dt>Total</dt><dd>{formatMoney.format(data.total_cents / 100)}</dd></div>
        <div><dt>Ordered</dt><dd>{data.created_at.slice(0, 10)}</dd></div>
      </dl>
      {data.lines.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th scope="col">Product</th><th scope="col">Qty</th><th scope="col">Unit price</th><th scope="col">Line total</th></tr></thead>
          <tbody>{data.lines.map((line) => (
            <tr key={line.product_id}><td>{line.name}</td><td>{line.quantity}</td>
              <td>{formatMoney.format(line.unit_price_cents / 100)}</td>
              <td>{formatMoney.format((line.quantity * line.unit_price_cents) / 100)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {data.note && <p className="period">{data.note}</p>}
      <div className="timeline">
        <span>Created <b>{data.created_at.slice(0, 10)}</b></span>
        {data.approved_at && <span>Approved <b>{data.approved_at.slice(0, 10)}</b></span>}
        {data.received_at && <span>Received <b>{data.received_at.slice(0, 10)}</b></span>}
      </div>
    </>
  );
}

export const supplier = z.object({
  supplier_id: z.number(), name: z.string(), email: z.string().nullable(),
  lead_time_days: z.number(), payment_terms: z.string().nullable(),
});

export const supplierPage = z.object({ suppliers: z.array(supplier), total: z.number() });
