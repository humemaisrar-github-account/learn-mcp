import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";

declare const WIDGET_KIND: "orders" | "sales" | "order" | "task";
const app = new App({ name: "Stockroom", version: "1.0.0" }, {});
const root = createRoot(document.getElementById("root")!);
const orderPage = z.object({
  orders: z.array(z.object({ order_id: z.number(), ordered_on: z.string(), customer: z.string(), total: z.string() })),
  next_cursor: z.unknown(),
});
const salesSummary = z.object({
  groups: z.array(z.object({ label: z.string(), revenue: z.string(), orders: z.number() })),
  truncated: z.boolean(),
});
const createdOrder = z.object({ order_id: z.number(), total: z.string() });
const orderConfirmation = z.object({ confirmation_required: z.literal(true), confirmation_token: z.string(), message: z.string() });
const reportSummary = z.object({
  total_revenue: z.string(),
  order_count: z.number(),
  units: z.number(),
  monthly_revenue: z.array(z.object({ month: z.string(), revenue: z.string() })),
  top_products: z.array(z.object({ product: z.string(), revenue: z.string() })),
  top_customers: z.array(z.object({ customer: z.string(), revenue: z.string() })),
});
const reportStatus = z.object({
  run_id: z.string(),
  status: z.string(),
  step: z.string().optional(),
  progress_note: z.string().nullable().optional(),
  failure_reason: z.string().nullable().optional(),
  summary: reportSummary.nullable().optional(),
}).passthrough();
const taskHandle = z.object({
  resultType: z.literal("task"),
  taskId: z.string(),
  status: z.string(),
  statusMessage: z.string().optional(),
}).passthrough();
const formatAmount = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let toolData: unknown;
let status = "Connecting to Stockroom…";
let ready = false;

function OrdersTable({ data }: { data: z.infer<typeof orderPage> }) {
  if (!data.orders.length) return <p>No orders match this request.</p>;
  return <><div className="scroll"><table>
    <thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Customer</th><th scope="col">Total</th></tr></thead>
    <tbody>{data.orders.map((order) => <tr key={order.order_id}><td>#{order.order_id}</td><td>{order.ordered_on}</td><td>{order.customer}</td><td>{formatAmount.format(Number(order.total))}</td></tr>)}</tbody>
  </table></div>{Boolean(data.next_cursor) && <footer>More orders are available. Ask for the next page in chat.</footer>}</>;
}

function SalesChart({ data }: { data: z.infer<typeof salesSummary> }) {
  const max = Math.max(1, ...data.groups.map(({ revenue }) => Number(revenue)));
  if (!data.groups.length) return <p>No sales match this request.</p>;
  return <><ol aria-label="Revenue by group">{data.groups.map((group) => (
    <li className="bar" key={group.label}><span>{group.label}</span><b aria-hidden="true" style={{ width: `${Number(group.revenue) / max * 100}%` }}/><span>{formatAmount.format(Number(group.revenue))} · {group.orders} orders</span></li>
  ))}</ol>{data.truncated && <footer>Only the highest-revenue groups are shown.</footer>}</>;
}

function OrderForm() {
  const [lines, setLines] = useState([0]);
  const [next, setNext] = useState(1);
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [fallback, setFallback] = useState<string>();
  const [finished, setFinished] = useState(false);
  const [confirmationToken, setConfirmationToken] = useState<string>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || finished || !ready) return;
    const fields = new FormData(event.currentTarget);
    const items = lines.map((line) => ({ product_id: Number(fields.get(`product-${line}`)), quantity: Number(fields.get(`quantity-${line}`)) }));
    inFlight.current = true;
    setSaving(true);
    setFallback(undefined);
    setMessage(confirmationToken ? "Submitting order…" : "Preparing confirmation…");
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: {
          customer_id: Number(fields.get("customer")), ordered_on: String(fields.get("date")), items,
          ...(confirmationToken ? { confirmation_token: confirmationToken } : {}),
        },
      });
      const confirmation = orderConfirmation.safeParse(result.structuredContent);
      if (confirmation.success) {
        setConfirmationToken(confirmation.data.confirmation_token);
        setMessage(confirmation.data.message.replace(/ Type CREATE ORDER to confirm\.$/, ""));
        return;
      }
      setConfirmationToken(undefined);
      if (result.isError) {
        const detail = result.content?.find((item) => item.type === "text");
        setMessage(detail?.text ?? "Stockroom could not create the order.");
        return;
      }
      const data = createdOrder.parse(result.structuredContent);
      setMessage(`Created order #${data.order_id}. Total ${formatAmount.format(Number(data.total))}.`);
      setFinished(true);
    } catch {
      setConfirmationToken(undefined);
      setMessage("Could not confirm the result. Check recent orders before trying again.");
      setFallback(`Check whether this order already exists. If it does not, show the draft and ask for confirmation before creating it: customer ${fields.get("customer")}, date ${fields.get("date")}, items ${JSON.stringify(items)}.`);
    } finally { inFlight.current = false; setSaving(false); }
  }
  return <form onSubmit={submit} onChange={() => { setConfirmationToken(undefined); setMessage(""); }}>
    <div className="fields"><label>Customer ID<input name="customer" type="number" min="1" max="2147483647" disabled={saving} required /></label>
    <label>Order date<input name="date" type="date" disabled={saving} required /></label></div>
    {lines.map((line) => <div className="fields" key={line}><label>Product ID<input name={`product-${line}`} type="number" min="1" max="2147483647" disabled={saving} required /></label>
      <label>Quantity<input name={`quantity-${line}`} type="number" min="1" max="1000" defaultValue={1} disabled={saving} required /></label>
      {lines.length > 1 && <button type="button" className="remove" disabled={saving || finished} onClick={() => { setConfirmationToken(undefined); setMessage(""); setLines(lines.filter((value) => value !== line)); }}>Remove item</button>}</div>)}
    <div className="actions"><button type="button" disabled={lines.length >= 25 || saving || finished}
      onClick={() => { setConfirmationToken(undefined); setMessage(""); setLines([...lines, next]); setNext(next + 1); }}>Add item</button>
      <button className="primary" type="submit" disabled={!ready || saving || finished}>{confirmationToken ? "Confirm order" : "Review order"}</button></div>
    <div className="status" role="status">{message || (!ready && status)}</div>
    {fallback && <button type="button" onClick={async () => {
      try {
        await app.sendMessage({ role: "user", content: [{ type: "text", text: fallback }] });
      } catch {
        setMessage("Could not send the draft. Ask in chat to check recent orders and then confirm the draft.");
      }
    }}>Continue in chat</button>}
  </form>;
}

function TaskStatus({ data }: { data: unknown }) {
  const first = reportStatus.safeParse(data);
  const handle = taskHandle.safeParse(data);
  const [report, setReport] = useState(first.success ? first.data : undefined);
  const [note, setNote] = useState(handle.success ? handle.data.statusMessage ?? "Report started." : "");
  const runId = report?.run_id ?? (handle.success ? handle.data.taskId : undefined);
  const active = Boolean(runId) && (!report || ["running", "confirming"].includes(report.status));

  useEffect(() => {
    if (!runId || !active) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { run_id: runId } });
        if (stopped) return;
        const parsed = reportStatus.safeParse(result.structuredContent);
        if (parsed.success) {
          setReport(parsed.data);
          setNote(parsed.data.step ?? parsed.data.progress_note ?? "");
        }
      } catch {
        if (!stopped) setNote("Waiting for Stockroom to answer…");
      }
    }, 8000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [runId, active]);

  if (!runId) return <p role="status">This screen waits for a report task. Ask for a sales report in chat.</p>;
  const status = report?.step ?? report?.progress_note ?? (handle.success ? handle.data.statusMessage : note) ?? "Report started.";
  const summary = report?.summary;
  return (
    <>
      <p className="status" role="status">{status}</p>
      {report && ["running", "confirming"].includes(report.status) && (
        <div className="progress" role="progressbar" aria-label="Report progress"><span className="fill" /></div>
      )}
      {summary && <ReportFigures data={summary} />}
      {report?.failure_reason && <p role="status">{report.failure_reason}</p>}
    </>
  );
}

function ReportFigures({ data }: { data: z.infer<typeof reportSummary> }) {
  const max = Math.max(1, ...data.monthly_revenue.map(({ revenue }) => Number(revenue)));
  return (
    <>
      <dl className="stats">
        <div><dt>Revenue</dt><dd>{formatAmount.format(Number(data.total_revenue))}</dd></div>
        <div><dt>Orders</dt><dd>{data.order_count.toLocaleString("en-US")}</dd></div>
        <div><dt>Units</dt><dd>{data.units.toLocaleString("en-US")}</dd></div>
      </dl>
      <ol aria-label="Revenue by month">{data.monthly_revenue.map((month) => (
        <li className="bar" key={month.month}><span>{month.month}</span>
          <b aria-hidden="true" style={{ width: `${Number(month.revenue) / max * 100}%` }} />
          <span>{formatAmount.format(Number(month.revenue))}</span></li>
      ))}</ol>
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

function render() {
  const orders = orderPage.safeParse(toolData);
  const sales = salesSummary.safeParse(toolData);
  const title = WIDGET_KIND === "orders" ? "Recent orders" : WIDGET_KIND === "sales" ? "Sales by group" : WIDGET_KIND === "task" ? "Sales report" : "New order";
  root.render(<main className="card"><h1>{title}</h1>{
    WIDGET_KIND === "order" ? <OrderForm /> :
      WIDGET_KIND === "task" ? <TaskStatus data={toolData} /> :
      WIDGET_KIND === "orders" && orders.success ? <OrdersTable data={orders.data} /> :
      WIDGET_KIND === "sales" && sales.success ? <SalesChart data={sales.data} /> :
      <p role="status">{status}</p>
  }</main>);
}

app.ontoolresult = (result) => {
  toolData = result.structuredContent ?? result;
  status = result.isError ? "Stockroom could not load this result. Try again in chat." : "No supported result was returned.";
  render();
};
function applyContext(context: NonNullable<ReturnType<typeof app.getHostContext>>) {
  if (context.theme) document.documentElement.style.colorScheme = context.theme;
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
}
app.onhostcontextchanged = applyContext;
render();
app.connect().then(() => {
  ready = true;
  const context = app.getHostContext();
  if (context) applyContext(context);
  if (!toolData) status = "Waiting for the tool result…";
  render();
}).catch(() => {
  status = "The chat host could not connect to Stockroom. Continue in chat.";
  render();
});
