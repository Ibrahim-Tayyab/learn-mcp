import { describe, expect, it } from "vitest";
import { createWorkersCimdFetch } from "../src/cimd-fetch";

// Unit tests for the Workers CIMD fetch transport (step 04, prompt 8):
// it must refuse redirects but let 304 Not Modified through. The fetch
// implementation is injected, so no network is involved: the stub records
// every URL it was asked for, which proves a redirect target is never
// fetched.

function stubFetch(
  responses: Map<string, { status: number; body: string }>,
  calls: string[],
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input instanceof URL ? input.href : input);
    calls.push(url);
    const found = responses.get(url);
    if (!found) return new Response("not found", { status: 404 });
    return new Response(found.body, { status: found.status });
  }) as typeof fetch;
}

const DOC_URL = "https://chatgpt.com/oauth/client.json";

describe("createWorkersCimdFetch", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect without following it`, async () => {
      const calls: string[] = [];
      const target = "https://evil.example.com/client.json";
      const fetchImpl = stubFetch(
        new Map([
          [DOC_URL, { status, body: "" }],
          [target, { status: 200, body: '{"client_id":"evil"}' }],
        ]),
        calls,
      );
      const fetchResource = createWorkersCimdFetch(fetchImpl);
      const response = await fetchResource(DOC_URL, {
        headers: { "If-None-Match": '"abc"' },
      });
      // The redirect itself is returned, unfollowed: the caller (the
      // CIMD plugin) treats a non-200 as a failed fetch, and the target
      // was never requested.
      expect(response.status).toBe(status);
      expect(calls).toEqual([DOC_URL]);
    });
  }

  it("lets 304 Not Modified through (If-None-Match revalidation)", async () => {
    const calls: string[] = [];
    const fetchImpl = stubFetch(
      new Map([[DOC_URL, { status: 304, body: "" }]]),
      calls,
    );
    const fetchResource = createWorkersCimdFetch(fetchImpl);
    const response = await fetchResource(DOC_URL, {
      headers: { "If-None-Match": '"abc"' },
    });
    expect(response.status).toBe(304);
    expect(calls).toEqual([DOC_URL]);
  });

  it("passes a 200 document through", async () => {
    const calls: string[] = [];
    const body = '{"client_id":"https://chatgpt.com/oauth/client.json"}';
    const fetchImpl = stubFetch(
      new Map([[DOC_URL, { status: 200, body }]]),
      calls,
    );
    const fetchResource = createWorkersCimdFetch(fetchImpl);
    const response = await fetchResource(DOC_URL);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(calls).toEqual([DOC_URL]);
  });

  it("refuses non-HTTPS metadata URLs (except http loopback)", async () => {
    const fetchResource = createWorkersCimdFetch(
      stubFetch(new Map(), []),
    );
    await expect(
      fetchResource("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/non-HTTPS/);
    await expect(
      fetchResource("ftp://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/unsupported scheme/);
  });

  it("allows http loopback (local development)", async () => {
    const calls: string[] = [];
    const fetchImpl = stubFetch(
      new Map([
        [
          "http://localhost:8080/client.json",
          { status: 200, body: "{}" },
        ],
      ]),
      calls,
    );
    const fetchResource = createWorkersCimdFetch(fetchImpl);
    const response = await fetchResource("http://localhost:8080/client.json");
    expect(response.status).toBe(200);
    expect(calls).toEqual(["http://localhost:8080/client.json"]);
  });

  it("refuses URLs with embedded credentials", async () => {
    const fetchResource = createWorkersCimdFetch(
      stubFetch(new Map(), []),
    );
    await expect(
      fetchResource("https://user:pass@chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/credentials/);
  });

  it("refuses private / special-use IP-literal hosts", async () => {
    const calls: string[] = [];
    const fetchResource = createWorkersCimdFetch(
      stubFetch(new Map(), []),
    );
    for (const url of [
      "https://192.168.1.10/client.json",
      "https://10.0.0.5/client.json",
      "https://172.16.0.9/client.json",
      "https://169.254.1.1/client.json",
    ]) {
      await expect(fetchResource(url)).rejects.toThrow(/special-use/);
    }
    expect(calls).toEqual([]);
  });
});
