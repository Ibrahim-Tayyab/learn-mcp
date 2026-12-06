// Step 20 tests: billing — plans, the per-call plan check, the usage
// Durable Object, get_my_plan / upgrade_plan, the Stripe webhook, and
// the queued-work plan re-checks. The README's eight billing tests are
// here (numbered in their names), plus the offline clean-failure tests
// and the upgrade_plan "billing not configured" state.
//
// The Stripe live flow is NOT tested here: the webhook tests below
// sign requests with a fake secret (STRIPE_WEBHOOK_SECRET, set by the
// test runner to a test-only value) and assert the server's signature
// verification, idempotency, ordering and plan application against the
// local database — they prove the webhook code, not a live Stripe
// account. The Checkout session creation is tested with a stub fetch
// (no network). A Stripe test-mode account DOES exist now (Stockroom
// sandbox, US, owner-authorized — Stripe does not support Pakistan as
// an account country, verified live Dec 6 ~05:31 PKT); the live
// end-to-end purchase + webhook flow is verified separately against
// the deployed worker, not in this suite. upgrade_plan's "billing not
// configured" refusal is tested as the state when no price id is set
// on the plan row.

import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  callTool,
  callToolConfirmed,
  callToolModern,
  discover,
  fetchJson,
  memberRow,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import {
  ORDER_IMPORTS_QUEUE,
  type ImportMessage,
} from "../src/imports";

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);
const webhookSecret = (
  env as unknown as { STRIPE_WEBHOOK_SECRET?: string }
).STRIPE_WEBHOOK_SECRET;
const hasWebhookSecret = Boolean(webhookSecret);

// One suffix per test-file run. The webhook fixtures (session ids,
// event ids, subscription ids) are stored in the SHARED Neon branch,
// which persists across runs — fixed ids from an earlier run would be
// treated as duplicates (idempotency) or resolve to the earlier run's
// company, so every run's fixtures must be distinct. The duplicate
// test still posts the same id twice WITHIN its run, so idempotency
// is still genuinely tested.
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

let discovery: Discovery;
let aliceId: string;
let aliceToken: string;
let aliceOrg: string;
let bobToken: string;
let bobOrg: string;
let carolToken: string;

let freshCount = 0;

/** A fresh admin user (own company) per test, so no single user hits
 * the 20-write-calls-per-minute rate limit and no test's usage count
 * leaks into another's. The first view_draft call pins the company
 * (admin) and counts 1 against the month's usage — the fill helper
 * below reads the real count, so tests never assume it. */
async function freshAdmin(): Promise<{
  id: string;
  org: string;
  token: string;
}> {
  freshCount += 1;
  const n = freshCount;
  const user = await signUp(
    `fresh-admin-${n}-billing@example.com`,
    `Fresh Admin ${n}`,
  );
  const token = await mintToken(discovery, user.id);
  await callTool("view_draft", {}, 1000 + n, token);
  const org = await memberRow(user.id);
  expect(org, "fresh admin must have a company (org) by now").not.toBeNull();
  return { id: user.id, org: org!.organization_id, token };
}

/** Direct pg access to the test database (owner role, for fixtures and
 * assertions — the RLS itself is exercised through the tools). */
async function pgQuery<T = Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const url = (env as unknown as { NEON_TEST_URL: string }).NEON_TEST_URL;
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    const res = await client.query(text, values);
    return res.rows as T[];
  } finally {
    await client.end().catch(() => {});
  }
}

async function planOf(orgId: string): Promise<{
  plan_id: string;
  plan_status: string;
} | null> {
  const rows = await pgQuery<{ plan_id: string; plan_status: string }>(
    "SELECT plan_id, plan_status FROM tenants WHERE org_id = $1",
    [orgId],
  );
  return rows[0] ?? null;
}

/** Fill a company's usage counter to exactly `target` by calling the
 * CompanyUsage object directly (a huge limit, so the fills all pass).
 * The tool-layer tests then assert what happens at the real limit.
 * Reads the real count first, so the pin call and any earlier calls
 * are accounted for. */
async function fillUsage(orgId: string, target: number): Promise<void> {
  const ns = (
    env as unknown as { COMPANY_USAGE: DurableObjectNamespace }
  ).COMPANY_USAGE;
  const stub = ns.get(ns.idFromName(`org:${orgId}`));
  const getRes = await stub.fetch(
    new Request("https://usage/usage/get", { method: "POST" }),
  );
  const { used } = (await getRes.json()) as { used: number };
  const needed = target - used;
  if (needed <= 0) return;
  for (let i = 0; i < needed; i += 50) {
    const batch = Math.min(50, needed - i);
    await Promise.all(
      Array.from({ length: batch }, () =>
        stub.fetch(
          new Request("https://usage/usage/check-and-increment", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ limit: 1000000 }),
          }),
        ),
      ),
    );
  }
}

/** Sign a webhook body the way Stripe does (HMAC-SHA256, `t,v1`), with
 * the fake test secret. The event's `created` field is the ordering
 * value (a fixed past number); the signature timestamp is now. */
async function signWebhook(secret: string, body: string): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${ts}.${body}`),
  );
  const hex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${ts},v1=${hex}`;
}

async function postWebhook(
  body: string,
  signature: string | null,
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (signature !== null) headers["Stripe-Signature"] = signature;
  return fetchJson("/webhooks/stripe", {
    method: "POST",
    headers,
    body,
  });
}

function stripeEvent(
  id: string,
  type: string,
  created: number,
  object: Record<string, unknown>,
): string {
  return JSON.stringify({ id, type, created, data: { object } });
}

describe("billing without Neon (live worker, local D1)", () => {
  it("get_my_plan fails cleanly — not a crash — when Neon is not configured", async () => {
    if (hasRealDb) return;
    discovery = await discover();
    const alice = await signUp("alice-billing@example.com", "Alice Billing");
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callToolModern("get_my_plan", {}, 1, token),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Billing is not configured");
  });

  it("upgrade_plan fails cleanly — not a crash — when Neon is not configured", async () => {
    if (hasRealDb) return;
    discovery = await discover();
    const alice = await signUp("alice-billing-2@example.com", "Alice Billing 2");
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callToolModern("upgrade_plan", { plan: "pro" }, 2, token),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Billing is not configured");
  });
});

describe.skipIf(!hasRealDb)(
  "billing against a real test database (needs NEON_TEST_URL)",
  () => {
    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp("alice-billing-db@example.com", "Alice Billing DB");
      aliceId = alice.id;
      aliceToken = await mintToken(discovery, alice.id);
      await callTool("view_draft", {}, 1, aliceToken);
      const org = await memberRow(aliceId);
      expect(org, "Alice must have a company (org) by now").not.toBeNull();
      aliceOrg = org!.organization_id;
      const bob = await signUp("bob-billing-db@example.com", "Bob Billing DB");
      bobToken = await mintToken(discovery, bob.id);
      await callTool("view_draft", {}, 2, bobToken);
      const bobOrgRow = await memberRow(bob.id);
      expect(bobOrgRow).not.toBeNull();
      bobOrg = bobOrgRow!.organization_id;
      // Carol: a member of Alice's company (drop her personal company
      // first, so she has exactly one membership — the reports tests'
      // pattern).
      const carol = await signUp("carol-billing-db@example.com", "Carol Billing DB");
      const carolMembership = await memberRow(carol.id);
      expect(carolMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(carol.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(carolMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), aliceOrg, carol.id, "member", Date.now())
        .run();
      carolToken = await mintToken(discovery, carol.id);
    });

    it("get_my_plan shows the Free plan and this month's usage", async () => {
      const res = toolResult(
        await callToolModern("get_my_plan", {}, 10, aliceToken),
      );
      expect(res.isError, res.content?.[0]?.text).toBeUndefined();
      const out = res.structuredContent as {
        planId: string;
        planName: string;
        monthlyToolCalls: number;
        usedThisMonth: number;
        remaining: number;
        renewalDate: string;
        upgradeUrl: string | null;
      };
      expect(out.planId).toBe("free");
      expect(out.planName).toBe("Free");
      expect(out.monthlyToolCalls).toBe(500);
      // The pin call + this call's own count: get_my_plan does not
      // count itself, so the usage is the calls before it (at least
      // the pin). It is > 0 and < 500, and remaining + used = 500.
      expect(out.usedThisMonth).toBeGreaterThan(0);
      expect(out.usedThisMonth).toBeLessThan(500);
      expect(out.remaining).toBe(500 - out.usedThisMonth);
      expect(out.renewalDate).toMatch(/^\d{4}-\d{2}-01$/);
      expect(res.content?.[0]?.text).toContain("Free plan");
    });

    it("billing test 1: a non-admin cannot upgrade the plan", async () => {
      const res = toolResult(
        await callToolModern("upgrade_plan", { plan: "pro" }, 11, carolToken),
      );
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toContain("only company admins");
    });

    it("upgrade_plan refuses honestly when billing is not configured (no Stripe account)", async () => {
      // Guarantee the premise (no price id for pro) without leaking:
      // save whatever is there, clear it, and restore it in a
      // finally — the shared branch persists across runs, and a real
      // price id may be stored on the row by then.
      const before = await pgQuery<{ stripe_price_id: string | null }>(
        "SELECT stripe_price_id FROM plans WHERE id = 'pro'",
      );
      const saved = before[0]?.stripe_price_id ?? null;
      await pgQuery(
        "UPDATE plans SET stripe_price_id = NULL WHERE id = 'pro'",
      );
      try {
        const res = toolResult(
          await callToolModern("upgrade_plan", { plan: "pro" }, 12, aliceToken),
        );
        expect(res.isError).toBe(true);
        expect(res.content?.[0]?.text).toContain("not configured");
        expect(res.content?.[0]?.text).not.toContain("https://");
      } finally {
        await pgQuery(
          "UPDATE plans SET stripe_price_id = $1 WHERE id = 'pro'",
          [saved],
        );
      }
    });

    it("billing test 7: usage and plan are isolated per company", async () => {
      const a = await freshAdmin();
      const b = await freshAdmin();
      // A makes 3 counted calls, B makes 1 — different usage.
      for (let i = 0; i < 3; i++) {
        const r = toolResult(
          await callTool("list_orders", { limit: 1 }, 20 + i, a.token),
        );
        expect(r.isError, r.content?.[0]?.text).toBeUndefined();
      }
      const rB = toolResult(
        await callTool("list_orders", { limit: 1 }, 23, b.token),
      );
      expect(rB.isError, rB.content?.[0]?.text).toBeUndefined();
      // A is put on Pro (direct fixture), B stays Free.
      await pgQuery("UPDATE tenants SET plan_id = 'pro' WHERE org_id = $1", [
        a.org,
      ]);
      const planA = toolResult(
        await callToolModern("get_my_plan", {}, 24, a.token),
      );
      const planB = toolResult(
        await callToolModern("get_my_plan", {}, 25, b.token),
      );
      const outA = planA.structuredContent as {
        planId: string;
        monthlyToolCalls: number;
        usedThisMonth: number;
      };
      const outB = planB.structuredContent as {
        planId: string;
        monthlyToolCalls: number;
        usedThisMonth: number;
      };
      expect(outA.planId).toBe("pro");
      expect(outA.monthlyToolCalls).toBe(5000);
      expect(outB.planId).toBe("free");
      expect(outB.monthlyToolCalls).toBe(500);
      // Usage: pin (1) + 3 calls = 4 for A; pin (1) + 1 call = 2 for B.
      // A's usage never touched B's counter.
      expect(outA.usedThisMonth).toBe(4);
      expect(outB.usedThisMonth).toBe(2);
      // Restore A to Free so no later test sees the fixture.
      await pgQuery("UPDATE tenants SET plan_id = 'free' WHERE org_id = $1", [
        a.org,
      ]);
    });

    it("billing test 5: 20 concurrent calls cannot pass the limit", async () => {
      const admin = await freshAdmin();
      // Fill the month to 499 of 500 (the pin call already counted 1).
      await fillUsage(admin.org, 499);
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          callTool("list_orders", { limit: 1 }, 30 + i, admin.token).then(
            (messages) => toolResult(messages),
          ),
        ),
      );
      const ok = results.filter((r) => r.isError !== true);
      const refused = results.filter(
        (r) =>
          r.isError === true &&
          (r.content?.[0]?.text ?? "").includes(
            "Monthly usage limit reached",
          ),
      );
      // Exactly one call got the last slot (499 -> 500); the other
      // nineteen were refused. If the check were not atomic, more than
      // one would have passed on the same last slot.
      expect(ok).toHaveLength(1);
      expect(refused).toHaveLength(19);
    });

    it("billing test 8: at the limit, calls are refused recoverably and get_my_plan still works", async () => {
      const admin = await freshAdmin();
      await fillUsage(admin.org, 500);
      const refused = toolResult(
        await callTool("list_orders", { limit: 1 }, 50, admin.token),
      );
      expect(refused.isError).toBe(true);
      const text = refused.content?.[0]?.text ?? "";
      expect(text).toContain("Monthly usage limit reached");
      expect(text).toContain("Free plan");
      expect(text).toContain("500");
      // The upgrade link is the configured UPGRADE_URL (the dev
      // placeholder until Stripe exists) — the message points at it.
      expect(text).toContain("billing.stockroom.example");
      expect(text).toContain("Usage resets on");
      // get_my_plan is exempt from counting: it still works at the
      // limit, and shows the month full.
      const plan = toolResult(
        await callToolModern("get_my_plan", {}, 51, admin.token),
      );
      expect(plan.isError, plan.content?.[0]?.text).toBeUndefined();
      const out = plan.structuredContent as {
        usedThisMonth: number;
        remaining: number;
      };
      expect(out.usedThisMonth).toBe(500);
      expect(out.remaining).toBe(0);
    });

    it("billing test 6: cancellation stops queued work", async () => {
      const admin = await freshAdmin();
      // Cancel the plan (direct fixture — the webhook test covers the
      // real cancellation path).
      await pgQuery(
        "UPDATE tenants SET plan_id = 'free', plan_status = 'canceled' WHERE org_id = $1",
        [admin.org],
      );
      // The live tool call still succeeds (new calls work within the
      // free limit after cancellation) — it is the QUEUED work that
      // must stop.
      const csv =
        "customer_name,product_name,quantity\nAlice,Widget,1\n";
      const started = toolResult(
        await callToolConfirmed(
          "bulk_import_orders",
          { csv, name: "canceled-plan import" },
          60,
          admin.token,
        ),
      );
      expect(started.isError, started.content?.[0]?.text).toBeUndefined();
      const importId = (
        started.structuredContent as { importId: string }
      ).importId;
      expect(importId).toBeTruthy();
      // Drive the consumer directly (the imports tests' pattern): the
      // plan re-check refuses the import instead of processing rows.
      const message: ImportMessage = {
        orgId: admin.org,
        userId: admin.id,
        requestId: `test-${importId}`,
        importId,
        batchIndex: 0,
        rows: [{ rowNumber: 1, customerName: "Alice", productName: "Widget", quantity: 1 }],
      };
      const batch = createMessageBatch(
        ORDER_IMPORTS_QUEUE,
        [
          {
            id: `test-${ORDER_IMPORTS_QUEUE}-0`,
            timestamp: new Date(),
            attempts: 1,
            body: message,
          },
        ],
      );
      const ctx = createExecutionContext();
      const worker = (await import("../src/index")).default;
      await worker.queue(batch, env);
      await getQueueResult(batch, ctx);
      const status = toolResult(
        await callTool("get_import_status", { importId }, 61, admin.token),
      );
      expect(status.isError, status.content?.[0]?.text).toBeUndefined();
      const s = status.structuredContent as {
        status: string;
        summary: string;
      };
      expect(s.status).toBe("refused");
      expect(s.summary).toContain("plan was canceled");
    });
  },
);

describe.skipIf(!hasRealDb || !hasWebhookSecret)(
  "stripe webhook against a real test database (needs NEON_TEST_URL + STRIPE_WEBHOOK_SECRET)",
  () => {
    beforeAll(async () => {
      discovery = await discover();
    });

    it("an unsigned webhook POST is refused with 400", async () => {
      const body = stripeEvent(`evt_unsigned_${RUN}`, "checkout.session.completed", 1700000000, {
        id: `cs_test_unsigned_${RUN}`,
      });
      const res = await postWebhook(body, null);
      expect(res.status).toBe(400);
      expect((res.body as { error?: string }).error).toBe("invalid signature");
    });

    it("a webhook with a bad signature is refused with 400", async () => {
      const body = stripeEvent(`evt_badsig_${RUN}`, "checkout.session.completed", 1700000000, {
        id: `cs_test_badsig_${RUN}`,
      });
      const res = await postWebhook(body, "t=1,v1=deadbeef");
      expect(res.status).toBe(400);
      expect((res.body as { error?: string }).error).toBe("invalid signature");
    });

    it("billing test 2: a session for A cannot change B, even when the event metadata names B", async () => {
      const a = await freshAdmin();
      const b = await freshAdmin();
      // The session row belongs to A (plan pro). The event's metadata
      // names B — the webhook must follow the row, not the metadata.
      await pgQuery(
        "INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, 'pro') ON CONFLICT (session_id) DO NOTHING",
        [`cs_test_A_${RUN}`, a.org],
      );
      const body = stripeEvent(
        `evt_test2_${RUN}`,
        "checkout.session.completed",
        1700000000,
        {
          id: `cs_test_A_${RUN}`,
          customer: `cus_test_A_${RUN}`,
          subscription: `sub_test_A_${RUN}`,
          metadata: { org_id: b.org, plan_id: "pro" },
        },
      );
      const res = await postWebhook(body, await signWebhook(webhookSecret!, body));
      expect(res.status).toBe(200);
      expect((res.body as { received?: boolean }).received).toBe(true);
      const planA = await planOf(a.org);
      const planB = await planOf(b.org);
      expect(planA?.plan_id).toBe("pro");
      expect(planA?.plan_status).toBe("active");
      expect(planB?.plan_id).toBe("free");
    });

    it("billing test 3: a duplicate event changes the plan once", async () => {
      const admin = await freshAdmin();
      await pgQuery(
        "INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, 'pro') ON CONFLICT (session_id) DO NOTHING",
        [`cs_test_dup_${RUN}`, admin.org],
      );
      const body = stripeEvent(
        `evt_dup_${RUN}`,
        "checkout.session.completed",
        1700000100,
        {
          id: `cs_test_dup_${RUN}`,
          customer: `cus_test_dup_${RUN}`,
          subscription: `sub_test_dup_${RUN}`,
        },
      );
      const sig = await signWebhook(webhookSecret!, body);
      const first = await postWebhook(body, sig);
      expect(first.status).toBe(200);
      const second = await postWebhook(body, sig);
      expect(second.status).toBe(200);
      const plan = await planOf(admin.org);
      expect(plan?.plan_id).toBe("pro");
      // Exactly one event row: the duplicate was acknowledged, not
      // re-applied.
      const rows = await pgQuery<{ n: string }>(
        "SELECT COUNT(*) AS n FROM stripe_events WHERE event_id = $1",
        [`evt_dup_${RUN}`],
      );
      expect(Number(rows[0].n)).toBe(1);
    });

    it("billing test 4: an older event after a newer one does not undo it", async () => {
      const admin = await freshAdmin();
      // Save the real price id first: the shared branch persists across
      // runs, and a real price may be stored on the row by then (the
      // old cleanup set it to NULL, which clobbered the real Stripe
      // price id after phase-a run 7 — found live Dec 6).
      const before = await pgQuery<{ stripe_price_id: string | null }>(
        "SELECT stripe_price_id FROM plans WHERE id = 'pro'",
      );
      const saved = before[0]?.stripe_price_id ?? null;
      // The pro price id (fixture) + the subscription on this company.
      await pgQuery(
        "UPDATE plans SET stripe_price_id = 'price_pro_test' WHERE id = 'pro'",
      );
      try {
        await pgQuery(
          "UPDATE tenants SET stripe_subscription_id = $2 WHERE org_id = $1",
          [admin.org, `sub_test_4_${RUN}`],
        );
        // Newer event first: subscription.updated (created 2000) with
        // the pro price -> plan pro.
        const newer = stripeEvent(
          `evt_new_${RUN}`,
          "customer.subscription.updated",
          1700000200,
          {
            id: `sub_test_4_${RUN}`,
            items: { data: [{ price: { id: "price_pro_test" } }] },
          },
        );
        const resNew = await postWebhook(
          newer,
          await signWebhook(webhookSecret!, newer),
        );
        expect(resNew.status).toBe(200);
        expect((await planOf(admin.org))?.plan_id).toBe("pro");
        // Older event second: a checkout for the free plan (created
        // 1000) — it must be acknowledged without applying.
        await pgQuery(
          "INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, 'free') ON CONFLICT (session_id) DO NOTHING",
          [`cs_test_old_${RUN}`, admin.org],
        );
        const older = stripeEvent(
          `evt_old_${RUN}`,
          "checkout.session.completed",
          1700000100,
          { id: `cs_test_old_${RUN}`, customer: `cus_test_old_${RUN}` },
        );
        const resOld = await postWebhook(
          older,
          await signWebhook(webhookSecret!, older),
        );
        expect(resOld.status).toBe(200);
        expect((await planOf(admin.org))?.plan_id).toBe("pro");
        // The older event was recorded but never applied.
        const rows = await pgQuery<{ applied_at: string | null }>(
          "SELECT applied_at FROM stripe_events WHERE event_id = $1",
          [`evt_old_${RUN}`],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].applied_at).toBeNull();
      } finally {
        // Cleanup in a finally: the fixture price id must not leak into
        // other tests — or into the next run on this shared branch —
        // even when this test fails mid-way. Restore the saved price
        // (not NULL), so a real Stripe price id survives the run.
        await pgQuery(
          "UPDATE plans SET stripe_price_id = $1 WHERE id = 'pro'",
          [saved],
        );
      }
    });

    it("a subscription.deleted event flips the plan to Free and marks it canceled", async () => {
      const admin = await freshAdmin();
      await pgQuery(
        "UPDATE tenants SET plan_id = 'pro', plan_status = 'active', stripe_subscription_id = $2 WHERE org_id = $1",
        [admin.org, `sub_test_del_${RUN}`],
      );
      const body = stripeEvent(
        `evt_del_${RUN}`,
        "customer.subscription.deleted",
        1700000300,
        { id: `sub_test_del_${RUN}` },
      );
      const res = await postWebhook(body, await signWebhook(webhookSecret!, body));
      expect(res.status).toBe(200);
      const plan = await planOf(admin.org);
      expect(plan?.plan_id).toBe("free");
      expect(plan?.plan_status).toBe("canceled");
    });
  },
);
