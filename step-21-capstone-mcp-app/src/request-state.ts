// Step 16 — sealed confirmations for destructive tools
// (src/request-state.ts).
//
// A destructive tool never runs on the first call. It returns
// `input_required` with a form-mode elicitation that states exactly what
// will happen and asks the user to type the word the tool names, and it
// seals the call's context into `requestState` with the MCP SDK v2
// `createRequestStateCodec` (HMAC-SHA256, expiry, constant-time MAC
// check). The client echoes that state on the retry; the SDK seam
// verifies it before the handler runs (a bad MAC, an expired state or
// a bind mismatch is answered -32602), and the handler then checks the
// decoded payload against this call — same tool, same company, same
// user, same arguments — and reads the elicitation answer.
//
// What the codec binds (the README asks for this exactly):
//   - payload (sealed inside the HMAC): { v, tool, orgId, userId,
//     args, confirmWord } — the tool name, the company and user who
//     started the call, the exact arguments, and the word the user must
//     type. Anything else is refused by the handler, even though the
//     MAC itself is valid: a state minted for remove_member cannot
//     confirm a clear_draft, and a state minted by Alice cannot confirm
//     Bob's retry.
//   - bind (the codec's domain-separated HMAC tag, from the ctx at mint
//     and verify time): `${method}\0${clientId}` — the JSON-RPC method
//     (always "tools/call" here) and the OAuth client id from the
//     verified token. A state minted under one client cannot be replayed
//     through another.
//   - expiry: REQUEST_STATE_TTL_SECONDS (10 minutes). A state echoed
//     after that is refused by the codec itself.
//
// The HMAC key lives in the REQUEST_STATE_HMAC_KEY Wrangler secret
// (per step, per environment — never in git, never in a tool result).
// Without it the codec cannot be built and every gated tool fails
// closed with a clear error; no destructive tool ever runs unsealed.
//
// Two-call fallback (for clients without elicitation): the SAME sealed
// string doubles as the confirmation token. The first call's form
// message prints it, and the client calls the tool again with the same
// arguments plus `confirmationToken`. The handler verifies it with the
// codec directly (no seam involved) and applies the same payload
// checks. The token is the user's own confirmation for their own call
// — sealed, single-purpose, 10-minute — so showing it to them in the
// form message is safe; it is never logged.
//
// Clients that do not declare elicitation at all never get the form:
// the SDK's capability gate (-32021) would fail the call before the
// client ever saw the token, trapping the fallback inside the failure.
// For those clients the gate returns the same message as plain text
// instead, so the model can read the token and retry with
// confirmationToken. The form path is unchanged for clients that
// declare elicitation.
//
// Never ask for passwords, tokens or payment details in a form: the
// only thing a form ever asks for is the confirmation word.

import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type ClientCapabilities,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./tenant";

/** How long a minted confirmation stays valid (10 minutes). */
export const REQUEST_STATE_TTL_SECONDS = 600;

/** The one input-request id a confirmation elicitation carries. */
export const CONFIRM_INPUT_REQUEST_ID = "confirm";

/** The sealed payload: everything a retry must still match. */
export interface ConfirmationPayload {
  v: 1;
  tool: string;
  orgId: string;
  userId: string;
  /** The first call's arguments, WITHOUT confirmationToken. */
  args: Record<string, unknown>;
  confirmWord: string;
}

/** The elicitation form: one field, the word the user types. */
export const ConfirmWordSchema = z.object({
  confirmWord: z.string().min(1, "Type the confirmation word."),
});

/** The optional confirmation-token argument every gated tool takes. */
export const ConfirmationTokenField = z
  .string()
  .min(1, "confirmationToken must not be empty")
  .max(2048, "confirmationToken must be at most 2048 characters")
  .optional()
  .describe(
    "The sealed confirmation token from a previous call to this tool. " +
      "Pass it (with the same arguments) instead of answering the " +
      "confirmation form — for clients that cannot show the form.",
  );

/**
 * Build the codec for this request. The key comes from the
 * REQUEST_STATE_HMAC_KEY secret; a missing or short key throws a clear
 * error (the codec itself would throw a RangeError for a key under 32
 * bytes — this message says what to do about it).
 */
export function createConfirmationCodec(
  env: unknown,
): RequestStateCodec<ConfirmationPayload> {
  const key = (env as { REQUEST_STATE_HMAC_KEY?: unknown })
    .REQUEST_STATE_HMAC_KEY;
  if (typeof key !== "string" || key.length === 0) {
    throw new Error(
      "REQUEST_STATE_HMAC_KEY is not set. Destructive tools need it to " +
        "seal confirmations: set it with `wrangler secret put " +
        "REQUEST_STATE_HMAC_KEY` (deployed) or in .dev.vars (local).",
    );
  }
  if (key.length < 32) {
    throw new Error(
      "REQUEST_STATE_HMAC_KEY must be at least 32 characters " +
        "(generate one with `openssl rand -hex 32`).",
    );
  }
  return createRequestStateCodec<ConfirmationPayload>({
    key,
    ttlSeconds: REQUEST_STATE_TTL_SECONDS,
    // Bind: method + OAuth client id. The payload (above) binds the
    // rest; the codec only binds what we give it, so both halves are
    // documented here and in SECURITY.md.
    bind: (ctx: ServerContext) =>
      `${ctx.mcpReq.method}\0${ctx.http?.authInfo?.clientId ?? ""}`,
  });
}

/** Canonical JSON: sorted keys, so argument order cannot matter. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
    .join(",")}}`;
}

export type ConfirmationOutcome =
  | { status: "confirmed" }
  | {
      status: "declined";
      message: string;
    }
  | {
      status: "refused";
      message: string;
    }
  | {
      status: "needs-confirmation";
      /** The input_required result the handler returns as-is. */
      result: ReturnType<typeof inputRequired>;
    }
  | {
      status: "needs-confirmation-plain";
      /** Plain-text confirmation for a client that cannot show the
          elicitation form: the same summary + confirm word + sealed
          token, delivered as a tool error so the model can read it
          and retry with confirmationToken. */
      message: string;
    };

/** The handler's view of a retried request: the lifted MRTR fields. */
export interface RetryRequest {
  inputResponses?: Record<string, unknown>;
  requestState: <T = unknown>() => T | undefined;
}

/**
 * Whether this request's client can show a form-mode elicitation.
 * Mirrors the SDK's own gate (`_invokeInputRequiredCapableHandler`):
 * on a 2026-07-28-era request the declared capabilities come from the
 * request's `_meta` envelope under CLIENT_CAPABILITIES_META_KEY, and a
 * form-mode `elicitation/create` needs `elicitation.form` — a bare
 * `elicitation: {}` counts, the pre-mode meaning of a bare declaration.
 * A request with NO envelope is a 2025-era (legacy) request, whose
 * capabilities live in the initialize handshake, which the handler
 * cannot see (the legacy shim consults them) — so it keeps the form
 * path, exactly as before. Only a modern-era client that does not
 * declare elicitation gets the plain-text path.
 */
export function clientDeclaresElicitationForm(
  ctx: ServerContext,
): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  if (envelope === undefined) return true;
  const caps = envelope[CLIENT_CAPABILITIES_META_KEY] as
    | ClientCapabilities
    | undefined;
  const elicitation = caps?.elicitation;
  if (elicitation === undefined) return false;
  if (typeof elicitation !== "object" || elicitation === null) return false;
  // A bare `elicitation: {}` declares form (the SDK's lenient reading).
  if (Object.keys(elicitation).length === 0) return true;
  return elicitation.form !== undefined;
}

/**
 * The confirmation gate for one destructive tool call. Call it after
 * the rate-limit and permission checks, before any write.
 *
 * `args` is the call's arguments WITHOUT confirmationToken (the caller
 * strips it first); `confirmationToken` is the token the client sent,
 * if any; `mcpReq` is the handler's ctx.mcpReq; `ctx` is the handler's
 * full context (needed to mint, for the bind function).
 */
export async function checkConfirmation(options: {
  codec: RequestStateCodec<ConfirmationPayload>;
  caller: Caller;
  tool: string;
  args: Record<string, unknown>;
  confirmationToken?: string;
  mcpReq: RetryRequest;
  ctx: ServerContext;
  confirmWord: string;
  /** Exactly what will happen, in plain words — the form states it. */
  summary: string;
}): Promise<ConfirmationOutcome> {
  const { codec, caller, tool, args, mcpReq, ctx, confirmWord, summary } =
    options;

  const payloadMatches = (
    payload: ConfirmationPayload,
  ): string | null => {
    if (payload.v !== 1) return "unknown confirmation version";
    if (payload.tool !== tool) {
      return `this confirmation was minted for ${payload.tool}, not ${tool}`;
    }
    if (payload.orgId !== caller.orgId) {
      return "this confirmation was minted for another company";
    }
    if (payload.userId !== caller.userId) {
      return "this confirmation was minted by another user";
    }
    if (canonicalJson(payload.args) !== canonicalJson(args)) {
      return "the arguments changed since the confirmation was minted";
    }
    if (payload.confirmWord !== confirmWord) {
      return "the confirmation word changed since the confirmation was minted";
    }
    return null;
  };

  // Two-call fallback: the client sent the sealed token as an argument.
  // Verify it with the codec directly (the seam never sees it) and
  // apply the same payload checks.
  if (options.confirmationToken !== undefined) {
    let payload: ConfirmationPayload;
    try {
      payload = await codec.verify(options.confirmationToken, ctx);
    } catch {
      return {
        status: "refused",
        message:
          "That confirmation token is invalid or expired — nothing was " +
          "done. Call the tool again to get a fresh confirmation.",
      };
    }
    const mismatch = payloadMatches(payload);
    if (mismatch !== null) {
      return {
        status: "refused",
        message: `That confirmation token does not match this call (${mismatch}) — nothing was done.`,
      };
    }
    return { status: "confirmed" };
  }

  // Multi-round-trip retry: the client echoed the sealed state. The
  // seam already verified its MAC, expiry and bind before the handler
  // ran — a tampered, expired or foreign-client state never reaches
  // here (it is answered -32602). The payload checks below are the
  // second layer: same tool, company, user and arguments.
  const sealed = mcpReq.requestState<ConfirmationPayload>();
  if (sealed !== undefined) {
    const mismatch = payloadMatches(sealed);
    if (mismatch !== null) {
      return {
        status: "refused",
        message: `That confirmation does not match this call (${mismatch}) — nothing was done.`,
      };
    }
    // The elicitation answer: decline/cancel is a refusal, not an
    // error — the user said no, so nothing happens and the call ends
    // cleanly. A missing answer means the client retried without one;
    // re-issue the form rather than guessing.
    const view = inputResponse(mcpReq.inputResponses, CONFIRM_INPUT_REQUEST_ID);
    if (view.kind === "elicit" && view.action !== "accept") {
      return {
        status: "declined",
        message:
          "Confirmation declined — nothing was done. Call the tool again if you change your mind.",
      };
    }
    const answer = acceptedContent(
      mcpReq.inputResponses,
      CONFIRM_INPUT_REQUEST_ID,
      ConfirmWordSchema,
    );
    if (answer === undefined) {
      // No usable answer yet — fall through and re-issue the form.
    } else if (answer.confirmWord !== confirmWord) {
      return {
        status: "refused",
        message:
          "The typed confirmation did not match the word asked for — nothing was done. Call the tool again to try again.",
      };
    } else {
      return { status: "confirmed" };
    }
  }

  // First call (or a retry with no usable answer): mint the sealed
  // state and ask. The same sealed string is the two-call token, and
  // the form message prints it for clients that cannot show the form.
  const payload: ConfirmationPayload = {
    v: 1,
    tool,
    orgId: caller.orgId,
    userId: caller.userId,
    args,
    confirmWord,
  };
  const sealedState = await codec.mint(payload, ctx);
  const message =
    `${summary} Type "${confirmWord}" to confirm. ` +
    `If your client cannot show this form, call ${tool} again with the ` +
    `same arguments plus confirmationToken: ${sealedState}`;
  // A client that does not declare elicitation would fail the SDK's
  // capability gate (-32021) before ever seeing the form — the sealed
  // token would be trapped inside the failed call. For that client,
  // skip the form and return the same message as plain text instead:
  // the model reads the token, asks the user in chat, and retries with
  // confirmationToken (the existing two-call fallback). The seal, the
  // payload checks and the expiry are unchanged.
  if (!clientDeclaresElicitationForm(ctx)) {
    return { status: "needs-confirmation-plain", message };
  }
  return {
    status: "needs-confirmation",
    result: inputRequired({
      inputRequests: {
        [CONFIRM_INPUT_REQUEST_ID]: inputRequired.elicit({
          message,
          requestedSchema: ConfirmWordSchema,
        }),
      },
      requestState: sealedState,
    }),
  };
}
