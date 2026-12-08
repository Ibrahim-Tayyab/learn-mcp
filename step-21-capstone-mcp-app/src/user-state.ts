// Step 11 — UserState Durable Object (src/user-state.ts).
//
// One object per signed-in user, named org:<orgId>:user:<userId> by
// the worker (src/tenant.ts tenantObjectName, from the verified tenant
// context — never from tool input). It holds two small pieces of state
// that must be strongly consistent and must not wait a minute to agree
// with themselves, so they do not belong in KV (eventually consistent)
// or Neon (the wrong place for short-lived drafts and counters):
//
// - the draft order the user builds over several tool calls
//   ({ customerId, items: [{ productId, quantity }], updatedAt })
// - the purchase-order draft the user builds over several tool calls
//   (step 21 M5: { supplierId, notes, lines: [{ productId, quantity,
//   unitCost }], updatedAt }) — same object, same 24h expiry, a
//   separate storage key so the two drafts never collide
// - the per-user rate-limit counter ({ windowStart, count })
//
// The object is SQLite-backed (new_sqlite_classes in wrangler.jsonc)
// but uses the simple storage KV API — no raw SQL is needed for a
// draft and a counter. The /mcp handler stays stateless
// (createMcpHandler builds a fresh McpServer per request); this object
// holds application state behind the verified user ID, not an MCP
// session (unlike the old McpAgent pattern of one object per session).
//
// Rate limit: 20 write calls per user per minute, in a fixed 60s
// window from the first call in the window. The check-and-increment
// runs in ONE call to the object (/rate-limit/check), so two
// simultaneous calls cannot both slip past — the object serializes
// them, and the second sees the incremented count.
//
// Draft expiry: every draft write sets the alarm for updatedAt + 24h.
// On alarm(): a draft older than 24h is deleted; a draft touched since
// (fresh) gets its alarm re-set for updatedAt + 24h. When no requests
// arrive the object hibernates — the alarm still fires and wakes it.

import { DurableObject } from "cloudflare:workers";
import type { TenantContext } from "./tenant";
import { tenantObjectName } from "./tenant";

export const RATE_LIMIT_PER_MINUTE = 20;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const DRAFT_EXPIRY_MS = 24 * 60 * 60 * 1000;

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  customerId: string | null;
  items: DraftItem[];
  /** Unix ms of the last change to the draft. */
  updatedAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the window resets (0 when allowed). */
  retryAfterSeconds: number;
  /** Calls left in this window (0 when denied). */
  remaining: number;
}

/** One line of a purchase-order draft: product + quantity + the unit
 * cost the order will be placed at. */
export interface PoDraftLine {
  productId: string;
  quantity: number;
  unitCost: number;
}

/** A purchase-order draft (step 21 M5): one supplier, the lines the
 * user has added so far, optional notes. submit_po_draft turns it
 * into a real draft purchase order; the draft is cleared only after
 * that PO is saved. */
export interface PoDraft {
  supplierId: string;
  notes: string | null;
  lines: PoDraftLine[];
  /** Unix ms of the last change to the draft. */
  updatedAt: number;
}

const DRAFT_KEY = "draft";
const PO_DRAFT_KEY = "poDraft";
const RATE_LIMIT_KEY = "rateLimit";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case "/draft/get": {
          const draft = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
          return jsonResponse({ draft: draft ?? null });
        }
        case "/draft/put": {
          const draft = (await request.json()) as DraftOrder;
          draft.updatedAt = Date.now();
          await this.ctx.storage.put(DRAFT_KEY, draft);
          await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_EXPIRY_MS);
          return jsonResponse({ draft });
        }
        case "/draft/clear": {
          await this.ctx.storage.delete(DRAFT_KEY);
          return jsonResponse({ cleared: true });
        }
        case "/po-draft/get": {
          const poDraft = await this.ctx.storage.get<PoDraft>(PO_DRAFT_KEY);
          return jsonResponse({ poDraft: poDraft ?? null });
        }
        case "/po-draft/put": {
          const poDraft = (await request.json()) as PoDraft;
          poDraft.updatedAt = Date.now();
          await this.ctx.storage.put(PO_DRAFT_KEY, poDraft);
          await this.ctx.storage.setAlarm(poDraft.updatedAt + DRAFT_EXPIRY_MS);
          return jsonResponse({ poDraft });
        }
        case "/po-draft/clear": {
          await this.ctx.storage.delete(PO_DRAFT_KEY);
          return jsonResponse({ cleared: true });
        }
        case "/rate-limit/check": {
          return jsonResponse(await this.checkRateLimit());
        }
        default:
          return jsonResponse({ error: "Not found" }, 404);
      }
    } catch (error) {
      return jsonResponse(
        { error: error instanceof Error ? error.message : "UserState error" },
        500,
      );
    }
  }

  /** Check-and-increment the per-user write counter, atomically: the
   * object handles one request at a time, so two simultaneous calls
   * cannot both read the same count. */
  private async checkRateLimit(): Promise<RateLimitResult> {
    const now = Date.now();
    const stored = await this.ctx.storage.get<{
      windowStart: number;
      count: number;
    }>(RATE_LIMIT_KEY);
    let windowStart = stored?.windowStart ?? now;
    let count = stored?.count ?? 0;
    if (now - windowStart >= RATE_LIMIT_WINDOW_MS) {
      windowStart = now;
      count = 0;
    }
    if (count >= RATE_LIMIT_PER_MINUTE) {
      const retryAfterSeconds = Math.ceil(
        (RATE_LIMIT_WINDOW_MS - (now - windowStart)) / 1000,
      );
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }
    count += 1;
    await this.ctx.storage.put(RATE_LIMIT_KEY, { windowStart, count });
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: RATE_LIMIT_PER_MINUTE - count,
    };
  }

  /** Draft expiry: delete a draft left untouched for 24 hours; if it
   * was touched since the alarm was set, re-arm for its new expiry.
   * Both drafts (sales order and purchase order) are checked; the
   * alarm is re-set to the sooner of the two fresh expiries, so a
   * live draft is never dropped because the other one expired. */
  async alarm(): Promise<void> {
    const nextAlarms: number[] = [];
    for (const key of [DRAFT_KEY, PO_DRAFT_KEY]) {
      const draft = await this.ctx.storage.get<{ updatedAt: number }>(key);
      if (!draft) continue;
      const expiresAt = draft.updatedAt + DRAFT_EXPIRY_MS;
      if (Date.now() >= expiresAt) {
        await this.ctx.storage.delete(key);
        continue;
      }
      nextAlarms.push(expiresAt);
    }
    if (nextAlarms.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...nextAlarms));
    }
  }
}

/** The Worker's environment as the tools need it for UserState. */
export interface UserStateEnv {
  USER_STATE: DurableObjectNamespace<UserState>;
}

/** The signed-in user's object: the name comes only from the verified
 * tenant context (org + user), never from tool input. Two users with
 * the same userId in different companies get different names — and
 * therefore different objects, different drafts, different counters. */
export function userStateStub(
  env: UserStateEnv,
  caller: TenantContext,
): DurableObjectStub<UserState> {
  const id = env.USER_STATE.idFromName(tenantObjectName(caller));
  return env.USER_STATE.get(id);
}

async function callUserState(
  stub: DurableObjectStub<UserState>,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await stub.fetch(`https://user-state${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `UserState ${path} failed`,
    );
  }
  return data;
}

export async function getDraft(
  env: UserStateEnv,
  caller: TenantContext,
): Promise<DraftOrder | null> {
  const data = await callUserState(userStateStub(env, caller), "/draft/get");
  return (data.draft as DraftOrder | null) ?? null;
}

export async function putDraft(
  env: UserStateEnv,
  caller: TenantContext,
  draft: DraftOrder,
): Promise<DraftOrder> {
  const data = await callUserState(
    userStateStub(env, caller),
    "/draft/put",
    draft,
  );
  return data.draft as DraftOrder;
}

export async function clearDraft(
  env: UserStateEnv,
  caller: TenantContext,
): Promise<void> {
  await callUserState(userStateStub(env, caller), "/draft/clear");
}

/** Read the caller's purchase-order draft (null when there is none). */
export async function getPoDraft(
  env: UserStateEnv,
  caller: TenantContext,
): Promise<PoDraft | null> {
  const data = await callUserState(userStateStub(env, caller), "/po-draft/get");
  return (data.poDraft as PoDraft | null) ?? null;
}

/** Save the caller's purchase-order draft (stamps updatedAt, arms the
 * 24h expiry alarm). */
export async function putPoDraft(
  env: UserStateEnv,
  caller: TenantContext,
  draft: PoDraft,
): Promise<PoDraft> {
  const data = await callUserState(
    userStateStub(env, caller),
    "/po-draft/put",
    draft,
  );
  return data.poDraft as PoDraft;
}

/** Delete the caller's purchase-order draft. */
export async function clearPoDraft(
  env: UserStateEnv,
  caller: TenantContext,
): Promise<void> {
  await callUserState(userStateStub(env, caller), "/po-draft/clear");
}

/**
 * Check the caller's write rate limit (20/min). Returns the result;
 * the caller turns a denial into the recoverable tool error. A failed
 * DO call throws — the tool fails closed (no write goes through
 * unlimited) rather than letting the write through.
 */
export async function checkWriteRateLimit(
  env: UserStateEnv,
  caller: TenantContext,
): Promise<RateLimitResult> {
  const data = await callUserState(
    userStateStub(env, caller),
    "/rate-limit/check",
  );
  return data as unknown as RateLimitResult;
}
