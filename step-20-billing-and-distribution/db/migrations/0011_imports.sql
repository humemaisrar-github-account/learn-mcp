-- Background order imports, and the one connector role that may read and write them.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step12_connector') THEN
    CREATE ROLE stockroom_step12_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
  END IF;
END
$role$;

-- These branches were copied from step 11, whose connector role still holds grants here.
-- From now on exactly one connector role reads this step's data.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step11_connector') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step11_connector;
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step11_connector;
  END IF;
END
$grants$;

CREATE TABLE sales.imports (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  created_by text NOT NULL,
  total_rows integer NOT NULL CHECK (total_rows > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  refused_reason text,
  PRIMARY KEY (org_id, import_id)
);

-- One row per CSV row. The primary key is what makes a retried message safe:
-- the consumer can only claim a row that is still pending, once.
CREATE TABLE sales.import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  order_id integer,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES sales.imports (org_id, import_id) ON DELETE CASCADE
);
CREATE INDEX import_rows_status ON sales.import_rows (org_id, import_id, status);

DO $rls$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.imports'::regclass, 'sales.import_rows'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
       USING (org_id = current_setting(''app.tenant_id'', true))
       WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table
    );
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_step12_connector', business_table);
  END LOOP;
END
$rls$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step12_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step12_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step12_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages, sales.company_playbook TO stockroom_step12_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step12_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step12_connector;
GRANT UPDATE (sales_target, product_terms, sign_off, updated_at) ON sales.company_playbook TO stockroom_step12_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step12_connector;
GRANT INSERT, UPDATE ON sales.imports, sales.import_rows TO stockroom_step12_connector;
