# Changelog

## 1.0.0 — 2026-12-11

First release of Stockroom Inventory, the capstone MCP app.

- Sign-in with companies, staff and manager roles, resolved and re-checked on
  every request.
- Inventory in Neon under forced row-level security: suppliers, products,
  stock movements, purchase orders and lines, and a company playbook.
- Core tools: product search, stock levels, suppliers, purchase orders
  (create, approve, receive, read), and the KPI dashboard.
- Screens chosen by intent: stock table, reorder form, purchase-order card and
  KPI dashboard.
- Skills over MCP: the shared `weekly-reorder-review` skill and the
  per-company `company-playbook` skill.
- Per-user purchase-order drafts and a 20-writes-per-minute limit in a Durable
  Object.
- Sealed confirmations for approval, playbook changes and member management;
  append-only audit log; untrusted-text marking; secret redaction.
- Staging and production Workers, CI, this changelog, `RELEASE.md` and the
  handover documents (`NOTES.md`, `CLIENT.md`, `SECURITY.md`,
  `ARCHITECTURE.md`).
