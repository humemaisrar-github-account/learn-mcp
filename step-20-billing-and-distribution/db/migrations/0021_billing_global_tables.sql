-- Billing global tables (step 20 follow-up).
--
-- sales.plans is a global catalog and sales.stripe_events holds Stripe event
-- ids and outcomes with no company column. Both stay outside row-level
-- security by design, so the RLS matrix names them as the only tables without
-- tenant rows. They still must not grant TRUNCATE, and the connector reaches
-- stripe_events only through the SECURITY DEFINER functions.
REVOKE TRUNCATE ON sales.plans, sales.stripe_events FROM PUBLIC;
REVOKE TRUNCATE ON sales.plans, sales.stripe_events FROM stockroom_step17_connector;
REVOKE ALL ON sales.stripe_events FROM PUBLIC, stockroom_step17_connector;
DO $truncate$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON sales.plans, sales.stripe_events FROM %I', current_user);
END
$truncate$;
