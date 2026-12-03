import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Step 01 statelessness test: 20 concurrent tools/call requests to `greet`,
// each with a different name, must each get back its OWN name. If the
// McpServer were created once at module level instead of inside the factory,
// the requests would share one server instance and could leak state between
// calls; with a fresh server per request (via createMcpHandler's factory),
// every response is independent.

const MCP_URL = "http://localhost/mcp";

// The MCP SDK v2 handler requires a Host header (it answers 403
// "Missing Host header" without one), and SELF.fetch does not set one.
// Accept must include text/event-stream (Streamable HTTP requires it —
// without it the handler answers 406), so responses arrive as SSE and the
// helper below parses the `data:` line out of the stream.
const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  Host: "localhost",
};

async function readResult(response: Response) {
  expect(response.status).toBe(200);
  const text = await response.text();
  const dataLine = text
    .split("\n")
    .find((line) => line.startsWith("data: "));
  expect(dataLine).toBeDefined();
  return JSON.parse(dataLine!.slice("data: ".length)) as {
    result?: {
      content?: { type: string; text: string }[];
      isError?: boolean;
    };
    error?: { message: string };
  };
}

async function callGreet(name: string, id: number) {
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  const body = await readResult(response);
  expect(body.error).toBeUndefined();
  const text = body.result?.content?.[0]?.text ?? "";
  return text;
}

describe("statelessness: 20 concurrent greet calls", () => {
  it("returns each caller's own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer-${i + 1}`);
    const results = await Promise.all(
      names.map((name, i) => callGreet(name, i + 1)),
    );
    for (const [i, name] of names.entries()) {
      expect(results[i]).toContain(name);
      expect(results[i]).toBe(`Hello, ${name}! Welcome to Stockroom.`);
    }
  });

  it("get_time answers in a requested timezone and rejects a bad one cleanly", async () => {
    const ok = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 100,
        method: "tools/call",
        params: { name: "get_time", arguments: { timezone: "Asia/Karachi" } },
      }),
    });
    const okBody = await readResult(ok);
    expect(okBody.result?.content?.[0]?.text).toContain("Asia/Karachi");

    const bad = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: { name: "get_time", arguments: { timezone: "Not/AZone" } },
      }),
    });
    const badBody = await readResult(bad);
    expect(badBody.result?.isError).toBe(true);
    expect(badBody.result?.content?.[0]?.text).toContain("don't recognise");
  });
});
