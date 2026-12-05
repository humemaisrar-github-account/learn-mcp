CREATE SCHEMA staging;
CREATE TABLE staging.flat_sales (
  org_id text NOT NULL, order_id integer NOT NULL, line_no integer NOT NULL,
  ordered_on date NOT NULL, customer_id integer NOT NULL, customer_name text NOT NULL,
  email text NOT NULL, city text NOT NULL, items jsonb NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no),
  CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0)
);

-- Distribute repeat customers and different products across a full sample year.
INSERT INTO staging.flat_sales
SELECT 'stockroom-demo', sale, 1, DATE '2025-01-01' + (sale - 1),
       customer, 'Customer ' || customer, 'customer' || customer || '@example.test',
       CASE WHEN sale = 25 THEN 'Lahore' ELSE (ARRAY['Karachi','Islamabad','Multan','Rawalpindi'])[1 + customer % 4] END,
       jsonb_build_array(jsonb_build_object('product_id', product, 'name', 'Product ' || product,
         'category', (ARRAY['Packaging','Pantry','Cleaning'])[1 + product % 3],
         'quantity', 1 + sale % 6, 'unit_price', 25 + product * 5))
       || CASE WHEN sale % 40 = 0 THEN
         jsonb_build_array(jsonb_build_object('product_id', 99, 'name', 'Shipping labels',
           'category', 'Packaging', 'quantity', 2, 'unit_price', 12))
          ELSE '[]'::jsonb END
FROM generate_series(1, 365) AS sales(sale)
CROSS JOIN LATERAL (SELECT 1 + (sale - 1) % 24 AS customer, 1 + (sale - 1) % 18 AS product) AS ids;
