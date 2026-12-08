-- Year-end sales reports, written by the generate_sales_report Workflow.
-- The role is created here and its password is set separately in each Neon project.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step13_connector') THEN
    CREATE ROLE stockroom_step13_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- These branches were copied from step 12, whose connector role still holds grants here.
-- From now on exactly one connector role reads this step's data.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step12_connector') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step12_connector;
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step12_connector;
  END IF;
END
$grants$;

-- One row per report run. The Workflow upserts on (org_id, run_id), so a retried
-- step writes the same row again instead of a second copy.
CREATE TABLE sales.reports (
  org_id text NOT NULL,
  report_id uuid NOT NULL,
  run_id uuid NOT NULL,
  created_by text NOT NULL,
  report_year integer NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'failed')),
  summary jsonb,
  approved_by text,
  failure_step text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id),
  UNIQUE (org_id, run_id)
);
CREATE INDEX reports_by_creator ON sales.reports (org_id, created_by, created_at DESC);

ALTER TABLE sales.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON sales.reports FROM PUBLIC, CURRENT_USER, stockroom_step13_connector;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step13_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step13_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step13_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step13_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step13_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step13_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step13_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step13_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step13_connector;
GRANT INSERT, UPDATE ON sales.reports TO stockroom_step13_connector;
