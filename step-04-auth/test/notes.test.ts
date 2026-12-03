import { describe, expect, it } from "vitest";
import {
  callMcp,
  callTool,
  discover,
  mintToken,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";

// Step 04 tests: the notes tools, resources and prompt from step 03, now
// behind Better Auth. Every call carries a real MCP access token minted
// with the JWT plugin's own D1 key (see test/helpers.ts). KV and D1 are
// simulated locally by the Vitest plugin, so no Cloudflare account is
// needed to run these.

let discovery: Discovery;
let token: string;

describe("notes toolset (authenticated)", () => {
  it("creates, lists, reads and deletes a note", async () => {
    discovery = await discover();
    const alice = await signUp("alice-notes@example.com", "Alice Notes");
    token = await mintToken(discovery, alice.id);

    const created = await callTool(
      "create_note",
      {
        title: "Ali at Karachi Foods",
        body: "Called Ali, wants a price list on Friday.",
      },
      1,
      token,
    );
    const createdNote = toolResult(created).structuredContent?.note as {
      id: string;
      title: string;
    };
    expect(createdNote.title).toBe("Ali at Karachi Foods");
    expect(createdNote.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const listed = await callTool("list_notes", {}, 2, token);
    const list = toolResult(listed).structuredContent as {
      notes: { id: string; title: string }[];
      count: number;
    };
    expect(list.count).toBe(1);
    expect(list.notes[0].id).toBe(createdNote.id);

    const read = await callTool("get_note", { id: createdNote.id }, 3, token);
    const readNote = toolResult(read).structuredContent?.note as {
      title: string;
      body: string;
    };
    expect(readNote.body).toBe("Called Ali, wants a price list on Friday.");

    const deleted = await callTool(
      "delete_note",
      { id: createdNote.id },
      4,
      token,
    );
    expect(toolResult(deleted).content?.[0]?.text).toContain("Note deleted");

    const gone = await callTool("get_note", { id: createdNote.id }, 5, token);
    expect(toolResult(gone).isError).toBe(true);
    expect(toolResult(gone).content?.[0]?.text).toContain("No note with id");
  });

  it("returns a recoverable error for an unknown note id", async () => {
    const messages = await callTool("get_note", { id: "no-such-note" }, 10, token);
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
      token,
    );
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
      token,
    );
    const notification = messages.find(
      (m) => m.method === "notifications/resources/list_changed",
    );
    expect(notification).toBeDefined();
    expect(toolResult(messages).structuredContent).toBeDefined();
  });

  it("lists list_company_members among the tools", async () => {
    const listed = await callMcp("tools/list", {}, 35, token);
    const tools = resultOf(listed).tools as { name: string }[];
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "list_notes",
        "get_note",
        "create_note",
        "delete_note",
        "list_company_members",
      ]),
    );
  });
});

describe("notes as resources (authenticated, per-user)", () => {
  it("lists each note as a note:// resource and reads its text", async () => {
    const created = await callTool(
      "create_note",
      { title: "Resource note", body: "This is the note's full text." },
      40,
      token,
    );
    const noteId = (
      toolResult(created).structuredContent?.note as { id: string }
    ).id;

    const listed = await callMcp("resources/list", {}, 41, token);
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
      token,
    );
    const contents = resultOf(read).contents as {
      uri: string;
      mimeType: string;
      text: string;
    }[];
    expect(contents[0].text).toBe("Resource note\n\nThis is the note's full text.");
  });

  it("advertises the note://{id} template", async () => {
    const listed = await callMcp("resources/templates/list", {}, 50, token);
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
      token,
    );
    const error = messages.find((m) => m.error !== undefined)?.error;
    expect(error).toBeDefined();
    expect(error?.message).toContain("no-such-note");
  });
});

describe("summarize_notes prompt", () => {
  it("lists the prompt and returns messages that use the notes tools", async () => {
    const listed = await callMcp("prompts/list", {}, 70, token);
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
      token,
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
