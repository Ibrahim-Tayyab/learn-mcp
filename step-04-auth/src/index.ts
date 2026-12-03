import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { drizzle } from "drizzle-orm/d1";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  createAuth,
  isAdminRole,
  resolveCaller,
  resourceUrl,
  toAuthInfo,
} from "./auth";
import type { Caller } from "./auth";
import * as schema from "./db/auth-schema";
import { consentPage, signInPage } from "./pages";

// Step 04 — The notes server from step 03, now behind sign-in.
//
// Better Auth (OAuth) + D1 guard /mcp: every request needs a valid access
// token, and every tool call knows who is calling. Each user belongs to a
// company (an organization) with a role (member or admin); a first sign-in
// creates their personal company. Notes stay in Workers KV, but every key
// is now prefixed by company and owner —
//   org:<orgId>:user:<userId>:note:<noteId>
// — so each user sees only their own notes. A new admin-only tool,
// list_company_members, shows a role check at work.
//
// Stateless by design, as in steps 01–03: the handler is created per
// request, and the factory builds a FRESH McpServer on every request. The
// notes live in KV — never in the Worker's memory. Auth data (users,
// sessions, organizations, members, OAuth clients and tokens) lives in D1.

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

const ListCompanyMembersInput = z.object({});

const ListCompanyMembersOutput = z.object({
  organizationId: z.string(),
  organizationName: z.string(),
  members: z.array(
    z.object({
      userId: z.string(),
      email: z.string(),
      name: z.string(),
      role: z.string(),
      joinedAt: z.string(),
    }),
  ),
  count: z.number(),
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

// Per-user KV keys. The org AND the user are in every key: two users in
// the same company still cannot see each other's notes, and no tool ever
// takes an org or user id as input — the prefix comes only from the
// verified token, via the caller resolved on this request.
function notePrefix(caller: Caller): string {
  return `org:${caller.orgId}:user:${caller.userId}:note:`;
}

function noteKey(caller: Caller, id: string): string {
  return `${notePrefix(caller)}${id}`;
}

async function readNote(caller: Caller, id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(noteKey(caller, id), "json");
}

async function listAllNotes(caller: Caller): Promise<Note[]> {
  const page = await env.NOTES.list({ prefix: notePrefix(caller), limit: 100 });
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

function forbiddenError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

// Tell connected clients the resource list changed after a create or
// delete, using the current request's notify controls. Best effort: a
// notification must never break the tool call that triggered it.
async function notifyResourcesChanged(ctx: ServerContext): Promise<void> {
  try {
    await ctx.mcpReq.notify({
      method: "notifications/resources/list_changed",
    });
  } catch {
    // Notifications are best effort; the note was already saved/deleted.
  }
}

function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  // ---- Tools (the model chooses) -------------------------------------

  server.registerTool(
    "list_notes",
    {
      title: "List my notes",
      description:
        "List your own Stockroom account notes, newest first. Use it to see what notes exist before reading, updating or deleting one — for example 'what notes do we have for Karachi Foods?' You only ever see your own notes.",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const notes = await listAllNotes(caller);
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
      title: "Read one of my notes",
      description:
        "Read one of your own Stockroom account notes by its id, with its full text. Use it after list_notes to see the detail of a note — for example 'show me the note about Ali at Karachi Foods'.",
      inputSchema: GetNoteInput,
      outputSchema: GetNoteOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const note = await readNote(caller, id);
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
      title: "Create a note",
      description:
        "Create a new Stockroom account note with a short title and the full text. Use it to record something a customer or sales rep said — for example 'called Ali at Karachi Foods, wants a price list on Friday'. Returns the new note with its id. The note belongs to you; nobody else in your company can see it.",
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
      await env.NOTES.put(noteKey(caller, note.id), JSON.stringify(note));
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
      title: "Delete one of my notes",
      description:
        "Permanently delete one of your own Stockroom account notes by its id. This cannot be undone, so only delete a note when the user clearly asked for that exact note to be removed.",
      inputSchema: DeleteNoteInput,
      outputSchema: DeleteNoteOutput,
      annotations: { destructiveHint: true },
    },
    async ({ id }, ctx) => {
      const note = await readNote(caller, id);
      if (!note) return notFoundError(id);
      await env.NOTES.delete(noteKey(caller, id));
      await notifyResourcesChanged(ctx);
      return {
        content: [{ type: "text", text: `Note deleted: "${note.title}" (id: ${id}).` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the members of your company (organization): each member's user id, email, name, role and join date. Admins only — members get a clear error instead. Use it to see who is on your team before sharing or assigning work.",
      inputSchema: ListCompanyMembersInput,
      outputSchema: ListCompanyMembersOutput,
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!isAdminRole(caller.role)) {
        return forbiddenError(
          `Forbidden: only company admins can list company members. ` +
            `Your role in ${caller.orgName || "your company"} is "${caller.role}". ` +
            `Ask a company admin to list members for you.`,
        );
      }
      // Read straight from the membership table (the same table the org
      // plugin writes), joined to users for names and emails. The org id
      // comes from the verified token, never from tool input.
      const db = drizzle(env.DB);
      const rows = await db
        .select({
          userId: schema.member.userId,
          role: schema.member.role,
          joinedAt: schema.member.createdAt,
          email: schema.user.email,
          name: schema.user.name,
        })
        .from(schema.member)
        .innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
        .where(eq(schema.member.organizationId, caller.orgId))
        .orderBy(asc(schema.member.createdAt));
      const members = rows.map((row) => ({
        userId: row.userId,
        email: row.email,
        name: row.name,
        role: row.role,
        joinedAt: row.joinedAt.toISOString(),
      }));
      const text =
        members.length === 0
          ? `No members found in ${caller.orgName || caller.orgId}.`
          : members
              .map((m) => `- ${m.name} (${m.email}) — ${m.role}`)
              .join("\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          organizationId: caller.orgId,
          organizationName: caller.orgName,
          members,
          count: members.length,
        },
      };
    },
  );

  // ---- Resources (the app or user chooses to attach) ------------------
  // Scoped to the caller exactly like the tools: only their own notes.

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await listAllNotes(caller);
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
        "One of your own Stockroom account notes, with its full text. Attach it to a chat when a rep or manager wants the model to work from a specific note — for example the note about Ali at Karachi Foods.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // A template variable can match more than one segment, so the SDK
      // types it string | string[]; a note id is a single segment.
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const note = await readNote(caller, id);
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
        "Summarize your Stockroom account notes — the week's notes, grouped by customer or topic, with the action items. Optionally focus on one word, such as a customer name.",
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

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Sign-in / consent pages for the OAuth flow (plain HTML, same origin).
    if (url.pathname === "/sign-in" && request.method === "GET") {
      return new Response(signInPage(), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    if (url.pathname === "/consent" && request.method === "GET") {
      return new Response(consentPage(), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // Better Auth owns /api/auth/* (sign-up, sign-in, session, OAuth
    // endpoints, JWKS) and the well-known discovery documents.
    if (
      url.pathname === "/api/auth" ||
      url.pathname.startsWith("/api/auth/") ||
      url.pathname.startsWith("/.well-known/")
    ) {
      const auth = createAuth(env);
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      // CORS preflight never needs a token; answer it directly so a
      // browser-based client can probe the endpoint.
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
            "Access-Control-Allow-Headers":
              "Content-Type, Authorization, DPoP, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
            "Access-Control-Expose-Headers":
              "WWW-Authenticate, Mcp-Session-Id",
            "Access-Control-Max-Age": "86400",
          },
        });
      }

      const auth = createAuth(env);
      const db = drizzle(env.DB);
      const resource = resourceUrl(env);
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          const userId =
            typeof claims.sub === "string" ? claims.sub : "";
          if (!userId) {
            return jsonResponse(
              {
                jsonrpc: "2.0",
                error: {
                  code: -32001,
                  message: "Authenticated token has no user id (sub).",
                },
                id: null,
              },
              401,
            );
          }
          // Membership and role are re-checked in D1 on every request.
          const caller = await resolveCaller(db, auth, userId);
          if (!caller) {
            return jsonResponse(
              {
                jsonrpc: "2.0",
                error: {
                  code: -32001,
                  message: "No user or company found for this token.",
                },
                id: null,
              },
              401,
            );
          }
          const rawToken =
            req.headers
              .get("Authorization")
              ?.replace(/^Bearer\s+/i, "") ?? "";
          const authInfo = toAuthInfo(rawToken, claims, caller, resource);
          const mcpHandler = createMcpHandler(() => createServer(caller));
          return mcpHandler.fetch(req, { authInfo });
        },
        { resource },
      );
      return protectedHandler(request);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(
        "Stockroom MCP server (step 04 — Better Auth + D1).\n" +
          "MCP endpoint: POST /mcp (OAuth bearer <redacted> token required).\n" +
          "Sign in: /sign-in\n" +
          "Discovery: /.well-known/oauth-protected-resource/mcp\n",
        { headers: { "Content-Type": "text/plain; charset=utf-8" } },
      );
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
