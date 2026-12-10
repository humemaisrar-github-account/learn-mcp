import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  KpiGrid,
  OrdersTable,
  Panel,
  PlanCard,
  ReportFigures,
  SalesChart,
  formatAmount,
  kpiResult,
  orderPage,
  planResult,
  reportSummary,
  salesSummary,
} from "./library.tsx";

declare const WIDGET_KIND: "orders" | "sales" | "kpis" | "order" | "task" | "plan";
const app = new App({ name: "Stockroom", version: "1.0.0" }, {});
const root = createRoot(document.getElementById("root")!);
const createdOrder = z.object({ order_id: z.number(), total: z.string() });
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
const titles = {
  orders: "Recent orders",
  sales: "Sales by group",
  kpis: "Key numbers",
  order: "New order",
  task: "Sales report",
  plan: "Your plan",
} as const;
let toolData: unknown;
let status = "Connecting to Stockroom…";
let ready = false;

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

function render() {
  const orders = orderPage.safeParse(toolData);
  const sales = salesSummary.safeParse(toolData);
  const kpis = kpiResult.safeParse(toolData);
  const plan = planResult.safeParse(toolData);
  root.render(<Panel title={titles[WIDGET_KIND]}>{
    WIDGET_KIND === "order" ? <OrderForm /> :
      WIDGET_KIND === "task" ? <TaskStatus data={toolData} /> :
      WIDGET_KIND === "kpis" && kpis.success ? <KpiGrid data={kpis.data} /> :
      WIDGET_KIND === "plan" && plan.success ? <PlanCard data={plan.data} onUpgrade={(url) => {
        app.openLink({ url }).catch(() => {
          status = "The host could not open the upgrade page. Ask in chat to start the upgrade instead.";
          render();
        });
      }} /> :
      WIDGET_KIND === "orders" && orders.success ? <OrdersTable data={orders.data} /> :
      WIDGET_KIND === "sales" && sales.success ? <SalesChart data={sales.data} /> :
      <p role="status">{status}</p>
  }</Panel>);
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
