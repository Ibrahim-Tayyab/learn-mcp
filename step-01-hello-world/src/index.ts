import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Step 01 — Hello world: a minimal remote MCP server for Stockroom.
// Stateless by design: the handler is created once at module level, and the
// factory below builds a FRESH McpServer (and registers the tools) for every
// request. Nothing about a request is kept in module scope — anything that
// must last between calls belongs in a store (KV, D1, Neon, Durable Object),
// never in memory.

const GreetInput = z.object({
  name: z
    .string()
    .min(1, "name must not be empty")
    .max(100, "name must be at most 100 characters")
    .describe("The name of the person to greet"),
});

const GreetOutput = z.object({
  greeting: z.string().describe("The greeting message"),
});

const GetTimeInput = z.object({
  timezone: z
    .string()
    .min(1, "timezone must not be empty")
    .max(64, "timezone must be at most 64 characters")
    .optional()
    .describe(
      "Optional IANA timezone (for example 'Asia/Karachi' or 'Europe/London'). Defaults to UTC.",
    ),
});

const GetTimeOutput = z.object({
  time: z.string().describe("The current date and time in the requested timezone"),
  timezone: z.string().describe("The timezone the time is reported in"),
});

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Return a friendly greeting for a person by name. Use it to say hello to a Stockroom customer or colleague.",
      inputSchema: GreetInput,
      outputSchema: GreetOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get current time",
      description:
        "Return the current date and time, optionally in a given IANA timezone (for example 'Asia/Karachi'). Use it when a time, date or timezone matters to the answer.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        return {
          content: [{ type: "text", text: `The current time is ${time} (${tz}).` }],
          structuredContent: { time, timezone: tz },
        };
      } catch {
        // Invalid IANA timezone: say so clearly instead of throwing.
        return {
          content: [
            {
              type: "text",
              text: `I don't recognise the timezone "${tz}". Please use a valid IANA timezone such as "Asia/Karachi" or "UTC".`,
            },
          ],
          isError: true,
        };
      }
    },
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
