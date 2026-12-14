-- Each section runs on an isolated Step 19 database with the demo data.
BEGIN;
DO $check$
DECLARE
  global_table text;
  -- Global billing tables hold no company column and no tenant rows by
  -- design, so they are the only tables expected to have no row-level
  -- security. Everything else in sales and staging must have forced RLS.
  global_tables text[] := ARRAY['sales.plans', 'sales.stripe_events'];
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step17_connector'
      AND NOT (rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb)
  ) THEN
    RAISE EXCEPTION 'The connector role can bypass its intended privileges';
  END IF;

  FOREACH global_table IN ARRAY global_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE format('%I.%I', n.nspname, c.relname) = global_table AND c.relkind = 'r'
    ) THEN
      RAISE EXCEPTION 'Global billing table % is missing', global_table;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE format('%I.%I', table_schema, table_name) = global_table
        AND column_name = 'org_id'
    ) THEN
      RAISE EXCEPTION '% should hold no tenant rows', global_table;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('sales', 'staging') AND c.relkind = 'r'
      AND format('%I.%I', n.nspname, c.relname) <> ALL (global_tables)
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
  ) THEN
    RAISE EXCEPTION 'A business table is missing forced RLS';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('sales', 'staging') AND c.relkind = 'r'
      AND (has_table_privilege('stockroom_step17_connector', c.oid, 'TRUNCATE')
        OR has_table_privilege(current_user, c.oid, 'TRUNCATE'))
  ) THEN
    RAISE EXCEPTION 'A table grants TRUNCATE';
  END IF;

  IF has_table_privilege('stockroom_step17_connector', 'sales.stripe_events', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'The connector must reach sales.stripe_events only through its functions';
  END IF;
END
$check$;
ROLLBACK;

-- CONNECTOR SECTION
BEGIN;
DO $matrix$
DECLARE
  business_table regclass;
  visible_rows bigint;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.customers'::regclass, 'sales.categories'::regclass, 'sales.products'::regclass,
    'sales.orders'::regclass, 'sales.order_items'::regclass, 'staging.flat_sales'::regclass
  ] LOOP
    PERFORM set_config('app.tenant_id', '', true);
    EXECUTE format('SELECT count(*) FROM %s', business_table) INTO visible_rows;
    IF visible_rows <> 0 THEN RAISE EXCEPTION '% exposes rows with no tenant', business_table; END IF;
    PERFORM set_config('app.tenant_id', 'stockroom-demo', true);
    EXECUTE format('SELECT count(*) FROM %s', business_table) INTO visible_rows;
    IF visible_rows = 0 THEN RAISE EXCEPTION '% has no demo rows', business_table; END IF;
    PERFORM set_config('app.tenant_id', 'matrix-empty-company', true);
    EXECUTE format('SELECT count(*) FROM %s', business_table) INTO visible_rows;
    IF visible_rows <> 0 THEN RAISE EXCEPTION '% exposes demo rows to another tenant', business_table; END IF;
  END LOOP;

  BEGIN
    INSERT INTO sales.orders (org_id, order_id, ordered_on, customer_id)
      VALUES ('stockroom-demo', 2147483647, DATE '2025-01-01', 1);
    RAISE EXCEPTION 'WITH CHECK did not block a cross-company order';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
      VALUES ('stockroom-demo', 1, 2147483647, 1, 1, 1);
    RAISE EXCEPTION 'WITH CHECK did not block a cross-company order item';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$matrix$;
ROLLBACK;
