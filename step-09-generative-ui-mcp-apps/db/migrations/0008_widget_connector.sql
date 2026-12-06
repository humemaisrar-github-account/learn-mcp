CREATE ROLE stockroom_step09_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;
GRANT USAGE ON SCHEMA sales, staging TO stockroom_step09_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step09_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step09_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages TO stockroom_step09_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step09_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step09_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step09_connector;
