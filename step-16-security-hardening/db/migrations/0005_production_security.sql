CREATE ROLE stockroom_step06_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;

ALTER TABLE sales.products ADD COLUMN current_price numeric(12,2);
UPDATE sales.products p
SET current_price = (
  SELECT i.unit_price FROM sales.order_items i
  JOIN sales.orders o USING (org_id, order_id)
  WHERE i.org_id = p.org_id AND i.product_id = p.product_id
  ORDER BY o.ordered_on DESC, i.order_id DESC, i.line_no DESC LIMIT 1
);
ALTER TABLE sales.products ALTER COLUMN current_price SET NOT NULL,
  ADD CHECK (current_price >= 0);
CREATE INDEX orders_page ON sales.orders (org_id, ordered_on DESC, order_id DESC);
CREATE INDEX order_items_product ON sales.order_items (org_id, product_id, order_id);

DO $rls$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.customers'::regclass, 'sales.categories'::regclass,
    'sales.products'::regclass, 'sales.orders'::regclass,
    'sales.order_items'::regclass, 'staging.flat_sales'::regclass,
    'staging.order_headers'::regclass, 'staging.order_lines'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
       USING (org_id = current_setting(''app.tenant_id'', true))
       WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table
    );
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_step06_connector', business_table);
  END LOOP;
END
$rls$;

ALTER VIEW staging.atomic_sales SET (security_invoker = true);
REVOKE ALL ON SCHEMA sales, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA sales, staging TO stockroom_step06_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step06_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step06_connector;
GRANT INSERT ON sales.orders, sales.order_items TO stockroom_step06_connector;
