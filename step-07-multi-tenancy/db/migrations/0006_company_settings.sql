CREATE ROLE stockroom_step07_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;

CREATE TABLE sales.company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start smallint NOT NULL CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold integer NOT NULL CHECK (sales_threshold BETWEEN 0 AND 1000000000)
);
ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON sales.company_settings FROM PUBLIC, CURRENT_USER;
REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_step06_connector;
REVOKE ALL ON SCHEMA sales, staging FROM stockroom_step06_connector;
GRANT USAGE ON SCHEMA sales, staging TO stockroom_step07_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step07_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step07_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings TO stockroom_step07_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step07_connector;
