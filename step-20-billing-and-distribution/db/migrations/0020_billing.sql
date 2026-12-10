-- Billing (step 20).
--
-- Plans are a global catalog. company_plans and checkout_sessions are tenant
-- data under forced row-level security. Stripe event ids are deduplicated in a
-- global table that the connector reaches only through the narrow SECURITY
-- DEFINER functions below; the definer (the migration owner) has BYPASSRLS, so
-- it can read one lookup row without the connector ever seeing another
-- company's rows.

CREATE TABLE sales.plans (
  plan_id text PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  name text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  calls_per_month integer NOT NULL CHECK (calls_per_month > 0),
  report_units_per_month integer NOT NULL CHECK (report_units_per_month > 0),
  stripe_price_id text UNIQUE,
  sort_order integer NOT NULL
);

-- Limits start from what a call costs to run, so the price covers the usage.
-- One report unit is one month of report data; a year-long report uses 12.
INSERT INTO sales.plans (plan_id, name, price_cents, calls_per_month, report_units_per_month, stripe_price_id, sort_order)
VALUES
  ('free', 'Starter', 0, 100, 12, NULL, 1),
  ('pro', 'Pro', 2900, 2000, 240, NULL, 2),
  ('team', 'Team', 9900, 10000, 1200, NULL, 3);

CREATE TABLE sales.company_plans (
  org_id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES sales.plans (plan_id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id text,
  stripe_subscription_id text UNIQUE,
  -- The created time of the newest Stripe event applied here. An older event
  -- that arrives late changes nothing.
  last_event_created bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sales.checkout_sessions (
  session_id text PRIMARY KEY,
  org_id text NOT NULL,
  plan_id text NOT NULL REFERENCES sales.plans (plan_id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz
);
CREATE INDEX checkout_sessions_by_org ON sales.checkout_sessions (org_id, created_at DESC);

-- No tenant data beyond the event itself. The connector has no direct access.
CREATE TABLE sales.stripe_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  event_created bigint NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  outcome text
);

-- Every company that already has sales starts on the free plan. A company
-- without a row is treated as free and gets one on its first read.
INSERT INTO sales.company_plans (org_id, plan_id)
SELECT DISTINCT org_id, 'free' FROM sales.orders
ON CONFLICT (org_id) DO NOTHING;

DO $rls$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.company_plans'::regclass, 'sales.checkout_sessions'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
       USING (org_id = current_setting(''app.tenant_id'', true))
       WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table
    );
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_step17_connector', business_table);
  END LOOP;
END
$rls$;

-- The webhook has no signed-in user, so these three lookups run as the owner
-- and return only the one row the webhook already knows the ID of.
CREATE FUNCTION sales.claim_stripe_event(p_event_id text, p_event_type text, p_event_created bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sales, pg_temp AS $$
BEGIN
  INSERT INTO sales.stripe_events (event_id, event_type, event_created)
  VALUES (p_event_id, p_event_type, p_event_created)
  ON CONFLICT (event_id) DO NOTHING;
  RETURN FOUND;
END
$$;

CREATE FUNCTION sales.finish_stripe_event(p_event_id text, p_outcome text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = sales, pg_temp AS $$
  UPDATE sales.stripe_events SET outcome = left(p_outcome, 100) WHERE event_id = p_event_id;
$$;

-- If handling fails, drop the unfinished claim so Stripe's retry is processed
-- instead of being mistaken for a duplicate.
CREATE FUNCTION sales.release_stripe_event(p_event_id text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = sales, pg_temp AS $$
  DELETE FROM sales.stripe_events WHERE event_id = p_event_id AND outcome IS NULL;
$$;

CREATE FUNCTION sales.company_for_checkout_session(p_session_id text)
RETURNS TABLE (org_id text, plan_id text, created_by text)
LANGUAGE sql SECURITY DEFINER SET search_path = sales, pg_temp AS $$
  SELECT c.org_id, c.plan_id, c.created_by
  FROM sales.checkout_sessions c
  WHERE c.session_id = p_session_id AND c.consumed_at IS NULL;
$$;

CREATE FUNCTION sales.company_for_stripe_subscription(p_subscription_id text)
RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = sales, pg_temp AS $$
  SELECT p.org_id FROM sales.company_plans p WHERE p.stripe_subscription_id = p_subscription_id LIMIT 1;
$$;

REVOKE ALL ON FUNCTION sales.claim_stripe_event(text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION sales.finish_stripe_event(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION sales.release_stripe_event(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION sales.company_for_checkout_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION sales.company_for_stripe_subscription(text) FROM PUBLIC;

GRANT SELECT ON sales.plans TO stockroom_step17_connector;
GRANT SELECT, INSERT, UPDATE ON sales.company_plans, sales.checkout_sessions TO stockroom_step17_connector;
GRANT EXECUTE ON FUNCTION sales.claim_stripe_event(text, text, bigint) TO stockroom_step17_connector;
GRANT EXECUTE ON FUNCTION sales.finish_stripe_event(text, text) TO stockroom_step17_connector;
GRANT EXECUTE ON FUNCTION sales.release_stripe_event(text) TO stockroom_step17_connector;
GRANT EXECUTE ON FUNCTION sales.company_for_checkout_session(text) TO stockroom_step17_connector;
GRANT EXECUTE ON FUNCTION sales.company_for_stripe_subscription(text) TO stockroom_step17_connector;
