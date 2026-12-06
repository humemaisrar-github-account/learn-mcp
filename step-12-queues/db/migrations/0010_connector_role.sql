-- A role per step keeps each step's database readable by exactly one connector.
-- Roles are project-wide in Neon, so creating it twice (shared and enterprise databases) must be safe.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step11_connector') THEN
    CREATE ROLE stockroom_step11_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- When this database is copied from step 10, the previous step's role still holds grants here.
-- Drop them: from now on exactly one connector role reads this step's data.
-- A fresh database (no step 10 role) skips this step.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step10_connector') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step10_connector;
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step10_connector;
  END IF;
END
$grants$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step11_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step11_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step11_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step11_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step11_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step11_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step11_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step11_connector;
