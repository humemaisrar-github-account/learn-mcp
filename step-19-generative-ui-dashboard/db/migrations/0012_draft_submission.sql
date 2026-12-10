CREATE TABLE sales.draft_submissions (
  org_id text NOT NULL,
  draft_id uuid NOT NULL,
  order_id integer NOT NULL,
  lines integer NOT NULL,
  total numeric NOT NULL,
  PRIMARY KEY (org_id, draft_id),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id)
);
ALTER TABLE sales.draft_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.draft_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.draft_submissions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON sales.draft_submissions FROM PUBLIC, CURRENT_USER;
GRANT SELECT, INSERT ON sales.draft_submissions TO stockroom_step12_connector;
