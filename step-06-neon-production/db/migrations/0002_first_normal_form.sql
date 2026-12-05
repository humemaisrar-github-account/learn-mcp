CREATE VIEW staging.atomic_sales AS
SELECT f.org_id, f.order_id,
       row_number() OVER (PARTITION BY f.org_id, f.order_id ORDER BY f.line_no, item.ordinality)::integer AS line_no,
       f.ordered_on, f.customer_id, f.customer_name, f.email, f.city,
       (item.value->>'product_id')::integer AS product_id,
       item.value->>'name' AS product_name, item.value->>'category' AS category,
       (item.value->>'quantity')::integer AS quantity, (item.value->>'unit_price')::numeric(12,2) AS unit_price
FROM staging.flat_sales f
CROSS JOIN LATERAL jsonb_array_elements(f.items) WITH ORDINALITY AS item(value, ordinality);
