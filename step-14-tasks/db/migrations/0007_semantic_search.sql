CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE ROLE stockroom_step08_connector LOGIN NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOSUPERUSER;

CREATE TABLE sales.policy_documents (
  org_id text NOT NULL,
  document_id text NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE sales.policy_passages (
  org_id text NOT NULL,
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL,
  embedding public.vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES sales.policy_documents ON DELETE CASCADE
);

ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.products ADD COLUMN description text,
  ADD COLUMN description_embedding public.vector(1024);

-- Sample catalog rows may already be present on branches copied from Step 07.
SELECT set_config('app.tenant_id', 'stockroom-demo', true);
UPDATE sales.products SET description = CASE
  WHEN product_id = 18 THEN
    'An insulated cooler for keeping temperature-sensitive inventory chilled during transport.'
  WHEN product_id = 99 THEN 'Adhesive shipping labels for marking cartons with delivery addresses and tracking codes.'
  ELSE format('%s is a catalog item in the %s category for retail and distribution.', name, category)
END WHERE description IS NULL;

CREATE INDEX policy_passages_cosine_idx ON sales.policy_passages
  USING hnsw (embedding public.vector_cosine_ops);

GRANT USAGE ON SCHEMA sales, staging TO stockroom_step08_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO stockroom_step08_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_step08_connector;
GRANT INSERT ON sales.orders, sales.order_items, sales.company_settings,
  sales.policy_documents, sales.policy_passages TO stockroom_step08_connector;
GRANT UPDATE (currency, fiscal_year_start, sales_threshold) ON sales.company_settings TO stockroom_step08_connector;
GRANT UPDATE (document_id) ON sales.policy_documents TO stockroom_step08_connector;
GRANT DELETE ON sales.policy_passages TO stockroom_step08_connector;

