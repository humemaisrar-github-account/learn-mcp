-- Billing webhook lookups (step 20 follow-up).
--
-- The lookup functions in 0020 run as the migration owner, and forced RLS
-- applies to the owner too unless the role has BYPASSRLS. Neon's owner does;
-- a plain PostgreSQL owner may not, which left the webhook unable to find the
-- company (and the company stuck on free). These SELECT-only policies let the
-- table owner read the rows the SECURITY DEFINER functions look up. The
-- connector still sees only its tenant's rows through tenant_isolation.

CREATE POLICY webhook_lookup_owner_read ON sales.checkout_sessions
  FOR SELECT
  USING (current_user = (
    SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'sales.checkout_sessions'::regclass
  ));

CREATE POLICY webhook_lookup_owner_read ON sales.company_plans
  FOR SELECT
  USING (current_user = (
    SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'sales.company_plans'::regclass
  ));
