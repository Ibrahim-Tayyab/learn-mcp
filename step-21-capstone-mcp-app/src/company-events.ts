// Step 15 — CompanyEvents Durable Object (src/company-events.ts).
//
// One object per company, named `org:<orgId>` by the worker
// (src/tenant.ts companyEventsObjectName, from the verified tenant
// context — never from tool input). It is the single fan-out point for
// company-wide events: it holds every member's event subscriptions,
// so the publish consumer reads one object and delivers to everyone in
// the company.
//
// Why one object per company, not per user (DESIGN.md Q3): the
// `sales.threshold_reached` event is company-wide — publishing it from
// per-user objects would have to find every subscribed user, and there
// is no index of a company's users in the DO layer. The trade-off is
// that this object holds every member's subscriptions (including
// webhook URLs and per-subscription signing secrets) in one place —
// scoped by the DO name, read only through the tenant-resolved caller,
// and never listed to anyone: the client owns its subscription list
// (the Events extension has no server method that lists subscriptions).
//
// A subscription: { id, eventName, webhookUrl, secret, createdByUserId,
// createdAt }. The secret signs webhook deliveries (Standard Webhooks
// HMAC, see src/events.ts) and is NEVER returned to a client after
// creation — the subscribe result carries the subscriptionId only.
// Unsubscribe requires the same user who created it, or an admin —
// enforced by the caller (src/events.ts), not the object: the object
// trusts the Worker, and the Worker re-checks membership + role in D1.
//
// The object is SQLite-backed (new_sqlite_classes tag v2 in
// wrangler.jsonc) but uses the simple storage KV API — no raw SQL is
// needed for a subscriptions map.

import { DurableObject } from "cloudflare:workers";
import type { TenantContext } from "./tenant";
import { companyEventsObjectName } from "./tenant";

// Step 21: no events are defined (the server defines no events, so
// there is nothing to subscribe to or poll for). EventName stays a
// plain string so the subscription record type does not carry the
// step-20 sales event names.
export type EventName = string;

export interface EventSubscription {
  id: string;
  eventName: EventName;
  webhookUrl: string;
  /** HMAC secret for signing webhook deliveries. Never sent to a client. */
  secret: string;
  createdByUserId: string;
  createdAt: number;
}

const SUBSCRIPTIONS_KEY = "subscriptions";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export class CompanyEvents extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case "/subscriptions/add": {
          const sub = (await request.json()) as EventSubscription;
          const all = await this.readAll();
          all[sub.id] = sub;
          await this.ctx.storage.put(SUBSCRIPTIONS_KEY, all);
          return jsonResponse({ subscription: { ...sub, secret: undefined } });
        }
        case "/subscriptions/list": {
          const all = await this.readAll();
          // Full records, secrets included: the publish consumer needs
          // the secret to sign webhook deliveries. This path is
          // worker-internal only — NO tool or wire method lists
          // subscriptions to a client (the Events extension says the
          // client owns its subscription list), so a secret never
          // leaves the Worker through it.
          return jsonResponse({ subscriptions: Object.values(all) });
        }
        case "/subscriptions/get": {
          const { id } = (await request.json()) as { id: string };
          const all = await this.readAll();
          const sub = all[id] ?? null;
          return jsonResponse({ subscription: sub });
        }
        case "/subscriptions/remove": {
          const { id } = (await request.json()) as { id: string };
          const all = await this.readAll();
          const existed = id in all;
          delete all[id];
          await this.ctx.storage.put(SUBSCRIPTIONS_KEY, all);
          return jsonResponse({ removed: existed });
        }
        default:
          return jsonResponse({ error: "Not found" }, 404);
      }
    } catch (error) {
      return jsonResponse(
        {
          error:
            error instanceof Error ? error.message : "CompanyEvents error",
        },
        500,
      );
    }
  }

  private async readAll(): Promise<Record<string, EventSubscription>> {
    return (
      (await this.ctx.storage.get<Record<string, EventSubscription>>(
        SUBSCRIPTIONS_KEY,
      )) ?? {}
    );
  }
}

/** The Worker's environment as the event code needs it. */
export interface CompanyEventsEnv {
  COMPANY_EVENTS: DurableObjectNamespace<CompanyEvents>;
}

/** The caller's company's object: the name comes only from the verified
 * tenant context (org id), never from tool input. Two companies never
 * share an object, so one's subscriptions can never leak to the other. */
export function companyEventsStub(
  env: CompanyEventsEnv,
  caller: TenantContext,
): DurableObjectStub<CompanyEvents> {
  const id = env.COMPANY_EVENTS.idFromName(companyEventsObjectName(caller));
  return env.COMPANY_EVENTS.get(id);
}

async function callCompanyEvents(
  stub: DurableObjectStub<CompanyEvents>,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await stub.fetch(`https://company-events${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string"
        ? data.error
        : `CompanyEvents ${path} failed`,
    );
  }
  return data;
}

export async function addSubscription(
  env: CompanyEventsEnv,
  caller: TenantContext,
  sub: EventSubscription,
): Promise<void> {
  await callCompanyEvents(
    companyEventsStub(env, caller),
    "/subscriptions/add",
    sub,
  );
}

/** Worker-internal only: list the company's subscriptions WITH their
 * signing secrets (the publish consumer signs with them). No tool or
 * wire method exposes this list to a client. */
export async function listSubscriptions(
  env: CompanyEventsEnv,
  caller: TenantContext,
): Promise<EventSubscription[]> {
  const data = await callCompanyEvents(
    companyEventsStub(env, caller),
    "/subscriptions/list",
  );
  return (data.subscriptions as EventSubscription[]) ?? [];
}

export async function getSubscription(
  env: CompanyEventsEnv,
  caller: TenantContext,
  id: string,
): Promise<EventSubscription | null> {
  const data = await callCompanyEvents(
    companyEventsStub(env, caller),
    "/subscriptions/get",
    { id },
  );
  return (data.subscription as EventSubscription | null) ?? null;
}

export async function removeSubscription(
  env: CompanyEventsEnv,
  caller: TenantContext,
  id: string,
): Promise<boolean> {
  const data = await callCompanyEvents(
    companyEventsStub(env, caller),
    "/subscriptions/remove",
    { id },
  );
  return data.removed === true;
}
