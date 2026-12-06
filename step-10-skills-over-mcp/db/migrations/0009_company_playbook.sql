-- A role per step keeps each step's database readable by exactly one connector.
-- Roles are project-wide in Neon, so creating it twice (shared and enterprise databases) must be safe.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step10_connector') THEN
    CREATE ROLE stockroom_step10_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- Admin-written text that the server renders into that company's skill.
-- Length limits live here as well as in the tool's Zod schema: the schema gives a clear tool error,
-- the CHECK keeps a direct write from breaking the skill's promise.
CREATE TABLE sales.company_playbook (
  org_id text PRIMARY KEY,
  sales_target text NOT NULL CHECK (char_length(sales_target) BETWEEN 1 AND 300),
  product_terms text NOT NULL CHECK (char_length(product_terms) BETWEEN 1 AND 1000),
  sign_off text NOT NULL CHECK (char_length(sign_off) BETWEEN 1 AND 500),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sales.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON sales.company_playbook FROM PUBLIC, CURRENT_USER;

-- Step 08 added these two tables after 0005's TRUNCATE sweep, so they kept the
-- owner's implicit TRUNCATE. The RLS matrix treats that as a broken boundary.
REVOKE TRUNCATE ON sales.policy_documents, sales.policy_passages FROM PUBLIC, CURRENT_USER;

-- This database is a copy of step 09's branch, so the previous step's role still holds grants here.
-- Drop them: from now on exactly one connector role reads this step's data.
REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step09_connector;
REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step09_connector;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step10_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step10_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step10_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step10_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step10_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step10_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step10_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step10_connector;
