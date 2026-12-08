import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  callTool,
  discover,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { logEvent, withSpan, withToolLogging } from "../src/logging";

// Step 17 logging tests.
//
// Part 1 is a unit test of src/logging.ts: it captures console.log and
// asserts the shape of every line — one JSON object per line, with ts,
// event, tool and result — and that arguments, row contents and
// personal data never appear in a line. A tool's arguments can hold a
// customer's name; the log records only that a call happened, how long
// it took, and how it ended.
//
// Part 2 calls a real tool through the live worker (real D1, real auth)
// and proves the wrapper is transparent: the handler's result reaches
// the caller unchanged, whether the call succeeds (NEON_TEST_URL set)
// or fails cleanly ("Neon is not configured" without it). The worker
// runs in its own isolate, so its own log lines cannot be captured
// from this file — the lines themselves are asserted in part 1, and
// part 2 asserts the wrapper does not change what the caller sees.

type LogLine = Record<string, unknown>;

function parseLines(spy: ReturnType<typeof vi.spyOn>): LogLine[] {
  return spy.mock.calls.map((call: unknown[]) => {
    const raw = String(call[0]);
    return JSON.parse(raw) as LogLine;
  });
}

describe("logEvent", () => {
  it("emits one JSON object per line with ts, event and the given fields", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      logEvent("import_completed", { importId: "imp-1", rows: 2 });
      const lines = parseLines(spy);
      expect(lines).toHaveLength(1);
      expect(lines[0].event).toBe("import_completed");
      expect(lines[0].importId).toBe("imp-1");
      expect(lines[0].rows).toBe(2);
      expect(Number.isNaN(Date.parse(String(lines[0].ts)))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("never throws — a value JSON cannot stringify is swallowed, not fatal", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      expect(() => logEvent("bad_fields", { circular })).not.toThrow();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("withToolLogging", () => {
  it("logs a start line and an ok completion line, and passes the result through unchanged", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const out = { content: [{ type: "text", text: "done" }] };
      const wrapped = withToolLogging("find_products", "user-1", "org-1", async (_args: unknown, _extra: unknown) => out);
      await expect(wrapped({ description: "chairs" }, {})).resolves.toBe(out);
      const lines = parseLines(spy);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({
        event: "tool_call_start",
        tool: "find_products",
        userId: "user-1",
        orgId: "org-1",
      });
      expect(lines[1]).toMatchObject({
        event: "tool_call",
        tool: "find_products",
        userId: "user-1",
        orgId: "org-1",
        result: "ok",
      });
      expect(typeof lines[1].durationMs).toBe("number");
      // Step 21 (M7): one request id per call, the same on both lines,
      // so a call's start and completion join in the log stream.
      expect(typeof lines[0].requestId).toBe("string");
      expect(lines[0].requestId).toBeTruthy();
      expect(lines[1].requestId).toBe(lines[0].requestId);
    } finally {
      spy.mockRestore();
    }
  });

  it("mints a fresh request id per call, so two calls do not share one", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const out = { content: [{ type: "text", text: "done" }] };
      const wrapped = withToolLogging("find_products", "user-1", "org-1", async (_args: unknown, _extra: unknown) => out);
      await wrapped({}, {});
      await wrapped({}, {});
      const lines = parseLines(spy);
      expect(lines).toHaveLength(4);
      expect(lines[0].requestId).not.toBe(lines[2].requestId);
      expect(lines[1].requestId).toBe(lines[0].requestId);
      expect(lines[3].requestId).toBe(lines[2].requestId);
    } finally {
      spy.mockRestore();
    }
  });

  it("never logs the arguments — a customer name in the args stays out of every line", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const wrapped = withToolLogging("bulk_import_orders", "user-1", "org-1", async (_args: unknown, _extra: unknown) => ({
        content: [{ type: "text", text: "added" }],
      }));
      await wrapped(
        { customerId: "11111111-1111-4111-8111-111111111111", productId: "x", quantity: 1 },
        {},
      );
      const raw = spy.mock.calls.map((call) => String(call[0])).join("\n");
      expect(raw).not.toContain("11111111-1111-4111-8111-111111111111");
    } finally {
      spy.mockRestore();
    }
  });

  it("logs result error when the handler returns isError, and passes the value through", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const out = { isError: true, content: [{ type: "text", text: "no db" }] };
      const wrapped = withToolLogging("find_products", "user-1", "org-1", async (_args: unknown, _extra: unknown) => out);
      await expect(wrapped({}, {})).resolves.toBe(out);
      const lines = parseLines(spy);
      expect(lines[1]).toMatchObject({ event: "tool_call", result: "error" });
    } finally {
      spy.mockRestore();
    }
  });

  it("logs result error with the error type, and re-throws the same error", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const wrapped = withToolLogging("find_products", "user-1", "org-1", async (_args: unknown, _extra: unknown) => {
        throw new Error("boom");
      });
      await expect(wrapped({}, {})).rejects.toThrow("boom");
      const lines = parseLines(spy);
      expect(lines[1]).toMatchObject({
        event: "tool_call",
        result: "error",
        errorType: "Error",
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("logs result refused when the error carries the RunRefused marker", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const wrapped = withToolLogging("get_import_status", "user-1", "org-1", async (_args: unknown, _extra: unknown) => {
        throw new Error("RunRefused: the user declined the confirmation");
      });
      await expect(wrapped({}, {})).rejects.toThrow("RunRefused: ");
      const lines = parseLines(spy);
      expect(lines[1]).toMatchObject({ event: "tool_call", result: "refused" });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("withSpan", () => {
  it("logs one completion line with the span name, fields, duration and ok", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        withSpan("import.create", { runId: "run-1" }, async () => "started"),
      ).resolves.toBe("started");
      const lines = parseLines(spy);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        event: "span",
        span: "import.create",
        runId: "run-1",
        result: "ok",
      });
      expect(typeof lines[0].durationMs).toBe("number");
    } finally {
      spy.mockRestore();
    }
  });

  it("logs result error with the error type, and re-throws", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        withSpan("db.query", {}, async () => {
          throw new TypeError("bad query");
        }),
      ).rejects.toThrow("bad query");
      const lines = parseLines(spy);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        event: "span",
        span: "db.query",
        result: "error",
        errorType: "TypeError",
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the logging wrapper around a real tool call", () => {
  let discovery: Discovery;
  let token: string;

  beforeAll(async () => {
    discovery = await discover();
    const user = await signUp(
      `log-${Date.now()}@example.com`,
      "Logging Test",
    );
    token = await mintToken(discovery, user.id);
  });

  it("passes the handler result through unchanged — success with a database, clean failure without one", async () => {
    const messages = await callTool("find_products", { description: "a chair for sitting all day" }, 1, token);
    const out = toolResult(messages);
    expect(out.content?.[0]?.type).toBe("text");
    // Without NEON_TEST_URL the tool fails cleanly instead of crashing;
    // with it, it returns matches (or an empty list). Either way the
    // wrapper must not change what the caller sees. The clean failure
    // names whichever binding is missing first: the AI embedding
    // binding in this sandbox ("Binding AI needs to be run remotely")
    // or Neon ("Neon is not configured") on a live Worker.
    if (out.isError) {
      expect(out.content?.[0]?.text).toMatch(
        /Neon is not configured|Binding AI needs to be run remotely/,
      );
    } else {
      expect(out.structuredContent).toBeDefined();
    }
  });
});
