-- Events (step 15).
-- Every business event is written to an outbox in the same transaction as the
-- change that caused it, so a rolled-back order never sends one and a failed
-- queue send never loses one. The connector role can read and append events.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step15_connector') THEN
    CREATE ROLE stockroom_step15_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- These branches were copied from step 14, whose connector role still holds grants here.
-- From now on exactly one connector role reads this step's data.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step14_connector') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step14_connector;
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step14_connector;
  END IF;
END
$grants$;

-- One sequence for every company's events. A poll cursor is the last event_seq
-- a client saw; the gaps between companies are harmless.
CREATE SEQUENCE sales.events_seq;

CREATE TABLE sales.events (
  org_id text NOT NULL,
  event_seq bigint NOT NULL DEFAULT nextval('sales.events_seq'),
  event_id uuid NOT NULL,
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_seq),
  UNIQUE (org_id, event_id)
);
CREATE INDEX events_by_name ON sales.events (org_id, name, event_seq);

-- One row per company and month. The primary key is the deduplication: the
-- first order that passes the threshold claims the month, every later order
-- gets no row back and sends nothing. It is written in the same transaction as
-- the order, so two orders racing at the threshold cannot both win.
CREATE TABLE sales.threshold_events (
  org_id text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  total numeric(12, 2) NOT NULL,
  threshold integer NOT NULL CHECK (threshold > 0),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month)
);

DO $rls$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.events'::regclass, 'sales.threshold_events'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
       USING (org_id = current_setting(''app.tenant_id'', true))
       WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table
    );
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_step15_connector', business_table);
  END LOOP;
END
$rls$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step15_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step15_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step15_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step15_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step15_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step15_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step15_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step15_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step15_connector;
GRANT INSERT, UPDATE ON sales.reports TO stockroom_step15_connector;
GRANT INSERT ON sales.events, sales.threshold_events TO stockroom_step15_connector;
GRANT USAGE ON SEQUENCE sales.events_seq TO stockroom_step15_connector;
