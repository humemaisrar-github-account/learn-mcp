-- Testing and observability (step 17).
--
-- The step 17 branches were copied from step 16, whose connector role still
-- holds the grants here. From now on exactly one role reads this step's data.
-- The new role repeats the step 16 grants, so the application's permissions
-- stay the same, and the audit log stays append-only for the connector.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step17_connector') THEN
    CREATE ROLE stockroom_step17_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step16_connector') THEN
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step16_connector');
    EXECUTE format('REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step16_connector');
  END IF;
END
$grants$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step17_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step17_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step17_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step17_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step17_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step17_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step17_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step17_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step17_connector;
GRANT INSERT, UPDATE ON sales.reports TO stockroom_step17_connector;
GRANT INSERT ON sales.events, sales.threshold_events TO stockroom_step17_connector;
GRANT INSERT ON sales.draft_submissions TO stockroom_step17_connector;
GRANT UPDATE (queued_at) ON sales.events TO stockroom_step17_connector;
GRANT USAGE ON SEQUENCE sales.events_seq TO stockroom_step17_connector;
GRANT INSERT, SELECT ON sales.audit_log TO stockroom_step17_connector;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA sales TO stockroom_step17_connector;
