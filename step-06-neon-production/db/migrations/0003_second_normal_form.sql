CREATE SCHEMA sales;
CREATE TABLE staging.order_headers AS
SELECT DISTINCT ON (org_id, order_id) org_id, order_id, ordered_on, customer_id, customer_name, email, city
FROM staging.atomic_sales ORDER BY org_id, order_id, line_no;

CREATE TABLE staging.order_lines AS
SELECT org_id, order_id, line_no, product_id, product_name, category, quantity, unit_price
FROM staging.atomic_sales;
ALTER TABLE staging.order_headers ADD PRIMARY KEY (org_id, order_id);
ALTER TABLE staging.order_lines ADD PRIMARY KEY (org_id, order_id, line_no),
  ADD FOREIGN KEY (org_id, order_id) REFERENCES staging.order_headers (org_id, order_id);
