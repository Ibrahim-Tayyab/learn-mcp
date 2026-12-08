import { SELF, env } from "cloudflare:test";
import { expect } from "vitest";
import { SignJWT, importJWK } from "jose";
import { symmetricDecrypt } from "better-auth/crypto";

// Shared helpers for the step-20 tests. Everything here goes through the
// real worker: real sign-up / sign-in endpoints, real D1 (local, migrations
// applied by the test plugin), real requireMcpAuth verification. The only
// shortcut is minting the MCP access token directly from the JWT plugin's
// own signing key in D1, instead of driving the full browser authorize
// flow — the authorize flow itself is exercised live with curl (see
// NOTES.md) and needs a browser, which tests don't have.

export const MCP_URL = "http://localhost/mcp";

const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  Host: "localhost",
};

export type JsonRpcMessage = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  method?: string;
};

export async function fetchJson(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; headers: Headers; body: unknown }> {
  const response = await SELF.fetch(`http://localhost${path}`, {
    ...init,
    headers: { Host: "localhost", ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON (e.g. an HTML page) — keep the raw text.
  }
  return { status: response.status, headers: response.headers, body };
}

export interface Discovery {
  resource: string;
  issuer: string;
}

/** Read the discovery documents the server advertises (no auth needed). */
export async function discover(): Promise<Discovery> {
  const protectedResource = await fetchJson(
    "/.well-known/oauth-protected-resource/mcp",
  );
  expect(protectedResource.status).toBe(200);
  const pr = protectedResource.body as {
    resource: string;
    authorization_servers: string[];
  };
  expect(pr.resource).toBeTruthy();
  expect(pr.authorization_servers?.length).toBeGreaterThan(0);
  const issuer = pr.authorization_servers[0];
  const issuerUrl = new URL(issuer);
  const serverMeta = await fetchJson(
    `${issuerUrl.pathname}/.well-known/oauth-authorization-server`,
  );
  expect(serverMeta.status).toBe(200);
  const sm = serverMeta.body as { issuer: string };
  expect(sm.issuer).toBe(issuer);
  return { resource: pr.resource, issuer };
}

export interface TestUser {
  id: string;
  email: string;
  name: string;
}

/**
 * Test-user password, generated fresh per test file (never a fixed value
 * committed to the repo). Test D1 is ephemeral, so a random password is
 * fine — sign-up and sign-in within one file share this value.
 */
const PASSWORD = `test-${crypto.randomUUID()}`;

/** Sign a user up through the real /api/auth/sign-up/email endpoint. */
export async function signUp(
  email: string,
  name: string,
): Promise<TestUser> {
  const res = await fetchJson("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, name }),
  });
  expect(res.status).toBe(200);
  const body = res.body as { user?: { id: string; email: string } };
  expect(body.user?.id).toBeTruthy();
  return { id: body.user!.id, email, name };
}

interface JwksRow {
  id: string;
  private_key: string;
  alg: string | null;
}

/**
 * The JWT plugin's signing key, read from D1 (jwks table) and decrypted.
 * The plugin encrypts private keys at rest with BETTER_AUTH_SECRET by
 * default, so the stored value is an encrypted blob, not a JWK: decrypt it
 * with Better Auth's own symmetricDecrypt, exactly as the plugin does
 * when it signs. Returns the imported key plus its id and algorithm
 * (EdDSA by default in this Better Auth version — never assume ES256).
 */
async function getSigningKey(): Promise<{
  id: string;
  privateKey: CryptoKey | Uint8Array;
  alg: string;
}> {
  // The /jwks endpoint forces the plugin to generate its keypair on first
  // use, so the row exists by the time we read the table.
  const jwks = await fetchJson("/api/auth/jwks");
  expect(jwks.status).toBe(200);
  const row = await env.DB.prepare(
    "SELECT id, private_key, alg FROM jwks ORDER BY created_at DESC LIMIT 1",
  ).first<JwksRow>();
  expect(row).not.toBeNull();
  const secret = (
    env as unknown as { BETTER_AUTH_SECRET?: string }
  ).BETTER_AUTH_SECRET;
  expect(secret).toBeTruthy();
  const decrypted = await symmetricDecrypt({
    key: secret!,
    data: JSON.parse(row!.private_key),
  });
  const jwk = JSON.parse(decrypted) as Record<string, unknown>;
  const alg = row!.alg ?? "EdDSA";
  const privateKey = await importJWK(jwk, alg);
  return { id: row!.id, privateKey, alg };
}

/**
 * Mint a real MCP access token for a user: ES256-signed with the JWT
 * plugin's own key from D1, issuer/audience taken from discovery, `azp`
 * set (requireMcpAuth requires it). This is what the OAuth token endpoint
 * issues after the authorize flow — same key, same claims, same verifier.
 */
export async function mintToken(
  discovery: Discovery,
  userId: string,
  overrides: {
    aud?: string;
    expSecondsFromNow?: number;
    key?: unknown;
    /** Session id to bind the token to (the `sid` claim). The real
     * OAuth flow issues tokens with sid = the Better Auth session id,
     * and the server resolves the active company from that session row.
     * Tests that mint without sid exercise the fallback (first
     * membership, pinned on first use). */
    sid?: string;
  } = {},
): Promise<string> {
  const { id, privateKey, alg } = await getSigningKey();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (overrides.expSecondsFromNow ?? 3600);
  return new SignJWT({
    sub: userId,
    aud: overrides.aud ?? discovery.resource,
    azp: "test-client",
    client_id: "test-client",
    scope: "openid profile email offline_access",
    jti: crypto.randomUUID(),
    ...(overrides.sid ? { sid: overrides.sid } : {}),
  })
    .setProtectedHeader({
      alg,
      typ: "at+jwt",
      kid: id,
    })
    .setIssuer(discovery.issuer)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(privateKey);
}

/** Mint a token signed with a fresh key the server has never seen. */
export async function mintTokenWithUnknownKey(
  discovery: Discovery,
  userId: string,
): Promise<string> {
  const { generateKeyPair } = await import("jose");
  const { privateKey } = await generateKeyPair("ES256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: userId,
    aud: discovery.resource,
    azp: "test-client",
    client_id: "test-client",
    scope: "openid profile email offline_access",
    jti: crypto.randomUUID(),
  })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "unknown-key" })
    .setIssuer(discovery.issuer)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
}

export async function callMcp(
  method: string,
  params: Record<string, unknown>,
  id: number,
  token?: string,
): Promise<JsonRpcMessage[]> {
  const headers: Record<string, string> = { ...HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const dataLines = text
    .split("\n")
    .filter((line) => line.startsWith("data: "));
  const jsonTexts = dataLines.length
    ? dataLines.map((line) => line.slice("data: ".length))
    : [text];
  return jsonTexts.map((json) => JSON.parse(json) as JsonRpcMessage);
}

export function resultOf(messages: JsonRpcMessage[]): Record<string, unknown> {
  const message = messages.find((m) => m.result !== undefined);
  expect(message).toBeDefined();
  return message!.result!;
}

// Step 16 — the modern (2026-07-28) era. A plain tools/call is served
// as a 2025-era connection: the legacy shim tries to fulfil an
// input-required result itself by sending elicitation/create to the
// client, which a raw test client cannot answer — so gated tools must
// be driven as a modern client. A modern request carries the
// `mcp-protocol-version: 2026-07-28` header, the `Mcp-Method` header
// (plus `Mcp-Name` for tools/call), and a `_meta` envelope naming the
// protocol version and the client capabilities (elicitation included,
// so the server may return a form). Only the security tests and the
// confirmation helpers below use this; the rest of the suite keeps the
// legacy calls, exactly as before.
const MODERN_PROTOCOL_VERSION = "2026-07-28";

function modernEnvelope(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
  };
}

export async function callMcpModern(
  method: string,
  params: Record<string, unknown>,
  id: number,
  token?: string,
  envelope: Record<string, unknown> = modernEnvelope(),
): Promise<JsonRpcMessage[]> {
  const headers: Record<string, string> = {
    ...HEADERS,
    "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: envelope },
    }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const dataLines = text
    .split("\n")
    .filter((line) => line.startsWith("data: "));
  const jsonTexts = dataLines.length
    ? dataLines.map((line) => line.slice("data: ".length))
    : [text];
  return jsonTexts.map((json) => JSON.parse(json) as JsonRpcMessage);
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
  token: string,
): Promise<JsonRpcMessage[]> {
  return callMcp("tools/call", { name, arguments: args }, id, token);
}

export async function callToolModern(
  name: string,
  args: Record<string, unknown>,
  id: number,
  token: string,
): Promise<JsonRpcMessage[]> {
  return callMcpModern("tools/call", { name, arguments: args }, id, token);
}

// A modern client that does NOT declare elicitation (e.g. Claude's web
// UI): the envelope carries an empty clientCapabilities, so the server
// must NOT return a form — it returns the confirmation as plain text
// with the sealed token instead. Without the fix the SDK answers -32021
// (HTTP 400) before the client ever sees the token.
export async function callToolModernNoElicitation(
  name: string,
  args: Record<string, unknown>,
  id: number,
  token: string,
): Promise<JsonRpcMessage[]> {
  return callMcpModern(
    "tools/call",
    { name, arguments: args },
    id,
    token,
    {
      "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  );
}

export function toolResult(messages: JsonRpcMessage[]): {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  resultType?: string;
  inputRequests?: Record<string, unknown>;
  requestState?: string;
} {
  return resultOf(messages) as {
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resultType?: string;
    inputRequests?: Record<string, unknown>;
    requestState?: string;
  };
}

// Step 16 — drive a gated tool through the two-call fallback: the first
// call returns resultType 'input_required' with a sealed requestState;
// the second call repeats the same arguments plus confirmationToken.
// If the first call does NOT ask for confirmation (e.g. the tool is not
// gated, or the caller is refused before the gate), the first result is
// returned as-is. The retry uses a different JSON-RPC id so it cannot
// collide with the caller's next numbered call.
export async function callToolConfirmed(
  name: string,
  args: Record<string, unknown>,
  id: number,
  token: string,
): Promise<JsonRpcMessage[]> {
  // Modern era (see callMcpModern): only a modern client receives the
  // input-required result as-is; a legacy call would hit the shim.
  const first = await callToolModern(name, args, id, token);
  const firstResult = toolResult(first);
  if (firstResult.resultType !== "input_required") {
    return first;
  }
  expect(typeof firstResult.requestState).toBe("string");
  return callToolModern(
    name,
    { ...args, confirmationToken: firstResult.requestState },
    id + 10000,
    token,
  );
}

// Step 16 — retry a gated tool the MRTR way: echo the sealed
// requestState and answer the elicitation form in inputResponses.
// `answer` is the value for the "confirm" input request: an elicitation
// answer { action: "accept" | "decline" | "cancel", content?: {...} }.
export async function callToolWithInputResponse(
  name: string,
  args: Record<string, unknown>,
  requestState: string,
  answer: Record<string, unknown>,
  id: number,
  token: string,
): Promise<JsonRpcMessage[]> {
  // Modern era: only the modern seam lifts inputResponses/requestState
  // into the handler's ctx.mcpReq.
  return callMcpModern(
    "tools/call",
    {
      name,
      arguments: args,
      inputResponses: { confirm: answer },
      requestState,
    },
    id,
    token,
  );
}

/** D1 helpers for asserting on / setting up auth state. */
export async function memberRow(userId: string): Promise<{
  organization_id: string;
  role: string;
} | null> {
  return env.DB.prepare(
    "SELECT organization_id, role FROM member WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string; role: string }>();
}

export async function orgName(orgId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT name FROM organization WHERE id = ?")
    .bind(orgId)
    .first<{ name: string }>();
  return row?.name ?? null;
}
