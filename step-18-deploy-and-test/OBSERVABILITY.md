# Observability: where to look when something breaks

The server writes three kinds of evidence: structured logs, traces, and an
audit table in Neon. Workers Logs also keeps request metrics. This page says
where each one lives and what to search for.

Observability is configured in `wrangler.jsonc`:

```jsonc
"observability": {
  "enabled": true,
  "head_sampling_rate": 1,
  "logs": { "invocation_logs": true, "head_sampling_rate": 1 },
  "traces": { "enabled": true, "head_sampling_rate": 1 }
}
```

`head_sampling_rate: 1` keeps every request. Lower it only if the volume (and
cost) grows beyond what you need to debug.

## 1. Tool-call logs

Every tool call goes through `attachAuditLog` in `src/security.ts`, which wraps
the handler in a span and prints one JSON line:

```json
{"event":"tool_call","tool":"list_orders","outcome":"ok","org":"org:6f1c...","user":"user_abc","duration_ms":42,"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736"}
```

| Field | Meaning |
| --- | --- |
| `event` | Always `tool_call` for these lines; `audit_write_failed` if the audit insert fails |
| `tool` | The registered tool name |
| `outcome` | `ok`, `error` (the tool returned `isError`), `confirmation_required`, or `exception` (the handler threw) |
| `error_type` | `tool_error`, or the exception's name for a thrown error |
| `org` | `org:<company id>`, the verified company |
| `user` | The verified user ID |
| `duration_ms` | Handler time, including database and queue/workflow calls |
| `trace_id` | The trace this call belongs to. Paste it into the trace search |
| `error` | A short, redacted message, only for exceptions |

Arguments and results are deliberately not logged. That keeps secrets and
personal data out of logs, and it means a log line can be shared safely with a
client.

Where to read them:

- Cloudflare dashboard → **Workers & Pages** → **learn-mcp-step-18** →
  **Logs**. Filter with `event = "tool_call"` and then by `tool` or `org`.
- From a terminal, as a fallback: `npx wrangler tail learn-mcp-step-18 --format json`.
- The MCP Inspector does not show Worker logs; use the dashboard.

## 2. Traces

Custom spans wrap the cross-service calls:

| Span name | Where | Attributes |
| --- | --- | --- |
| `mcp.tool <tool name>` | `src/security.ts`, every tool | `mcp.tool.name`, `tenant.id` |
| `db.transaction` | `src/tenant.ts`, every tenant-scoped transaction | `db.system`, `tenant.id` |
| `queue.send sales.import` | `src/imports.ts` | `messaging.system`, `tenant.id`, `import.id` |
| `queue.send sales.events` | `src/event-delivery.ts` | `messaging.system`, `tenant.id`, `event.count` |
| `workflow.create sales.report` | `src/reports.ts`, `src/report-tasks.ts` | `workflow.name`, `tenant.id`, `report.id` |

Each span records the exception and sets an error status when the work throws,
so a failed call is visible without reading the body.

Where to read them:

1. Open the tool-call log line and copy its `trace_id`.
2. Cloudflare dashboard → **learn-mcp-step-18** → **Traces**.
3. Search for that trace ID and open the trace. You should see the tool span,
   then the database, queue or workflow span it called, in order.

The trace shows timing as well as structure, so it answers "which part was
slow?" without adding more logs.

## 3. Metrics

The same dashboard page has the Worker's metrics: requests, errors, CPU time
and duration. Useful normal ranges for this step:

- A read tool such as `get_sales_summary` is normally tens to a few hundred
  milliseconds; a cold start adds some.
- A 401 count rising usually means a connector's token expired or a client
  was pointed at the wrong URL, not a code bug.
- A jump in `outcome = "exception"` with the same `tool` is the first thing to
  look at after a deploy.

## 4. The audit table

Tools that change data, and tools that ask for confirmation, also write a row
to `sales.audit_log` (inside the tenant transaction):

```sql
SELECT tool, outcome, created_at, duration_ms
FROM sales.audit_log
WHERE org_id = $1
ORDER BY created_at DESC
LIMIT 50;
```

Administrators can read the same rows through the `list_audit_log` tool.
Read-only tools are logged but not audited. The audit table is append-only,
forced under row-level security, and every row carries `org_id`.

Use the audit table when you need durable evidence (who changed what and how
long it took) and the logs when you need the request around it (`trace_id`,
error type). Logs expire; the audit table does not until you clean it up.

## 5. Common problems and where to start

| Symptom | Look at | Likely cause |
| --- | --- | --- |
| The model stops choosing a tool | `evals/results.md` and the tool description | A description change made two tools overlap, or the tool name is unclear |
| A call returns a confirmation instead of doing the work | `outcome = "confirmation_required"`, then the retry's audit row | The client cannot elicit; the caller has to send the sealed `confirmation_token` back |
| Cross-company data appears | The `tenant` and `org` fields, then the RLS isolation suite | A query outside `forTenant()`, or a table missing forced RLS |
| A queue import is stuck | Queue metrics and the dead-letter queue (step 12), then `get_import_status` | A poison message exhausted its retries |
| A report never finishes | The Workflow instance in the dashboard, then `get_report_status` | A step failed after its retries; the Workflow records the error |
| A tool is slow | The trace's `db.transaction` span | A missing index, or a query that scans too much; add pagination |
| 401 in the client | Worker metrics and the connector settings | Expired token, or the client points at an old step's URL |

## Privacy and retention

- Do not add arguments, results, tokens or connection strings to logs.
  `redactSecrets()` catches the obvious shapes; it is a safety net, not a
  licence to log sensitive values.
- Worker logs follow your Cloudflare plan's retention. The audit table follows
  your Neon plan; `docs/costs-and-cleanup.md` says what to delete when you are
  done with the bootcamp.
