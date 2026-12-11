-- Stockroom Inventory: the business schema.
--
-- Every table carries org_id and has row-level security forced, so a row is
-- visible only inside a transaction that set app.tenant_id (the company from
-- the verified token). The connector role (0002) has no BYPASSRLS.

CREATE SCHEMA IF NOT EXISTS inventory;

CREATE TABLE inventory.suppliers (
  org_id text NOT NULL,
  supplier_id integer GENERATED ALWAYS AS IDENTITY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email text CHECK (email IS NULL OR length(email) <= 254),
  lead_time_days integer NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms text CHECK (payment_terms IS NULL OR length(payment_terms) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (supplier_id)
);

CREATE TABLE inventory.products (
  org_id text NOT NULL,
  product_id integer GENERATED ALWAYS AS IDENTITY,
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 40),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  supplier_id integer NOT NULL,
  unit_price_cents integer NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 100000000),
  reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id)
);

-- Stock is never stored as a column: on-hand is the sum of these movements,
-- so every change is a row that stays in the history.
CREATE TABLE inventory.stock_movements (
  org_id text NOT NULL,
  movement_id bigint GENERATED ALWAYS AS IDENTITY,
  product_id integer NOT NULL,
  delta integer NOT NULL CHECK (delta <> 0),
  reason text NOT NULL CHECK (reason IN ('opening', 'received', 'adjustment', 'damage', 'count')),
  purchase_order_id integer,
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id) ON DELETE CASCADE
);

CREATE TABLE inventory.purchase_orders (
  org_id text NOT NULL,
  po_id integer GENERATED ALWAYS AS IDENTITY,
  supplier_id integer NOT NULL,
  status text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'received', 'cancelled')),
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  received_at timestamptz,
  PRIMARY KEY (org_id, po_id),
  UNIQUE (po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id)
);

CREATE TABLE inventory.purchase_order_lines (
  org_id text NOT NULL,
  po_id integer NOT NULL,
  product_id integer NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  UNIQUE (po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES inventory.purchase_orders (org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id)
);

CREATE TABLE inventory.company_playbook (
  org_id text PRIMARY KEY,
  reorder_rules text NOT NULL CHECK (length(reorder_rules) BETWEEN 1 AND 2000),
  approvers text NOT NULL CHECK (length(approvers) BETWEEN 1 AND 200),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inventory.audit_log (
  org_id text NOT NULL,
  audit_id bigint GENERATED ALWAYS AS IDENTITY,
  user_id text NOT NULL,
  tool text NOT NULL CHECK (length(tool) BETWEEN 1 AND 100),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'confirmation_required')),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, audit_id)
);

-- The audit log is append-only: rows can be added and read, never changed.
CREATE FUNCTION inventory.reject_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

CREATE TRIGGER audit_append_only
  BEFORE UPDATE OR DELETE ON inventory.audit_log
  FOR EACH ROW EXECUTE FUNCTION inventory.reject_audit_change();

CREATE INDEX products_org_supplier_idx ON inventory.products (org_id, supplier_id);
CREATE INDEX stock_movements_org_product_idx ON inventory.stock_movements (org_id, product_id);
CREATE INDEX purchase_orders_org_status_idx ON inventory.purchase_orders (org_id, status, created_at DESC);
CREATE INDEX audit_log_org_created_idx ON inventory.audit_log (org_id, created_at DESC);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'suppliers', 'products', 'stock_movements', 'purchase_orders',
    'purchase_order_lines', 'company_playbook', 'audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE inventory.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE inventory.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON inventory.%I
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      table_name
    );
  END LOOP;
END;
$$;
