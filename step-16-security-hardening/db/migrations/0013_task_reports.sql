-- Sales reports as MCP tasks (step 14).
-- A report now covers any run of whole months, and waits for its asker's
-- confirmation before reading more than a year.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step14_connector') THEN
    CREATE ROLE stockroom_step14_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- These branches were copied from step 13, whose connector role still holds grants here.
-- From now on exactly one connector role reads this step's data.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step13_connector') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step13_connector;
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step13_connector;
  END IF;
END
$grants$;

-- The period a report covers. Year-end reports keep 12 months from January.
ALTER TABLE sales.reports ADD COLUMN from_month date;
ALTER TABLE sales.reports ADD COLUMN month_count integer;
ALTER TABLE sales.reports ADD COLUMN progress_note text;
UPDATE sales.reports
SET from_month = make_date(report_year, 1, 1), month_count = 12
WHERE from_month IS NULL;
ALTER TABLE sales.reports ALTER COLUMN from_month SET NOT NULL;
ALTER TABLE sales.reports ALTER COLUMN month_count SET NOT NULL;
ALTER TABLE sales.reports
  ADD CONSTRAINT reports_month_count_range CHECK (month_count BETWEEN 1 AND 24);

-- A report waits in 'confirming' while its asker decides about a long period,
-- and 'cancelled' when the asker, an admin or a missing membership ends it.
ALTER TABLE sales.reports DROP CONSTRAINT reports_status_check;
ALTER TABLE sales.reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'confirming', 'awaiting_approval', 'published', 'refused', 'failed', 'cancelled'));

REVOKE TRUNCATE ON sales.reports FROM PUBLIC, CURRENT_USER, stockroom_step14_connector;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step14_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step14_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step14_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step14_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step14_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step14_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step14_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step14_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step14_connector;
GRANT INSERT, UPDATE ON sales.reports TO stockroom_step14_connector;
