// Step 20 — Stripe Checkout + webhook (src/stripe.ts).
//
// The payment half of billing. Two pieces:
//
// 1. Checkout creation (upgrade_plan): the server creates a Stripe
//    Checkout session server-side and returns its URL. No Stripe SDK
//    dependency — the calls are plain fetch to api.stripe.com, form
//    encoded, Basic auth with the test secret key. The session row is
//    recorded in Neon BEFORE the URL is returned, so the webhook can
//    find the company and the plan when the payment completes.
//
// 2. The webhook (POST /webhooks/stripe): Stripe calls it when a
//    payment or subscription changes. The signature is verified with
//    HMAC-SHA256 (WebCrypto, constant-time compare, 5-minute window),
//    the event is recorded idempotently, older events never undo newer
//    ones, and the plan change is applied inside one shared transaction
//    with the company's tenants row locked (SELECT ... FOR UPDATE), so
//    concurrent deliveries to one company serialize.
//
// BLOCKED — live verification: there is no Stripe account and no test
// secret key. Stripe does not support Pakistan as an account country
// (verified live Dec 6 ~05:31 PKT on stripe.com/register: the Country
// picker returns "No results found" for Pakistan). No account was
// submitted, no password entered, no test keys exist. This code is
// complete and ready to run, but the Checkout session creation and the
// webhook's live flow have NOT been verified against Stripe, and no
// test-mode purchase walk-through exists. When an account in a
// Stripe-supported country exists, create it in test mode, set
// STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET as Wrangler secrets, fill
// in the plans' stripe_price_id values, and run the walk-through then.
// Do NOT register under a different country (that would misrepresent
// the business's location), and NEVER use live keys.
//
// The webhook is the one route in the server with no auth of its own:
// Stripe signs it, and the signature IS the auth. The route is
// registered before /mcp in src/index.ts, and it never touches a tool.

import { queryNeon } from "./neon";
import { runSharedTransaction } from "./tenant-router";

/** Stripe API base. The secret key is a Wrangler secret, never in code. */
const STRIPE_API = "https://api.stripe.com/v1";

/**
 * The two Stripe test secrets, read from the Worker's environment.
 * They are Wrangler secrets (set with `wrangler secret put`), so the
 * generated Env type has no such properties at all — the env is taken
 * as unknown and the secrets read through a cast here, the same
 * convention as queryNeon and runSharedTransaction. Both are absent
 * until a Stripe account exists (none does yet), which is the
 * "billing not configured" state.
 */

/** How long a webhook signature stays valid (Stripe's own window). */
const SIGNATURE_TOLERANCE_SECONDS = 300;

/** The three events this server applies. Anything else is
 * acknowledged and ignored — Stripe stops retrying, and the server
 * never acts on an event type it does not understand. */
const HANDLED_EVENT_TYPES = new Set([
  "checkout.session.completed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export interface CheckoutSessionResult {
  sessionId: string;
  url: string;
}

function stripeSecretKey(env: unknown): string | null {
  const key = (env as { STRIPE_SECRET_KEY?: unknown }).STRIPE_SECRET_KEY;
  return typeof key === "string" && key.length > 0 ? key : null;
}

function stripeWebhookSecret(env: unknown): string | null {
  const secret = (env as { STRIPE_WEBHOOK_SECRET?: unknown }).STRIPE_WEBHOOK_SECRET;
  return typeof secret === "string" && secret.length > 0 ? secret : null;
}

/**
 * Create a Stripe Checkout session for a plan upgrade. Called by
 * upgrade_plan (admin only). The session row is recorded in Neon
 * BEFORE the URL is returned, so the webhook's
 * checkout.session.completed can find the company and the plan. If
 * Stripe is unconfigured (no test secret key) this throws a clear
 * "billing not configured" error — never a fake URL.
 */
export async function createCheckoutSession(
  env: unknown,
  options: {
    orgId: string;
    planId: string;
    priceId: string;
    customerId?: string | null;
    successUrl: string;
    cancelUrl: string;
  },
  fetchOverride?: typeof fetch,
): Promise<CheckoutSessionResult> {
  const secretKey = stripeSecretKey(env);
  if (!secretKey) {
    throw new Error(
      "Billing is not configured: no Stripe test secret key. " +
        "A Stripe account is needed (test mode) before upgrades can be created.",
    );
  }
  const body = new URLSearchParams();
  body.set("mode", "subscription");
  body.set("line_items[0][price]", options.priceId);
  body.set("line_items[0][quantity]", "1");
  body.set("success_url", options.successUrl);
  body.set("cancel_url", options.cancelUrl);
  body.set("metadata[org_id]", options.orgId);
  body.set("metadata[plan_id]", options.planId);
  if (options.customerId) body.set("customer", options.customerId);
  const doFetch = fetchOverride ?? fetch;
  const res = await doFetch(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${secretKey}:`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Stripe Checkout session creation failed (HTTP ${res.status}): ` +
        text.slice(0, 200),
    );
  }
  const session = (await res.json()) as {
    id: string;
    url?: string | null;
  };
  if (!session.id || !session.url) {
    throw new Error("Stripe returned a Checkout session without a URL.");
  }
  // Record the session BEFORE returning the URL: the webhook must be
  // able to find the company and plan when the payment completes.
  await runSharedTransaction(env, options.orgId, async (tx) => {
    await tx(
      "INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, $3) " +
        "ON CONFLICT (session_id) DO NOTHING",
      [session.id, options.orgId, options.planId],
    );
  });
  return { sessionId: session.id, url: session.url };
}

/**
 * Verify a Stripe webhook signature (Stripe's v1 scheme). The header
 * is `t=<timestamp>,v1=<hex>,...`; the signed payload is
 * `${timestamp}.${rawBody}`, HMAC-SHA256 with the webhook secret.
 * The timestamp must be within 5 minutes (replay protection), and the
 * comparison is constant-time (no early exit on the first differing
 * byte). Returns false for a missing header, a bad timestamp, or a
 * mismatch — the caller answers 400 either way and never says which.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!signatureHeader) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t" && value) timestamp = value;
    if (key === "v1" && value) signatures.push(value);
  }
  if (!timestamp || signatures.length === 0) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}.${rawBody}`),
  );
  const expected = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // Constant-time: compare every byte of every candidate, accumulate
  // the difference, and decide only at the end.
  for (const candidate of signatures) {
    if (candidate.length !== expected.length) continue;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= expected.charCodeAt(i) ^ candidate.charCodeAt(i);
    }
    if (diff === 0) return true;
  }
  return false;
}

/**
 * The narrow company lookup for one webhook event. The webhook
 * arrives with only a Stripe session or subscription id — no tenant
 * context to set — so the lookup goes through the SECURITY DEFINER
 * functions (migration 016), which return only (org_id, plan_id) for
 * one exact id. A plain queryNeon call (no tenant set) would see
 * nothing through RLS; the function is the deliberate, narrow
 * exception. Returns null when the id is unknown — the event is then
 * acknowledged without applying anything.
 */
async function lookupCompany(
  env: unknown,
  event: StripeEvent,
): Promise<{ orgId: string; planId: string } | null> {
  const data = event.data?.object as Record<string, unknown> | undefined;
  if (!data) return null;
  if (event.type === "checkout.session.completed") {
    const sessionId = typeof data.id === "string" ? data.id : null;
    if (!sessionId) return null;
    const rows = await queryNeon(
      env,
      "SELECT org_id, plan_id FROM lookup_company_for_session($1)",
      [sessionId],
    );
    if (rows.length === 0) return null;
    return {
      orgId: String(rows[0].org_id),
      planId: String(rows[0].plan_id),
    };
  }
  // subscription.updated / subscription.deleted: the subscription id.
  const subscriptionId =
    typeof data.id === "string" ? data.id : null;
  if (!subscriptionId) return null;
  const rows = await queryNeon(
    env,
    "SELECT org_id, plan_id FROM lookup_company_for_subscription($1)",
    [subscriptionId],
  );
  if (rows.length === 0) return null;
  return {
    orgId: String(rows[0].org_id),
    planId: String(rows[0].plan_id),
  };
}

interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data?: { object?: Record<string, unknown> };
}

/**
 * Apply one webhook event, inside one shared transaction with the
 * company's tenants row locked. The sequence:
 *
 * 1. Idempotency: INSERT the event row; a primary-key conflict means
 *    this event was already received — acknowledge without re-applying
 *    (Stripe retries deliveries, and a retry must not double-apply).
 * 2. Ordering: if a NEWER event for this company was already applied,
 *    this older one is acknowledged without applying — an out-of-order
 *    delivery must not undo a newer plan change.
 * 3. Apply: lock the tenants row (SELECT ... FOR UPDATE, so concurrent
 *    deliveries to one company serialize), update the plan columns,
 *    and stamp the event applied_at — all in the same transaction, so
 *    a failed apply leaves no half-applied event behind.
 *
 * Returns true when the event was applied, false when it was
 * acknowledged without applying (duplicate, older, unknown price).
 * Throws only on a database failure — the caller then answers 500 so
 * Stripe retries.
 */
async function applyStripeEvent(
  env: unknown,
  orgId: string,
  event: StripeEvent,
): Promise<boolean> {
  return runSharedTransaction(env, orgId, async (tx) => {
    const inserted = await tx(
      "INSERT INTO stripe_events (event_id, org_id, type, stripe_created) VALUES ($1, $2, $3, $4) " +
        "ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
      [event.id, orgId, event.type, event.created],
    );
    if (inserted.length === 0) return false; // Duplicate delivery.
    const newest = await tx(
      "SELECT max(stripe_created) AS m FROM stripe_events WHERE org_id = $1 AND applied_at IS NOT NULL",
      [orgId],
    );
    // pg returns BIGINT as a string (int8 → string by default), so a
    // `typeof m === "number"` check is always false and the ordering
    // protection never runs — found live Dec 6: an older event applied
    // and undid a newer plan change (test 4). Coerce instead.
    const rawMax = newest[0]?.m as string | number | null | undefined;
    const maxApplied =
      rawMax === null || rawMax === undefined || rawMax === ""
        ? null
        : Number(rawMax);
    if (
      maxApplied !== null &&
      !Number.isNaN(maxApplied) &&
      event.created < maxApplied
    ) {
      return false; // Older than an already-applied event: do not undo it.
    }
    const data = event.data?.object as Record<string, unknown> | undefined;
    if (event.type === "checkout.session.completed") {
      // The plan comes from the session row recorded at creation, not
      // from the event payload — the payload's metadata is untrusted
      // input, the row is what the server wrote.
      const lookedUp = await tx(
        "SELECT plan_id FROM stripe_checkout_sessions WHERE session_id = $1",
        [typeof data?.id === "string" ? data.id : ""],
      );
      if (lookedUp.length === 0) return false;
      const planId = String(lookedUp[0].plan_id);
      const customerId =
        typeof data?.customer === "string" ? data.customer : null;
      const subscriptionId =
        typeof data?.subscription === "string" ? data.subscription : null;
      await tx("SELECT org_id FROM tenants WHERE org_id = $1 FOR UPDATE", [
        orgId,
      ]);
      await tx(
        "UPDATE tenants SET plan_id = $1, plan_status = 'active', " +
          "stripe_customer_id = COALESCE($2, stripe_customer_id), " +
          "stripe_subscription_id = COALESCE($3, stripe_subscription_id), " +
          "updated_at = now() WHERE org_id = $4",
        [planId, customerId, subscriptionId, orgId],
      );
      await tx(
        "UPDATE stripe_checkout_sessions SET stripe_customer_id = COALESCE($2, stripe_customer_id), " +
          "stripe_subscription_id = COALESCE($3, stripe_subscription_id) WHERE session_id = $1",
        [typeof data?.id === "string" ? data.id : "", customerId, subscriptionId],
      );
    } else if (event.type === "customer.subscription.updated") {
      // The new plan comes from the subscription's price id, looked up
      // in the plans table — an unknown price is acknowledged without
      // applying (a price the server does not sell cannot change a plan).
      const items = data?.items as
        | { data?: { price?: { id?: string } }[] }
        | undefined;
      const priceId = items?.data?.[0]?.price?.id;
      if (typeof priceId !== "string") return false;
      const plans = await tx(
        "SELECT id FROM plans WHERE stripe_price_id = $1",
        [priceId],
      );
      if (plans.length === 0) return false;
      const planId = String(plans[0].id);
      const subscriptionId =
        typeof data?.id === "string" ? data.id : null;
      await tx("SELECT org_id FROM tenants WHERE org_id = $1 FOR UPDATE", [
        orgId,
      ]);
      await tx(
        "UPDATE tenants SET plan_id = $1, plan_status = 'active', " +
          "stripe_subscription_id = COALESCE($2, stripe_subscription_id), " +
          "updated_at = now() WHERE org_id = $3",
        [planId, subscriptionId, orgId],
      );
    } else if (event.type === "customer.subscription.deleted") {
      // Cancellation flips the plan to Free immediately and marks it
      // canceled (the README's test #6: the work stops "instead of
      // finishing on a plan the company no longer has"). New calls
      // after cancellation still work within the free limit; queued
      // work is refused by its own re-check (imports consumer, report
      // Workflow steps). The real-product alternative — keeping paid
      // access until the period ends — is a deliberate simplification,
      // recorded in NOTES.md.
      await tx("SELECT org_id FROM tenants WHERE org_id = $1 FOR UPDATE", [
        orgId,
      ]);
      await tx(
        "UPDATE tenants SET plan_id = 'free', plan_status = 'canceled', " +
          "updated_at = now() WHERE org_id = $1",
        [orgId],
      );
    } else {
      return false;
    }
    await tx(
      "UPDATE stripe_events SET applied_at = now() WHERE event_id = $1",
      [event.id],
    );
    return true;
  });
}

/**
 * Handle POST /webhooks/stripe. The response is always 200
 * {received:true} for a handled outcome — a signature failure, an
 * unknown event, a duplicate, an older event, or an unknown price all
 * stop Stripe retrying, because retrying cannot change the outcome.
 * Only a database failure answers 500 (Stripe retries, and the
 * idempotency insert makes the retry safe). The raw body is read as
 * text: the signature is computed over the exact bytes Stripe sent,
 * and parsing to JSON first would change them.
 */
export async function handleStripeWebhook(
  env: unknown,
  request: Request,
): Promise<Response> {
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const rawBody = await request.text();
  const secret = stripeWebhookSecret(env);
  if (!secret) {
    // No webhook secret configured: nothing can be verified, so refuse
    // everything rather than applying unsigned events.
    return json({ error: "webhook not configured" }, 400);
  }
  const signature = request.headers.get("Stripe-Signature");
  const valid = await verifyStripeSignature(rawBody, signature, secret);
  if (!valid) {
    return json({ error: "invalid signature" }, 400);
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  if (
    typeof event.id !== "string" ||
    typeof event.type !== "string" ||
    typeof event.created !== "number"
  ) {
    return json({ error: "invalid event" }, 400);
  }
  if (!HANDLED_EVENT_TYPES.has(event.type)) {
    return json({ received: true });
  }
  let company: { orgId: string; planId: string } | null;
  try {
    company = await lookupCompany(env, event);
  } catch (error) {
    console.error(
      "stripe webhook lookup failed:",
      error instanceof Error ? error.message : String(error),
    );
    return json({ error: "lookup failed" }, 500);
  }
  if (company === null) {
    // Unknown session/subscription: nothing to apply. Acknowledge so
    // Stripe stops retrying an event this server cannot act on.
    return json({ received: true });
  }
  try {
    await applyStripeEvent(env, company.orgId, event);
  } catch (error) {
    console.error(
      "stripe webhook apply failed:",
      error instanceof Error ? error.message : String(error),
    );
    return json({ error: "apply failed" }, 500);
  }
  return json({ received: true });
}
