CREATE TABLE sales.customers (
  org_id text NOT NULL, customer_id integer NOT NULL, name text NOT NULL, email text NOT NULL, city text NOT NULL,
  PRIMARY KEY (org_id, customer_id), UNIQUE (org_id, email)
);
CREATE TABLE sales.categories (
  org_id text NOT NULL, category text NOT NULL, PRIMARY KEY (org_id, category)
);
CREATE TABLE sales.products (
  org_id text NOT NULL, product_id integer NOT NULL, name text NOT NULL, category text NOT NULL,
  PRIMARY KEY (org_id, product_id), FOREIGN KEY (org_id, category) REFERENCES sales.categories
);
CREATE TABLE sales.orders (
  org_id text NOT NULL, order_id integer NOT NULL, ordered_on date NOT NULL, customer_id integer NOT NULL,
  PRIMARY KEY (org_id, order_id), FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers
);
CREATE TABLE sales.order_items (
  org_id text NOT NULL, order_id integer NOT NULL, line_no integer NOT NULL, product_id integer NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0), unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders,
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products
);

-- The first observed address is the canonical fixture value.
INSERT INTO sales.customers
SELECT DISTINCT ON (org_id, customer_id) org_id, customer_id, customer_name, email, city
FROM staging.order_headers ORDER BY org_id, customer_id, ordered_on, order_id;
INSERT INTO sales.categories SELECT DISTINCT org_id, category FROM staging.order_lines;
INSERT INTO sales.products
SELECT DISTINCT ON (org_id, product_id) org_id, product_id, product_name, category
FROM staging.order_lines ORDER BY org_id, product_id, order_id, line_no;
INSERT INTO sales.orders SELECT org_id, order_id, ordered_on, customer_id FROM staging.order_headers;
INSERT INTO sales.order_items SELECT org_id, order_id, line_no, product_id, quantity, unit_price FROM staging.order_lines;
