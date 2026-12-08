-- Security hardening (step 16).
--
-- The step 16 branches were copied from step 15, whose connector role still
-- holds the grants here. From now on exactly one role reads this step's data.
-- The new role repeats the step 15 grants, so the application's permissions
-- stay the same, and the audit log is append-only for the connector.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step16_connector') THEN
    CREATE ROLE stockroom_step16_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step15_connector') THEN
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step15_connector');
    EXECUTE format('REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step15_connector');
  END IF;
END
$grants$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step16_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step16_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step16_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step16_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step16_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step16_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step16_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step16_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step16_connector;
GRANT INSERT, UPDATE ON sales.reports TO stockroom_step16_connector;
GRANT INSERT ON sales.events, sales.threshold_events TO stockroom_step16_connector;
GRANT INSERT ON sales.draft_submissions TO stockroom_step16_connector;
GRANT UPDATE (queued_at) ON sales.events TO stockroom_step16_connector;
GRANT USAGE ON SEQUENCE sales.events_seq TO stockroom_step16_connector;

-- One row per tool call that changes data or is refused. Reads are logged to
-- the platform's structured logs instead, so a busy read path pays nothing.
CREATE TABLE sales.audit_log (
  audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id text NOT NULL,
  user_id text NOT NULL,
  tool text NOT NULL CHECK (char_length(tool) <= 100),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'confirmation_required', 'exception')),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_page ON sales.audit_log (org_id, created_at DESC, audit_id DESC);

ALTER TABLE sales.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT INSERT, SELECT ON sales.audit_log TO stockroom_step16_connector;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA sales TO stockroom_step16_connector;
