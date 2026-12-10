import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { createOrder, OrderInputError } from "./orders.ts";
import { confirmAction, markUntrusted, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, resolveTenantContext, type TenantContext } from "./tenant.ts";
import { runSpan } from "./observability.ts";
import { loadCompanyPlan } from "./billing-db.ts";
import { planChangedAway } from "./billing-plans.ts";
import type { BillingService } from "./billing.ts";

export const importHeader = "customer_id,ordered_on,product_id,quantity";
export const maxImportRows = 500;
export const maxCsvLength = 64 * 1024;
export const rowsPerMessage = 50;

const removedReason =
  "The person who started this import is no longer a member of this company, so its remaining rows were not written.";
const deadLetterReason =
  "The import batch was retried too many times and was set aside. Check the rows and start the import again.";

export type ImportRow = {
  row_no: number;
  customer_id: string;
  ordered_on: string;
  product_id: string;
  quantity: string;
};

export function parseCsv(csv: string): { rows: ImportRow[] } | { error: string } {
  const lines = csv.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) return { error: "The CSV is empty." };
  if (lines[0].toLowerCase() !== importHeader) {
    return { error: `The first line must be exactly: ${importHeader}` };
  }
  const dataLines = lines.slice(1);
  if (dataLines.length === 0) return { error: "The CSV has a header but no rows." };
  if (dataLines.length > maxImportRows) return { error: `Import at most ${maxImportRows} rows at a time; split the file and import it in parts.` };
  const rows: ImportRow[] = [];
  for (const [index, line] of dataLines.entries()) {
    const row_no = index + 1;
    const fields = line.split(",").map((field) => field.trim());
    if (fields.length !== 4) {
      return { error: `Row ${row_no}: expected 4 columns (${importHeader}), found ${fields.length}.` };
    }
    const [customer_id, ordered_on, product_id, quantity] = fields;
    rows.push({ row_no, customer_id, ordered_on, product_id, quantity });
  }
  return { rows };
}

const importRowSchema = z.object({
  row_no: z.number().int().min(1),
  customer_id: z.string().min(1).max(20),
  ordered_on: z.string().min(1).max(20),
  product_id: z.string().min(1).max(20),
  quantity: z.string().min(1).max(20),
}).strict();

export const importMessageSchema = z.object({
  version: z.literal(1),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  importId: z.uuid(),
  // The plan the import started on, so a later cancellation stops it.
  billingPlanId: z.string().min(1).max(20).optional(),
  rows: z.array(importRowSchema).min(1).max(rowsPerMessage),
}).strict();

export type ImportMessage = z.infer<typeof importMessageSchema>;

const csvRowSchema = z.object({
  customer_id: z.coerce.number().int().min(1).max(2_147_483_647),
  ordered_on: z.iso.date(),
  product_id: z.coerce.number().int().min(1).max(2_147_483_647),
  quantity: z.coerce.number().int().min(1).max(1000),
});

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) result.push(items.slice(start, start + size));
  return result;
}

// The claim is the SELECT ... FOR UPDATE below: a duplicate delivery waits for the first
// transaction, then sees the row is no longer pending and writes nothing.
export async function consumeImportMessage(
  connectionString: string,
  message: ImportMessage,
  checkAuthority?: () => Promise<string | null>,
): Promise<{ done: number; failed: number }> {
  return forTenant(connectionString, message.orgId, async (client, orgId) => {
    const found = await client.query(
      "SELECT 1 FROM sales.imports WHERE org_id = $1 AND import_id = $2 AND created_by = $3 FOR UPDATE",
      [orgId, message.importId, message.userId],
    );
    if (!found.rowCount) return { done: 0, failed: 0 };
    let done = 0;
    let failed = 0;
    for (const row of message.rows) {
      const locked = await client.query<{ status: string }>(
        `SELECT status FROM sales.import_rows
         WHERE org_id = $1 AND import_id = $2 AND row_no = $3 FOR UPDATE`,
        [orgId, message.importId, row.row_no],
      );
      if (!locked.rowCount || locked.rows[0].status !== "pending") continue;
      try {
        const input = parseRow(row);
        const refusal = await checkAuthority?.();
        if (refusal) {
          await client.query(
            "UPDATE sales.imports SET refused_reason = $3 WHERE org_id = $1 AND import_id = $2",
            [orgId, message.importId, refusal],
          );
          const refused = await client.query(
            `UPDATE sales.import_rows SET status = 'failed', error = $3, updated_at = now()
             WHERE org_id = $1 AND import_id = $2 AND status = 'pending'`,
            [orgId, message.importId, refusal],
          );
          return { done, failed: failed + (refused.rowCount ?? 0) };
        }
        const { order: created } = await createOrder(client, orgId, input, message.userId);
        await client.query(
          `UPDATE sales.import_rows SET status = 'done', order_id = $4, error = NULL, updated_at = now()
           WHERE org_id = $1 AND import_id = $2 AND row_no = $3`,
          [orgId, message.importId, row.row_no, created.order_id],
        );
        done += 1;
      } catch (error) {
        if (!(error instanceof OrderInputError) && !(error instanceof ImportRowError)) throw error;
        await client.query(
          `UPDATE sales.import_rows SET status = 'failed', error = $4, updated_at = now()
           WHERE org_id = $1 AND import_id = $2 AND row_no = $3`,
          [orgId, message.importId, row.row_no, error.message],
        );
        failed += 1;
      }
    }
    return { done, failed };
  });
}

export class ImportRowError extends Error {}

function parseRow(row: ImportRow) {
  const parsed = csvRowSchema.safeParse(row);
  if (parsed.success) return {
    customer_id: parsed.data.customer_id,
    ordered_on: parsed.data.ordered_on,
    items: [{ product_id: parsed.data.product_id, quantity: parsed.data.quantity }],
  };
  const issue = parsed.error.issues[0];
  const field = issue?.path.join(".") || "value";
  throw new ImportRowError(
    `Row ${row.row_no}: ${field} is invalid. Use customer_id (number), ordered_on (YYYY-MM-DD), product_id (number) and quantity (1-1000).`,
  );
}

export async function refuseImport(
  connectionString: string,
  orgId: string,
  importId: string,
  reason = removedReason,
): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      "UPDATE sales.imports SET refused_reason = $3 WHERE org_id = $1 AND import_id = $2",
      [tenant, importId, reason],
    );
    await client.query(
      `UPDATE sales.import_rows SET status = 'failed', error = $3, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'pending'`,
      [tenant, importId, reason],
    );
  });
}

export async function recordDeadLetter(connectionString: string, message: ImportMessage): Promise<void> {
  await forTenant(connectionString, message.orgId, async (client, orgId) => {
    await client.query(
      `UPDATE sales.import_rows SET status = 'failed', error = $3, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'pending' AND row_no = ANY($4::integer[])`,
      [orgId, message.importId, deadLetterReason, message.rows.map(({ row_no }) => row_no)],
    );
  });
}

async function importDatabaseBinding(database: D1Database, orgId: string): Promise<TenantContext["databaseBinding"]> {
  const row = await database.prepare(
    "SELECT database_binding FROM tenants WHERE org_id = ?",
  ).bind(orgId).first<{ database_binding: string }>();
  return row?.database_binding === "ENTERPRISE_SALES_DB" ? "ENTERPRISE_SALES_DB" : "SALES_DB";
}

type ImportBindings = Pick<Env, "AUTH_DB" | "SALES_DB" | "ENTERPRISE_SALES_DB">;

// The queue handler in one function, so a test can hand it a removed user and real databases.
export async function handleImportMessage(
  bindings: ImportBindings,
  body: unknown,
  queueName: string,
): Promise<"ack" | "retry"> {
  const parsed = importMessageSchema.safeParse(body);
  if (!parsed.success) {
    console.error("Discarding malformed import message.");
    return "ack";
  }
  const message = parsed.data;
  try {
    // Membership and role are re-read for every message, because this runs long after the request.
    const identity = await resolveTenantContext(bindings.AUTH_DB, { sub: message.userId, org_id: message.orgId });
    const binding = identity?.databaseBinding ?? await importDatabaseBinding(bindings.AUTH_DB, message.orgId);
    const connection = bindings[binding]?.connectionString;
    if (!connection) {
      console.error("No database binding for import message.");
      return "retry";
    }
    if (queueName.endsWith("-dlq")) {
      await recordDeadLetter(connection, message);
    } else {
      // The company may have been downgraded or canceled since the import was queued.
      const plan = await loadCompanyPlan(connection, message.orgId);
      const stopped = planChangedAway(message.billingPlanId, plan);
      if (stopped) {
        await refuseImport(connection, message.orgId, message.importId, stopped);
        return "ack";
      }
      await consumeImportMessage(connection, message, async () => {
        const current = await resolveTenantContext(bindings.AUTH_DB, { sub: message.userId, org_id: message.orgId });
        if (!current) return removedReason;
        if (current.role !== "admin") return "The importing user is no longer a company administrator.";
        if (current.databaseBinding !== binding) return "The company's database routing changed during the import.";
        return null;
      });
    }
    return "ack";
  } catch (error) {
    console.error("Import message failed and will be retried.", error);
    return "retry";
  }
}

const statusOutput = z.object({
  import_id: z.uuid(),
  total_rows: z.number().int(),
  done_rows: z.number().int(),
  failed_rows: z.number().int(),
  pending_rows: z.number().int(),
  finished: z.boolean(),
  refused_reason: z.string().nullable(),
  failures: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  failures_truncated: z.boolean(),
});

export function registerImportTools(
  server: McpServer,
  identity: Pick<TenantContext, "orgId" | "userId" | "role">,
  connectionString: string | undefined,
  queue: Queue,
  confirmation: ReturnType<typeof createConfirmationCodec>,
  billing: BillingService,
) {
  const succeeded = <T extends Record<string, unknown>>(structuredContent: T, text: string) => ({
    content: [{ type: "text" as const, text }],
    structuredContent,
  });
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("bulk_import_orders", {
    description:
      `Queue a CSV of orders for background import and return an import ID straight away. Company administrators only. The CSV must start with the header ${importHeader}. Each row becomes one order: customer_id and product_id are numbers from this company, ordered_on is YYYY-MM-DD, quantity is 1 to 1000. At most ${maxImportRows} rows per import. Bad rows are reported by get_import_status, not rejected here. This starts lasting work and needs the administrator's confirmation.`,
    inputSchema: z.object({
      csv: z.string().min(1).max(maxCsvLength),
      confirmation_token: z.string().max(4000).optional(),
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async ({ csv, ...rest }, ctx) => {
    if (identity.role !== "admin") return failed("403: Only company administrators can import orders.");
    if (!connectionString) return failed("The import service is unavailable. Try again shortly.");
    const parsed = parseCsv(csv);
    if ("error" in parsed) return failed(parsed.error);
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "bulk_import_orders", args: { csv, ...rest }, word: "IMPORT ORDERS",
      message: `This queues an import that will add up to ${parsed.rows.length} orders to the company. It cannot be undone one row at a time. Type IMPORT ORDERS to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    const importId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const startedPlan = await billing.plan().catch(() => null);
    try {
      await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        await client.query(
          "INSERT INTO sales.imports (org_id, import_id, created_by, total_rows) VALUES ($1, $2, $3, $4)",
          [orgId, importId, identity.userId, parsed.rows.length],
        );
        for (const chunk of chunks(parsed.rows, rowsPerMessage)) {
          await client.query(
            "INSERT INTO sales.import_rows (org_id, import_id, row_no) SELECT $1, $2, unnest($3::int[])",
            [orgId, importId, chunk.map((row) => row.row_no)],
          );
        }
      });
    } catch {
      return failed("The import could not be recorded. Try again shortly.");
    }
    const messages = chunks(parsed.rows, rowsPerMessage).map((rows) => ({
      body: {
        version: 1 as const,
        orgId: identity.orgId,
        userId: identity.userId,
        requestId,
        importId,
        billingPlanId: startedPlan?.plan.id,
        rows,
      },
    }));
    try {
      await runSpan("queue.send sales.import", { "messaging.system": "cloudflare-queues", "tenant.id": identity.orgId, "import.id": importId }, () => queue.sendBatch(messages));
    } catch {
      const reason = "Queue delivery could not be confirmed. Check the import before starting another.";
      await refuseImport(connectionString, identity.orgId, importId, reason).catch(() => undefined);
      return failed(`Import ${importId}: ${reason}`);
    }
    return succeeded(
      { import_id: importId, total_rows: parsed.rows.length, batches: messages.length },
      `Import ${importId} queued with ${parsed.rows.length} rows in ${messages.length} batches. Call get_import_status with this import_id to follow it.`,
    );
  });

  server.registerTool("get_import_status", {
    description:
      "Report how many rows of one of your imports are done, failed or pending, with the most common failure reasons. Use it after bulk_import_orders to follow the background work.",
    inputSchema: z.object({ import_id: z.uuid() }).strict(),
    outputSchema: statusOutput,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ import_id }) => {
    if (!connectionString) return failed("The import service is unavailable. Try again shortly.");
    try {
      const status = await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        const { rows } = await client.query<{
          total_rows: number; refused_reason: string | null;
          done_rows: number; failed_rows: number; pending_rows: number;
        }>(
          `SELECT i.total_rows, i.refused_reason,
             count(*) FILTER (WHERE r.status = 'done')::integer AS done_rows,
             count(*) FILTER (WHERE r.status = 'failed')::integer AS failed_rows,
             count(*) FILTER (WHERE r.status = 'pending')::integer AS pending_rows
           FROM sales.imports i JOIN sales.import_rows r USING (org_id, import_id)
           WHERE i.org_id = $1 AND i.import_id = $2 AND i.created_by = $3
           GROUP BY i.total_rows, i.refused_reason`,
          [orgId, import_id, identity.userId],
        );
        if (!rows.length) return null;
        const failures = await client.query<{ reason: string; count: number }>(
          `SELECT coalesce(error, 'Unknown error') AS reason, count(*)::integer AS count
           FROM sales.import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           GROUP BY error ORDER BY count(*) DESC, error LIMIT 6`,
          [orgId, import_id],
        );
        return { row: rows[0], failures: failures.rows };
      });
      if (!status) return failed("Import not found for this user.");
      const { row, failures } = status;
      const structuredContent = {
        import_id,
        total_rows: row.total_rows,
        done_rows: row.done_rows,
        failed_rows: row.failed_rows,
        pending_rows: row.pending_rows,
        finished: row.pending_rows === 0,
        refused_reason: row.refused_reason,
        failures: failures.slice(0, 5),
        failures_truncated: failures.length > 5,
      };
      return markUntrusted(succeeded(structuredContent, JSON.stringify(structuredContent)));
    } catch {
      return failed("The import status is unavailable. Try again shortly.");
    }
  });
}
