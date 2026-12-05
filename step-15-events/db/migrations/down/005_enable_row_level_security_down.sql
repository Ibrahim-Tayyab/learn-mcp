-- Down-migration for 005 (dev/test databases only, by hand, in reverse
-- order: 005 first, then 004). Drops the tenant policies and turns RLS
-- off again. The TRUNCATE revokes are NOT restored here: the owner
-- holds TRUNCATE implicitly anyway, and the connector role never had
-- it granted — re-apply 005 to get the revokes back. Delete the
-- schema_migrations row for 005 by hand afterwards (or the runner
-- refuses to re-apply it).

DROP POLICY IF EXISTS tenant_isolation ON staging.flat_sales;
ALTER TABLE staging.flat_sales NO FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON order_items;
ALTER TABLE order_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON orders;
ALTER TABLE orders NO FORCE ROW LEVEL SECURITY;
ALTER TABLE orders DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON products;
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
ALTER TABLE products DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON categories;
ALTER TABLE categories NO FORCE ROW LEVEL SECURITY;
ALTER TABLE categories DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON customers;
ALTER TABLE customers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE customers DISABLE ROW LEVEL SECURITY;
