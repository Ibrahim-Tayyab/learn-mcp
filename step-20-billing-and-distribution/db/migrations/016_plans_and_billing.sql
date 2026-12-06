-- Step 20 — Migration 016: plans and billing.
--
-- Three plans (free/pro/team) as global reference rows, per-company plan
-- columns on tenants, and two Stripe tables (checkout sessions, webhook
-- events). The plans table is reference data shared by every company — the
-- same three rows for all tenants — so it has NO RLS policy, the same
-- documented exception as staging.unmigrated_rows: row-level isolation
-- does not apply to a table whose rows are identical for all tenants.
-- The two Stripe tables ARE tenant-scoped and get the same forced RLS +
-- tenant_isolation treatment as the other business tables (migration
-- 005): a company can only ever read its own sessions and events.
--
-- The webhook (src/stripe.ts) arrives with only a Stripe session or
-- subscription id — no tenant context to set — so it cannot look the
-- company up through RLS. The two lookup functions below are the narrow
-- exception: SECURITY DEFINER, owned by neondb_owner (BYPASSRLS), fixed
-- search_path, and each returns ONLY (org_id, plan_id) for one exact
-- session/subscription id. They never return a row, a price, or any
-- other column, and they never take an org id as input — there is
-- nothing to enumerate. (The step-16/17 rule "audit checks query via
-- stockroom_connector, NOT the owner" is about reads that CAN carry a
-- tenant; this lookup cannot, which is exactly why the function is
-- narrow and owner-executed.)
--
-- Plan limits (upstream step-20 README + DESIGN.md): free 500 tool
-- calls/month ($0), pro 5,000 ($19/mo), team 25,000 ($49/mo). The
-- prices are stored as cents; stripe_price_id is NULL until a Stripe
-- account exists — Stripe does not support Pakistan as an account
-- country (verified live Dec 6 ~05:31 PKT on stripe.com/register), so
-- there are no test keys and the Checkout/webhook live flow is blocked.
-- The code is written and ready; the price ids are filled in when an
-- account in a Stripe-supported country exists.
--
-- RLS count: 15 -> 17 (production.test.ts). The plans table is the one
-- public table without RLS, by design (see above).
-- Connector grants: SELECT, INSERT, UPDATE on the two Stripe tables
-- (the Worker records sessions and applies webhook events); SELECT on
-- plans (every tool reads the plan); UPDATE on tenants (the webhook
-- flips plan_id / plan_status / the Stripe ids). No TRUNCATE (revoked
-- from both roles, as in 005 — RLS does not apply to TRUNCATE).

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_tool_calls INTEGER NOT NULL CHECK (monthly_tool_calls > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  stripe_price_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO plans (id, name, monthly_tool_calls, price_cents) VALUES
  ('free', 'Free', 500, 0),
  ('pro', 'Pro', 5000, 1900),
  ('team', 'Team', 25000, 4900)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans (id);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan_status TEXT NOT NULL DEFAULT 'active' CHECK (plan_status IN ('active', 'canceled'));
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;

CREATE TABLE IF NOT EXISTS stripe_checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES plans (id),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  type TEXT NOT NULL,
  stripe_created BIGINT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_stripe_events_org_created
  ON stripe_events (org_id, stripe_created DESC);

ALTER TABLE stripe_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_checkout_sessions
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_events
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE
  ON stripe_checkout_sessions
  TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE
  ON stripe_events
  TO stockroom_connector;

GRANT SELECT
  ON plans
  TO stockroom_connector;

GRANT UPDATE
  ON tenants
  TO stockroom_connector;

REVOKE TRUNCATE ON stripe_checkout_sessions
  FROM stockroom_connector, CURRENT_USER;

REVOKE TRUNCATE ON stripe_events
  FROM stockroom_connector, CURRENT_USER;

-- Narrow owner-executed lookups for the Stripe webhook (see header).
-- Each returns only (org_id, plan_id) for one exact id; nothing else.
CREATE OR REPLACE FUNCTION lookup_company_for_session(p_session_id TEXT)
RETURNS TABLE (org_id TEXT, plan_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.org_id, s.plan_id
  FROM stripe_checkout_sessions s
  WHERE s.session_id = p_session_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION lookup_company_for_subscription(p_subscription_id TEXT)
RETURNS TABLE (org_id TEXT, plan_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.org_id, t.plan_id
  FROM tenants t
  WHERE t.stripe_subscription_id = p_subscription_id
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION lookup_company_for_session(TEXT) TO stockroom_connector;
GRANT EXECUTE ON FUNCTION lookup_company_for_subscription(TEXT) TO stockroom_connector;
