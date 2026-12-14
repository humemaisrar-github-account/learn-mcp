import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  KpiGrid,
  Panel,
  PoCard,
  StockTable,
  formatMoney,
  kpiResult,
  poDetail,
  stockPage,
  supplier,
} from "./library.tsx";

declare const WIDGET_KIND: "stock" | "reorder" | "purchase-order" | "kpis";
const app = new App({ name: "Stockroom Inventory", version: "1.0.0" }, {});
const root = createRoot(document.getElementById("root")!);
const titles = {
  stock: "Stock levels",
  reorder: "New purchase order",
  "purchase-order": "Purchase order",
  kpis: "Stockroom key numbers",
} as const;
const hints: Record<typeof WIDGET_KIND, string> = {
  stock: "In stock is how many units are in the storeroom right now. Reorder at is the stock level where more should be ordered. SKU is the supplier's product code.",
  reorder: "Choose a supplier and the products you need. The order goes to a manager for approval before it is sent.",
  "purchase-order": "",
  kpis: "Low stock means at or below the reorder point. Waiting for approval are purchase orders a manager has not approved yet.",
};
let toolData: unknown;
let status = "Connecting to Stockroom…";
let ready = false;

type Line = { key: number; product_id: string; quantity: string };

function ReorderForm({ ready }: { ready: boolean }) {
  const [suppliers, setSuppliers] = useState<Array<{ supplier_id: number; name: string }>>([]);
  const [supplierId, setSupplierId] = useState("");
  const [products, setProducts] = useState<Array<{ product_id: number; name: string; unit_price_cents: number }>>([]);
  const [lines, setLines] = useState<Line[]>([{ key: 0, product_id: "", quantity: "1" }]);
  const [next, setNext] = useState(1);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!ready) return;
    app.callServerTool({ name: "list_suppliers", arguments: { limit: 50 } })
      .then((result) => {
        const parsed = supplier.array().safeParse((result.structuredContent as { suppliers?: unknown })?.suppliers);
        if (!parsed.success) return;
        setSuppliers(parsed.data.map(({ supplier_id, name }) => ({ supplier_id, name })));
      })
      .catch(() => setMessage("Could not load suppliers. Ask in chat for the supplier list."));
  }, [ready]);

  useEffect(() => {
    if (!ready || !supplierId) { setProducts([]); return; }
    app.callServerTool({ name: "search_products", arguments: { supplier_id: Number(supplierId), limit: 50 } })
      .then((result) => {
        const parsed = stockPage.safeParse(result.structuredContent);
        if (!parsed.success) return;
        setProducts(parsed.data.products.map(({ product_id, name, unit_price_cents }) => ({ product_id, name, unit_price_cents })));
      })
      .catch(() => setMessage("Could not load the supplier's products. Try again."));
  }, [ready, supplierId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || finished || !ready) return;
    const chosen = lines
      .filter((line) => line.product_id && Number(line.quantity) > 0)
      .map((line) => ({ product_id: Number(line.product_id), quantity: Number(line.quantity) }));
    if (!supplierId || !chosen.length) { setMessage("Pick a supplier and at least one product."); return; }
    inFlight.current = true;
    setSaving(true);
    setMessage("Submitting the order…");
    try {
      const result = await app.callServerTool({
        name: "create_purchase_order",
        arguments: { supplier_id: Number(supplierId), lines: chosen },
      });
      if (result.isError) {
        const detail = result.content?.find((item) => item.type === "text");
        setMessage(detail?.type === "text" ? detail.text : "Stockroom could not create the order.");
        return;
      }
      const parsed = poDetail.safeParse((result.structuredContent as { order?: unknown })?.order);
      if (parsed.success) {
        setMessage(`Order #${parsed.data.po_id} created for ${formatMoney.format(parsed.data.total_cents / 100)}. It waits for a manager to approve it.`);
      } else {
        setMessage("Order submitted. Check purchase orders in chat for its number.");
      }
      setFinished(true);
    } catch {
      setMessage("Could not confirm the result. Ask in chat to list purchase orders before trying again.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const estimatedTotalCents = lines.reduce((total, line) => {
    const product = products.find((item) => String(item.product_id) === line.product_id);
    const quantity = Number(line.quantity);
    return total + (product && Number.isFinite(quantity) && quantity > 0 ? product.unit_price_cents * quantity : 0);
  }, 0);

  return (
    <form className="form" onSubmit={submit}>
      <section className="form-section">
        <div className="section-title">Supplier</div>
        <div className="field">
          <label htmlFor="po-supplier">Who are we ordering from?</label>
          <select id="po-supplier" value={supplierId} onChange={(event) => setSupplierId(event.target.value)} required>
            <option value="">Select a supplier</option>
            {suppliers.map((item) => <option key={item.supplier_id} value={item.supplier_id}>{item.name}</option>)}
          </select>
        </div>
      </section>
      <section className="form-section">
        <div className="section-title">Order lines</div>
        <div className="lines">
          {lines.map((line, index) => {
            const chosen = products.find((product) => String(product.product_id) === line.product_id);
            const productHint = chosen
              ? `${formatMoney.format(chosen.unit_price_cents / 100)} each`
              : !supplierId ? "Choose a supplier first."
                : products.length ? "Pick a product." : "Loading products…";
            return (
              <div className="line-row" key={line.key}>
                <div className="field">
                  <label htmlFor={`po-product-${line.key}`}>Product</label>
                  <select id={`po-product-${line.key}`} value={line.product_id} disabled={!supplierId || finished} required
                    onChange={(event) => { const copy = [...lines]; copy[index] = { ...line, product_id: event.target.value }; setLines(copy); }}>
                    <option value="">Select a product</option>
                    {products.map((product) => <option key={product.product_id} value={product.product_id}>{product.name}</option>)}
                  </select>
                  <span className="field-hint">{productHint}</span>
                </div>
                <div className="field field-qty">
                  <label htmlFor={`po-qty-${line.key}`}>Quantity</label>
                  <input id={`po-qty-${line.key}`} type="number" min="1" max="10000" value={line.quantity} disabled={finished} required
                    onChange={(event) => { const copy = [...lines]; copy[index] = { ...line, quantity: event.target.value }; setLines(copy); }} />
                </div>
                {lines.length > 1 && <button type="button" className="remove" onClick={() => setLines(lines.filter((item) => item.key !== line.key))}>Remove</button>}
              </div>
            );
          })}
        </div>
        <button type="button" className="secondary add-line" disabled={lines.length >= 25 || saving || finished}
          onClick={() => { setLines([...lines, { key: next, product_id: "", quantity: "1" }]); setNext(next + 1); }}>+ Add line</button>
      </section>
      {estimatedTotalCents > 0 && (
        <div className="order-summary">
          <span>Estimated total <small>(confirmed from the catalog when you submit)</small></span>
          <strong>{formatMoney.format(estimatedTotalCents / 100)}</strong>
        </div>
      )}
      <div className="form-footer">
        <div className="footer-info">
          <p className="form-help">Submitting creates the order as “Waiting for manager approval”. Stock changes only when the delivery is recorded.</p>
          <div className="status" role="status" aria-live="polite">{message || (!ready && status)}</div>
        </div>
        <button className="primary" type="submit" disabled={!ready || saving || finished}>Create purchase order</button>
      </div>
    </form>
  );
}

function render() {
  const stock = stockPage.safeParse(toolData);
  const kpis = kpiResult.safeParse(toolData);
  const order = poDetail.safeParse(toolData);
  const orderWrapped = poDetail.safeParse((toolData as { order?: unknown } | undefined)?.order);
  root.render(<Panel title={titles[WIDGET_KIND]} hint={hints[WIDGET_KIND] || undefined}>{    WIDGET_KIND === "reorder" ? <ReorderForm ready={ready} /> :
      WIDGET_KIND === "kpis" && kpis.success ? <KpiGrid data={kpis.data} /> :
      WIDGET_KIND === "purchase-order" && orderWrapped.success ? <PoCard data={orderWrapped.data} /> :
      WIDGET_KIND === "purchase-order" && order.success ? <PoCard data={order.data} /> :
      WIDGET_KIND === "stock" && stock.success ? <StockTable data={stock.data} /> :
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
  if (!toolData) status = WIDGET_KIND === "reorder" ? "" : "Waiting for the tool result…";
  render();
}).catch(() => {
  status = "The chat host could not connect to Stockroom. Continue in chat.";
  render();
});
