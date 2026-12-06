import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";

declare const WIDGET_KIND: "orders" | "sales" | "order";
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
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || finished || !ready) return;
    const fields = new FormData(event.currentTarget);
    const items = lines.map((line) => ({ product_id: Number(fields.get(`product-${line}`)), quantity: Number(fields.get(`quantity-${line}`)) }));
    inFlight.current = true;
    setSaving(true);
    setFallback(undefined);
    setMessage("Submitting order…");
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer_id: Number(fields.get("customer")), ordered_on: String(fields.get("date")), items },
      });
      if (result.isError) {
        const detail = result.content?.find((item) => item.type === "text");
        setMessage(detail?.text ?? "Stockroom could not create the order.");
        return;
      }
      const data = createdOrder.parse(result.structuredContent);
      setMessage(`Created order #${data.order_id}. Total ${formatAmount.format(Number(data.total))}.`);
      setFinished(true);
    } catch {
      setMessage("Could not confirm the result. Check recent orders before trying again.");
      setFallback(`Check whether this order already exists. If it does not, show the draft and ask for confirmation before creating it: customer ${fields.get("customer")}, date ${fields.get("date")}, items ${JSON.stringify(items)}.`);
    } finally { inFlight.current = false; setSaving(false); }
  }
  return <form onSubmit={submit}>
    <div className="fields"><label>Customer ID<input name="customer" type="number" min="1" max="2147483647" required /></label>
    <label>Order date<input name="date" type="date" required /></label></div>
    {lines.map((line) => <div className="fields" key={line}><label>Product ID<input name={`product-${line}`} type="number" min="1" max="2147483647" required /></label>
      <label>Quantity<input name={`quantity-${line}`} type="number" min="1" max="1000" defaultValue={1} required /></label>
      {lines.length > 1 && <button type="button" className="remove" onClick={() => setLines(lines.filter((value) => value !== line))}>Remove item</button>}</div>)}
    <div className="actions"><button type="button" disabled={lines.length >= 25 || saving || finished}
      onClick={() => { setLines([...lines, next]); setNext(next + 1); }}>Add item</button>
      <button className="primary" type="submit" disabled={!ready || saving || finished}>Create order</button></div>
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

function render() {
  const orders = orderPage.safeParse(toolData);
  const sales = salesSummary.safeParse(toolData);
  const title = WIDGET_KIND === "orders" ? "Recent orders" : WIDGET_KIND === "sales" ? "Sales by group" : "New order";
  root.render(<main className="card"><h1>{title}</h1>{
    WIDGET_KIND === "order" ? <OrderForm /> :
      WIDGET_KIND === "orders" && orders.success ? <OrdersTable data={orders.data} /> :
      WIDGET_KIND === "sales" && sales.success ? <SalesChart data={sales.data} /> :
      <p role="status">{status}</p>
  }</main>);
}

app.ontoolresult = (result) => {
  toolData = result.structuredContent;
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
