-- Down-migration for 002_create_normalized_tables.sql.
-- Drops the five normalized tables in reverse dependency order
-- (order_items first — it references orders and products).
-- Dev branches and test databases only.

DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS customers;
