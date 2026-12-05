# Stockroom tenancy decision

| Model | Isolation | Costs and operations | Backups and compliance |
| --- | --- | --- | --- |
| Shared tables with forced RLS | Policies and company-qualified keys isolate rows inside the same schema. Tenants share compute capacity. | One schema migration per shared database and low per-tenant overhead. Watch for noisy neighbours. | Restoring one company needs a tenant-scoped export or restore script. |
| Schema per company | Separate namespaces share the same database and compute. Roles and search paths need careful configuration. | Schema migrations fan out over every company. The operational cost grows with tenant count. | A schema can be exported separately. Backup and compute boundaries still follow the database. |
| Dedicated Neon database | A separate endpoint and credential isolate an enterprise company. A separate project can also separate compute and operational policies. | Extra connection configurations and migrations per database. Provisioning and monitoring are per company. | A dedicated database is easier to restore separately. Choose a project and region that meet the customer's requirements. |

Use shared tables with forced RLS by default and a dedicated database for enterprise companies that need operational isolation. Apply the same numbered migrations on both tiers. Keep the company in keys and keep RLS enabled even on dedicated databases. [Neon multitenancy guide](https://neon.com/docs/guides/multitenancy)

## Tenant context and data access

- The existing OAuth company picker selects one company for the token. Each MCP request rechecks current D1 membership and role, then resolves the isolation tier. Reconnecting issues a token for another company.
- The database router is the only place that chooses a Hyperdrive binding. An unknown or unconfigured dedicated route fails closed. Sales tools use a transaction-scoped company ID and explicit company filters.
- Settings use company-scoped KV keys and database rows. Future Durable Objects and asynchronous messages derive their scope from the same verified context.
- Invitations require a signed-in user whose verified email matches the invitation. This step sends no email. Optional per-company SSO is outside the initial build.
- Logs and tool errors must omit customer rows, credentials and connection details. The existing server exposes no tenant-specific resources or prompts.

## Verification

The dedicated Step 07 D1 database has the auth and tenant registry migrations. TypeScript and 14 Workers tests passed. The initial tests cover membership removal, admin demotion, shared and dedicated routing, missing dedicated bindings, and collisions in tenant-scoped keys.

Step 07 has a shared Neon branch and development child, a separate enterprise Neon project, two Hyperdrive bindings with full TLS verification and query caching disabled, and its own D1 and KV resources. All numbered migrations were applied to the three database targets.

TypeScript and 16 Workers tests passed, including overlapping OAuth choices, company membership changes, verified email invitation acceptance and tenant routing. The Postgres checks passed for physical database routing, role-based settings changes, forced RLS without a company predicate and guessed order IDs.

The first parallel browser test revealed that two OAuth requests could read the same browser session's active company. The fix stores a short-lived company choice for each OAuth flow and rechecks membership at consent. The deployed regression ran two overlapping authorizations with the same browser cookie. Each token reported its independently selected company. The shared token could read order 365, while the dedicated member token could neither read that order nor update settings.
