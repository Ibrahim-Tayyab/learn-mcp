import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Step 03 — Notes as tools, resources and a prompt for Stockroom.
//
// The same notes from step 02, now reachable three ways:
//   - tools (the model chooses): list_notes, get_note, create_note, delete_note
//   - resources (the app or user chooses to attach): note://{id}
//   - prompt (the user picks from a menu): summarize_notes
//
// Stateless by design, as in steps 01 and 02: the handler is created once
// at module level, and the factory builds a FRESH McpServer on every
// request. The notes live in KV — never in the Worker's memory — because
// Cloudflare may run many copies of this Worker, and anything kept in
// memory can vanish between calls (or differ between copies). KV is
// eventually consistent (a change can take up to a minute to reach other
// regions); that is fine for notes, and business data moves to Postgres in
// step 05.

const NOTE_KEY_PREFIX = "note:";

const NoteId = z
  .string()
  .min(1, "id must not be empty")
  .max(128, "id must be at most 128 characters")
  .describe("The id of the note, as returned by list_notes or create_note");

const Note = z.object({
  id: z.string().describe("The note's id"),
  title: z.string().describe("The note's short title"),
  body: z.string().describe("The note's full text"),
  createdAt: z.string().describe("ISO timestamp of when the note was created"),
  updatedAt: z.string().describe("ISO timestamp of the note's last change"),
});

type Note = z.infer<typeof Note>;

const ListNotesInput = z.object({
  limit: z
    .number()
    .int("limit must be a whole number")
    .min(1, "limit must be at least 1")
    .max(100, "limit must be at most 100")
    .optional()
    .describe("How many notes to list, newest first. Defaults to 20, maximum 100."),
});

const ListNotesOutput = z.object({
  notes: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
  count: z.number().describe("How many notes are in this page of results"),
});

const GetNoteInput = z.object({
  id: NoteId,
});

const GetNoteOutput = z.object({
  note: Note,
});

const CreateNoteInput = z.object({
  title: z
    .string()
    .min(1, "title must not be empty")
    .max(100, "title must be at most 100 characters")
    .describe("A short title for the note, for example the customer or topic"),
  body: z
    .string()
    .min(1, "body must not be empty")
    .max(5000, "body must be at most 5000 characters")
    .describe("The full text of the note"),
});

const CreateNoteOutput = z.object({
  note: Note,
});

const DeleteNoteInput = z.object({
  id: NoteId,
});

const DeleteNoteOutput = z.object({
  id: z.string().describe("The id of the deleted note"),
  deleted: z.boolean().describe("True when the note was deleted"),
});

const SummarizeNotesArgs = z.object({
  tag: z
    .string()
    .min(1, "tag must not be empty")
    .max(100, "tag must be at most 100 characters")
    .optional()
    .describe(
      "An optional word to focus on, such as a customer name or topic. Notes have no stored tags — a tag here means 'only notes whose title or body mentions this word'.",
    ),
});

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

async function readNote(id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(noteKey(id), "json");
}

async function listAllNotes(): Promise<Note[]> {
  const page = await env.NOTES.list({ prefix: NOTE_KEY_PREFIX, limit: 100 });
  const notes: Note[] = [];
  for (const key of page.keys) {
    const note = await env.NOTES.get<Note>(key.name, "json");
    if (note) notes.push(note);
  }
  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return notes;
}

function notFoundError(id: string) {
  // `as const` keeps the "text" literal type, so this return stays
  // assignable to the tool-result type (without it, `type` widens to
  // `string` and the registerTool overloads no longer match).
  return {
    content: [
      {
        type: "text" as const,
        text: `No note with id "${id}" exists. Call list_notes to see the notes that do exist, and use one of those ids.`,
      },
    ],
    isError: true as const,
  };
}

// Tell connected clients the resource list changed after a create or
// delete, using the current request's notify controls. Best effort: a
// notification must never break the tool call that triggered it. It only
// reaches a client that is reading this same request's response stream
// (or holds a subscriptions/listen stream on this same handler instance)
// — in a stateless handler there is no shared event bus, so a client on
// another request will not see it. That is fine for this step: the client
// that just changed the notes re-lists them on its next resources/list
// call anyway.
async function notifyResourcesChanged(ctx: ServerContext): Promise<void> {
  try {
    await ctx.mcpReq.notify({
      method: "notifications/resources/list_changed",
    });
  } catch {
    // Notifications are best effort; the note was already saved/deleted.
  }
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.1.0",
  });

  // ---- Tools (the model chooses) -------------------------------------

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List Stockroom account notes, newest first. Use it to see what notes exist before reading, updating or deleting one — for example 'what notes do we have for Karachi Foods?'",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const notes = await listAllNotes();
      const page = notes.slice(0, limit ?? 20);
      const summaries = page.map(({ id, title, createdAt, updatedAt }) => ({
        id,
        title,
        createdAt,
        updatedAt,
      }));
      const text =
        summaries.length === 0
          ? "There are no account notes yet. Use create_note to add the first one."
          : summaries.map((n) => `- ${n.title} (id: ${n.id})`).join("\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: { notes: summaries, count: summaries.length },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Read one Stockroom account note by its id, with its full text. Use it after list_notes to see the detail of a note — for example 'show me the note about Ali at Karachi Foods'.",
      inputSchema: GetNoteInput,
      outputSchema: GetNoteOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (!note) return notFoundError(id);
      return {
        content: [{ type: "text", text: `${note.title}\n\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Create a new Stockroom account note with a short title and the full text. Use it to record something a customer or sales rep said — for example 'called Ali at Karachi Foods, wants a price list on Friday'. Returns the new note with its id.",
      inputSchema: CreateNoteInput,
      outputSchema: CreateNoteOutput,
    },
    async ({ title, body }, ctx) => {
      const now = new Date().toISOString();
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: now,
        updatedAt: now,
      };
      await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
      await notifyResourcesChanged(ctx);
      return {
        content: [{ type: "text", text: `Note created: "${title}" (id: ${note.id}).` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one Stockroom account note by its id. This cannot be undone, so only delete a note when the user clearly asked for that exact note to be removed.",
      inputSchema: DeleteNoteInput,
      outputSchema: DeleteNoteOutput,
      annotations: { destructiveHint: true },
    },
    async ({ id }, ctx) => {
      const note = await readNote(id);
      if (!note) return notFoundError(id);
      await env.NOTES.delete(noteKey(id));
      await notifyResourcesChanged(ctx);
      return {
        content: [{ type: "text", text: `Note deleted: "${note.title}" (id: ${id}).` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  // ---- Resources (the app or user chooses to attach) ------------------

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await listAllNotes();
        return {
          resources: notes.map((note) => ({
            uri: `note://${note.id}`,
            name: note.title,
            title: note.title,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description:
        "One Stockroom account note, with its full text. Attach it to a chat when a rep or manager wants the model to work from a specific note — for example the note about Ali at Karachi Foods.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // A template variable can match more than one segment, so the SDK
      // types it string | string[]; a note id is a single segment.
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const note = await readNote(id);
      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note with id "${id}" exists.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.body}`,
          },
        ],
      };
    },
  );

  // ---- Prompts (the user picks from a menu) ---------------------------

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Summarize the Stockroom account notes — the week's notes, grouped by customer or topic, with the action items. Optionally focus on one word, such as a customer name.",
      argsSchema: SummarizeNotesArgs,
    },
    async ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: tag
              ? `Summarize the Stockroom account notes that mention "${tag}". Use list_notes to find them, then read each one with get_note (or attach them as note:// resources) before writing the summary. Group the summary by customer or topic, list the action items, and say plainly if no notes mention "${tag}".`
              : "Summarize the Stockroom account notes. Use list_notes to find them, then read each one with get_note (or attach them as note:// resources) before writing the summary. Group the summary by customer or topic, list the action items, and say plainly if there are no notes yet.",
          },
        },
      ],
    }),
  );

  return server;
}

// Created once at module level. It holds no request data: every request gets
// its own server from createServer().
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
