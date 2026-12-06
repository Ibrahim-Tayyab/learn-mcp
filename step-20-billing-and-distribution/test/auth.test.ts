import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  callMcp,
  callTool,
  discover,
  fetchJson,
  memberRow,
  mintToken,
  mintTokenWithUnknownKey,
  orgName,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";

// Step 05 tests: authorization itself — discovery, the 401 gate, the
// personal company created at sign-up, the removal of the notes tools,
// and the member-vs-admin rule on list_company_members. All against the
// real worker with local D1 (no Cloudflare account needed). The sales
// tools' own tests live in test/sales.test.ts.

let discovery: Discovery;

describe("discovery", () => {
  it("serves the protected-resource and authorization-server metadata", async () => {
    discovery = await discover();
    expect(discovery.resource).toContain("/mcp");
    expect(discovery.issuer).toContain("/api/auth");

    // The authorization-server document names the token + authorize
    // endpoints the clients use.
    const issuerUrl = new URL(discovery.issuer);
    const meta = await fetchJson(
      `${issuerUrl.pathname}/.well-known/oauth-authorization-server`,
    );
    const body = meta.body as Record<string, unknown>;
    expect(typeof body.authorization_endpoint).toBe("string");
    expect(typeof body.token_endpoint).toBe("string");
    expect(
      (body.code_challenge_methods_supported as string[] | undefined) ?? [],
    ).toContain("S256");

    // The JWT plugin publishes its keys for token verification.
    const jwks = await fetchJson("/api/auth/jwks");
    expect(jwks.status).toBe(200);
    expect(Array.isArray((jwks.body as { keys?: unknown[] }).keys)).toBe(true);
    expect((jwks.body as { keys: unknown[] }).keys.length).toBeGreaterThan(0);
  });

  it("serves the sign-in and consent pages", async () => {
    const signIn = await fetchJson("/sign-in");
    expect(signIn.status).toBe(200);
    expect(signIn.body as string).toContain("/api/auth/sign-in/email");
    const consent = await fetchJson("/consent");
    expect(consent.status).toBe(200);
    expect(consent.body as string).toContain("/api/auth/oauth2/consent");
  });
});

describe("the /mcp gate", () => {
  it("rejects unauthenticated access with 401 and a discovery challenge", async () => {
    const response = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "localhost",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(response.status).toBe(401);
    const wwwAuth = response.headers.get("WWW-Authenticate") ?? "";
    expect(wwwAuth).toContain("resource_metadata");
    expect(wwwAuth).toContain("oauth-protected-resource");
    const body = (await response.json()) as {
      error?: { code: number; message: string };
    };
    // requireMcpAuth's unauthenticated error code (-32000, the SDK's
    // standard "unauthenticated" code).
    expect(body.error?.code).toBe(-32000);
  });

  it("rejects a token signed with an unknown key", async () => {
    const alice = await signUp("alice-badkey@example.com", "Alice Badkey");
    const bad = await mintTokenWithUnknownKey(discovery, alice.id);
    const response = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "localhost",
        Authorization: `Bearer ${bad}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const alice = await signUp("alice-expired@example.com", "Alice Expired");
    const expired = await mintToken(discovery, alice.id, {
      expSecondsFromNow: -60,
    });
    const response = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "localhost",
        Authorization: `Bearer ${expired}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: {},
      }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects a token for the wrong audience", async () => {
    const alice = await signUp("alice-wrongaud@example.com", "Alice Wrongaud");
    const wrongAud = await mintToken(discovery, alice.id, {
      aud: "https://someone-else.example.com/mcp",
    });
    const response = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "localhost",
        Authorization: `Bearer ${wrongAud}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/list",
        params: {},
      }),
    });
    expect(response.status).toBe(401);
  });
});

describe("personal company at sign-up", () => {
  it("creates a personal company with the user as admin", async () => {
    const alice = await signUp("alice-org@example.com", "Alice Org");
    // Checked in D1 before any MCP call, so only the sign-up hook could
    // have created this — resolveTenant()'s lazy creation has not run yet.
    const membership = await memberRow(alice.id);
    expect(membership).not.toBeNull();
    expect(membership?.role).toBe("admin");
    const name = await orgName(membership!.organization_id);
    expect(name).toContain("Alice Org");
  });
});

describe("the notes tools are gone in step 08", () => {
  it("lists the thirty-one step-20 tools and no note tools or prompts", async () => {
    const alice = await signUp("alice-nomore-notes@example.com", "Alice NoNotes");
    const aliceToken = await mintToken(discovery, alice.id);

    const listed = await callMcp("tools/list", {}, 10, aliceToken);
    const tools = resultOf(listed).tools as { name: string }[];
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_catalog",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "start_sales_report",
      "submit_draft",
      "subscribe_to_events",
      "unsubscribe_from_events",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);

    // No prompts survive the step: the summarize_notes prompt went
    // away with the KV notes tools. Resources DO exist now — the three
    // ui:// widget resources, asserted in test/widgets.test.ts — so
    // only prompts/list answers -32601 Method not found here.
    {
      const messages = await callMcp("prompts/list", {}, 11, aliceToken);
      const error = messages.find((m) => m.error !== undefined)?.error;
      expect(error).toBeDefined();
      expect(error?.code).toBe(-32601);
      expect(error?.message).toContain("Method not found");
    }
  });
});

describe("member vs admin on list_company_members", () => {
  it("an admin lists members; a member gets a clear 403-style error", async () => {
    const alice = await signUp("alice-admin@example.com", "Alice Admin");
    const carol = await signUp("carol-member@example.com", "Carol Member");
    const aliceToken = await mintToken(discovery, alice.id);

    // Alice is admin of her personal company. Make Carol a *member* of
    // Alice's company instead of admin of her own: drop Carol's personal
    // membership + company, then add her to Alice's company as member.
    const aliceMembership = await memberRow(alice.id);
    expect(aliceMembership?.role).toBe("admin");
    const carolMembership = await memberRow(carol.id);
    expect(carolMembership).not.toBeNull();
    await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
      .bind(carol.id)
      .run();
    await env.DB.prepare("DELETE FROM organization WHERE id = ?")
      .bind(carolMembership!.organization_id)
      .run();
    await env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(
        crypto.randomUUID(),
        aliceMembership!.organization_id,
        carol.id,
        Date.now(),
      )
      .run();

    const carolToken = await mintToken(discovery, carol.id);

    // Admin sees both members.
    const adminList = await callTool(
      "list_company_members",
      {},
      20,
      aliceToken,
    );
    expect(toolResult(adminList).isError).toBeUndefined();
    const adminResult = toolResult(adminList).structuredContent as {
      organizationId: string;
      members: { userId: string; email: string; role: string }[];
      count: number;
    };
    expect(adminResult.organizationId).toBe(aliceMembership!.organization_id);
    expect(adminResult.count).toBe(2);
    expect(
      adminResult.members.find((m) => m.userId === carol.id)?.role,
    ).toBe("member");
    expect(
      adminResult.members.find((m) => m.userId === alice.id)?.role,
    ).toBe("admin");

    // Member gets a clear forbidden error — and learns nothing else.
    const memberList = await callTool(
      "list_company_members",
      {},
      21,
      carolToken,
    );
    expect(toolResult(memberList).isError).toBe(true);
    expect(toolResult(memberList).content?.[0]?.text).toContain("Forbidden");
    expect(toolResult(memberList).content?.[0]?.text).toContain('"member"');
    expect(toolResult(memberList).structuredContent).toBeUndefined();
  });
});
