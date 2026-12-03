import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Step 02 notes tests: the full create → list → get → delete flow against
// the Worker's KV binding, plus the recoverable errors. KV is simulated
// locally by the Vitest plugin (isolated per test file), so no Cloudflare
// account is needed to run these.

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

type ToolResult = {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
): Promise<{ result?: ToolResult; error?: { message: string } }> {
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  // Success answers arrive as SSE (`data: {...}`); a validation failure
  // answers as a plain JSON-RPC error body instead.
  const dataLine = text
    .split("\n")
    .find((line) => line.startsWith("data: "));
  const jsonText = dataLine ? dataLine.slice("data: ".length) : text;
  return JSON.parse(jsonText) as {
    result?: ToolResult;
    error?: { message: string };
  };
}

function structured<T>(body: { result?: ToolResult }): T {
  return body.result?.structuredContent as T;
}

describe("notes toolset", () => {
  it("creates, lists, reads and deletes a note", async () => {
    const created = await callTool(
      "create_note",
      {
        title: "Ali at Karachi Foods",
        body: "Called Ali, wants a price list on Friday.",
      },
      1,
    );
    expect(created.error).toBeUndefined();
    expect(created.result?.isError).toBeUndefined();
    const createdNote = structured<{ note: { id: string; title: string } }>(
      created,
    ).note;
    expect(createdNote.title).toBe("Ali at Karachi Foods");
    expect(createdNote.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const listed = await callTool("list_notes", {}, 2);
    const list = structured<{
      notes: { id: string; title: string }[];
      count: number;
    }>(listed);
    expect(list.count).toBe(1);
    expect(list.notes[0].id).toBe(createdNote.id);

    const read = await callTool("get_note", { id: createdNote.id }, 3);
    const readNote = structured<{
      note: { title: string; body: string };
    }>(read).note;
    expect(readNote.body).toBe("Called Ali, wants a price list on Friday.");

    const deleted = await callTool("delete_note", { id: createdNote.id }, 4);
    expect(deleted.result?.content?.[0]?.text).toContain("Note deleted");

    const gone = await callTool("get_note", { id: createdNote.id }, 5);
    expect(gone.result?.isError).toBe(true);
    expect(gone.result?.content?.[0]?.text).toContain("No note with id");
  });

  it("returns a recoverable error for an unknown note id", async () => {
    const body = await callTool("get_note", { id: "no-such-note" }, 10);
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain(
      "Call list_notes to see the notes that do exist",
    );
  });

  it("rejects an empty title with a validation error, not a crash", async () => {
    const body = await callTool(
      "create_note",
      { title: "", body: "x" },
      20,
    );
    // Zod validation fails before the handler runs. The SDK returns it as a
    // tool result with isError: true (not a JSON-RPC error), worded so the
    // model can fix the call: "Input validation error: Invalid arguments
    // for tool create_note: title: title must not be empty".
    expect(body.error).toBeUndefined();
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(
      /Input validation error.*title must not be empty/,
    );
  });
});
