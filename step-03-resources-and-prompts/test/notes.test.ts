import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Step 03 tests: the notes tools from step 02, plus the new resources and
// prompt, plus the list-changed notification. KV is simulated locally by
// the Vitest plugin (isolated per test file), so no Cloudflare account is
// needed to run these.

const MCP_URL = "http://localhost/mcp";

// The MCP SDK v2 handler requires a Host header (it answers 403
// "Missing Host header" without one), and SELF.fetch does not set one.
// Accept must include text/event-stream (Streamable HTTP requires it —
// without it the handler answers 406), so responses arrive as SSE and the
// helpers below parse the `data:` lines out of the stream. A response can
// carry several messages: a notification first (for example
// notifications/resources/list_changed after create_note), then the result.
const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  Host: "localhost",
};

type JsonRpcMessage = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  method?: string;
};

async function callMcp(
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<JsonRpcMessage[]> {
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  // Success answers arrive as SSE (`data: {...}`); a validation failure
  // answers as a plain JSON-RPC error body instead.
  const dataLines = text
    .split("\n")
    .filter((line) => line.startsWith("data: "));
  const jsonTexts = dataLines.length
    ? dataLines.map((line) => line.slice("data: ".length))
    : [text];
  return jsonTexts.map((json) => JSON.parse(json) as JsonRpcMessage);
}

function resultOf(messages: JsonRpcMessage[]): Record<string, unknown> {
  const message = messages.find((m) => m.result !== undefined);
  expect(message).toBeDefined();
  return message!.result!;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
): Promise<JsonRpcMessage[]> {
  return callMcp("tools/call", { name, arguments: args }, id);
}

function toolResult(messages: JsonRpcMessage[]): {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
} {
  return resultOf(messages) as {
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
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
    const createdNote = toolResult(created).structuredContent?.note as {
      id: string;
      title: string;
    };
    expect(createdNote.title).toBe("Ali at Karachi Foods");
    expect(createdNote.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const listed = await callTool("list_notes", {}, 2);
    const list = toolResult(listed).structuredContent as {
      notes: { id: string; title: string }[];
      count: number;
    };
    expect(list.count).toBe(1);
    expect(list.notes[0].id).toBe(createdNote.id);

    const read = await callTool("get_note", { id: createdNote.id }, 3);
    const readNote = toolResult(read).structuredContent?.note as {
      title: string;
      body: string;
    };
    expect(readNote.body).toBe("Called Ali, wants a price list on Friday.");

    const deleted = await callTool("delete_note", { id: createdNote.id }, 4);
    expect(toolResult(deleted).content?.[0]?.text).toContain("Note deleted");

    const gone = await callTool("get_note", { id: createdNote.id }, 5);
    expect(toolResult(gone).isError).toBe(true);
    expect(toolResult(gone).content?.[0]?.text).toContain("No note with id");
  });

  it("returns a recoverable error for an unknown note id", async () => {
    const messages = await callTool("get_note", { id: "no-such-note" }, 10);
    const result = toolResult(messages);
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain(
      "Call list_notes to see the notes that do exist",
    );
  });

  it("rejects an empty title with a validation error, not a crash", async () => {
    const messages = await callTool(
      "create_note",
      { title: "", body: "x" },
      20,
    );
    // Zod validation fails before the handler runs. The SDK returns it as a
    // tool result with isError: true (not a JSON-RPC error), worded so the
    // model can fix the call: "Input validation error: Invalid arguments
    // for tool create_note: title: title must not be empty".
    const result = toolResult(messages);
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toMatch(
      /Input validation error.*title must not be empty/,
    );
  });

  it("sends a resources list-changed notification when a note is created", async () => {
    const messages = await callTool(
      "create_note",
      { title: "Notification check", body: "Does the stream carry it?" },
      30,
    );
    const notification = messages.find(
      (m) => m.method === "notifications/resources/list_changed",
    );
    expect(notification).toBeDefined();
    // The tool result still arrives after the notification.
    expect(toolResult(messages).structuredContent).toBeDefined();
  });
});

describe("notes as resources", () => {
  it("lists each note as a note:// resource and reads its text", async () => {
    const created = await callTool(
      "create_note",
      { title: "Resource note", body: "This is the note's full text." },
      40,
    );
    const noteId = (
      toolResult(created).structuredContent?.note as { id: string }
    ).id;

    const listed = await callMcp("resources/list", {}, 41);
    const resources = resultOf(listed).resources as {
      uri: string;
      name: string;
      mimeType: string;
    }[];
    const mine = resources.find((r) => r.uri === `note://${noteId}`);
    expect(mine).toBeDefined();
    expect(mine?.name).toBe("Resource note");
    expect(mine?.mimeType).toBe("text/plain");

    const read = await callMcp(
      "resources/read",
      { uri: `note://${noteId}` },
      42,
    );
    const contents = resultOf(read).contents as {
      uri: string;
      mimeType: string;
      text: string;
    }[];
    expect(contents[0].text).toBe("Resource note\n\nThis is the note's full text.");
  });

  it("advertises the note://{id} template", async () => {
    const listed = await callMcp("resources/templates/list", {}, 50);
    const templates = resultOf(listed).resourceTemplates as {
      uriTemplate: string;
      name: string;
    }[];
    expect(templates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("returns a not-found error for an unknown note URI", async () => {
    const messages = await callMcp(
      "resources/read",
      { uri: "note://no-such-note" },
      60,
    );
    const error = messages.find((m) => m.error !== undefined)?.error;
    expect(error).toBeDefined();
    expect(error?.message).toContain("no-such-note");
  });
});

describe("summarize_notes prompt", () => {
  it("lists the prompt and returns messages that use the notes tools", async () => {
    const listed = await callMcp("prompts/list", {}, 70);
    const prompts = resultOf(listed).prompts as {
      name: string;
      description: string;
      arguments?: { name: string; required?: boolean }[];
    }[];
    const prompt = prompts.find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt?.arguments?.map((a) => a.name)).toContain("tag");
    expect(prompt?.arguments?.find((a) => a.name === "tag")?.required).toBe(
      false,
    );

    const got = await callMcp(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "Karachi" } },
      71,
    );
    const messages = resultOf(got).messages as {
      role: string;
      content: { type: string; text: string };
    }[];
    expect(messages[0].role).toBe("user");
    expect(messages[0].content.text).toContain("Karachi");
    expect(messages[0].content.text).toContain("list_notes");
  });
});
