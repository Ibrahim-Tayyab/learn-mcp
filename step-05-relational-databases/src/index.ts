import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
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
import {
  QUESTION_NAMES,
  currentYear,
  describeSchema,
  flatQuestionQuery,
  neonConfigured,
  normalizedQuestionQuery,
  questionTakesLimit,
  questionTakesYear,
  queryNeon,
} from "./neon";
import type { QuestionName } from "./neon";

// Step 05 — The step-04 server, now backed by Neon Postgres for its
// business data.
//
// Better Auth (OAuth) + D1 still guard /mcp (see src/auth.ts): every
// request needs a valid access token, and every tool call knows who is
// calling — their company (orgId) and role, re-read from D1 on every
// request. The KV notes tools, the note:// resource and the
// summarize_notes prompt from steps 2–4 are GONE in this step: the step
// README replaces them with sales data. Auth stays in D1; the business
// database is Neon (see src/neon.ts).
//
// Three read-only tools sit on the Neon sales schema (migration
// db/migrations/001–003: a flat staging table, then the normalized 3NF
// tables customers, categories, products, orders and order_items, each
// row owned by its company). All three are readOnlyHint, run fixed SQL
// only — the model never supplies SQL — and are scoped to the signed-in
// user's company: the org id comes from the verified token, never from
// tool input. No row-level security yet (step 06); isolation here is
// the composite (org_id, id) keys plus WHERE org_id = $1.
//
// Stateless by design, as in steps 01–04: the handler is created per
// request, and the factory builds a FRESH McpServer on every request.
// Business data lives in Neon, auth data in D1 — never in the Worker's
// memory.

const Question = z
  .enum(QUESTION_NAMES)
  .describe(
    "Which business question to answer: monthly_revenue, top_products, best_customers, revenue_by_category, orders_by_month, average_order_value, top_customers_by_orders, products_never_ordered, revenue_by_city or monthly_top_product.",
  );

const BusinessQuestionInput = z.object({
  question: Question,
  year: z
    .number()
    .int("year must be a whole number")
    .min(2000, "year must be 2000 or later")
    .max(2100, "year must be 2100 or earlier")
    .optional()
    .describe(
      "The year for the monthly questions (monthly_revenue, orders_by_month, average_order_value, monthly_top_product). Defaults to the current year. Ignored by the other questions.",
    ),
  limit: z
    .number()
    .int("limit must be a whole number")
    .min(1, "limit must be at least 1")
    .max(50, "limit must be at most 50")
    .optional()
    .describe(
      "How many rows to return for the top-N questions (top_products, best_customers, top_customers_by_orders). Defaults to 10. Ignored by the other questions.",
    ),
});

// Rows come back from pg as JSON-safe values (strings, numbers, booleans
// or null — NUMERIC arrives as a string, dates as ISO strings).
const Row = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

const BusinessQuestionOutput = z.object({
  question: z.string(),
  rows: z.array(Row),
  rowCount: z.number(),
  summary: z.string(),
});

const DescribeSchemaOutput = z.object({
  tables: z.array(
    z.object({
      schema: z.string(),
      name: z.string(),
      columns: z.array(
        z.object({
          name: z.string(),
          type: z.string(),
          nullable: z.boolean(),
          isPrimaryKey: z.boolean(),
          isForeignKey: z.boolean(),
          references: z.string().nullable(),
        }),
      ),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(
        z.object({ column: z.string(), references: z.string() }),
      ),
    }),
  ),
  summary: z.string(),
});

const CompareDesignsOutput = z.object({
  question: z.string(),
  flat: z.object({
    rows: z.array(Row),
    rowCount: z.number(),
    answerable: z.boolean(),
  }),
  normalized: z.object({
    rows: z.array(Row),
    rowCount: z.number(),
  }),
  differences: z.array(z.string()),
  anomalies: z.array(z.string()),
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

function forbiddenError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

/** A recoverable tool error. The message never contains the Neon URL. */
function toolError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

/** Strip any connection string that might have leaked into an error. */
function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/postgres(?:ql)?:\/\/\S+/g, "postgresql://[redacted]");
}

/** Sum a numeric column across rows (pg NUMERIC arrives as a string). */
function sumColumn(rows: Record<string, unknown>[], column: string): number | null {
  let total = 0;
  let seen = false;
  for (const row of rows) {
    const value = row[column];
    const n =
      typeof value === "number"
        ? value
        : typeof value === "string"
          ? Number.parseFloat(value)
          : Number.NaN;
    if (Number.isFinite(n)) {
      total += n;
      seen = true;
    }
  }
  return seen ? total : null;
}

/**
 * Compare the flat and normalized answers for one question: row counts,
 * revenue totals, and the seed's known anomalies (the quarantined
 * multi-product row, worth 2500.00, and the customer with two cities).
 */
function diffAnswers(
  question: QuestionName,
  flatRows: Record<string, unknown>[],
  normalizedRows: Record<string, unknown>[],
): { differences: string[]; anomalies: string[] } {
  const differences: string[] = [];
  const anomalies: string[] = [];
  if (flatRows.length !== normalizedRows.length) {
    differences.push(
      `The flat table returns ${flatRows.length} row(s); the normalized tables return ${normalizedRows.length}.`,
    );
  }
  const moneyColumn =
    question === "best_customers" || question === "top_customers_by_orders"
      ? "total_spent"
      : "revenue";
  const flatTotal = sumColumn(flatRows, moneyColumn);
  const normalizedTotal = sumColumn(normalizedRows, moneyColumn);
  if (flatTotal !== null && normalizedTotal !== null) {
    const delta = flatTotal - normalizedTotal;
    if (Math.abs(delta) > 0.005) {
      differences.push(
        `The flat total is ${delta.toFixed(2)} ${delta > 0 ? "higher" : "lower"} than the normalized total (${flatTotal.toFixed(2)} vs ${normalizedTotal.toFixed(2)}).`,
      );
      if (Math.abs(delta - 2500) < 0.005) {
        anomalies.push(
          "The 2500.00 gap is the quarantined multi-product row ORD-2026-028 ('Desk Lamp; Notebook Set' in one cell): it is counted in the flat table and excluded from the normalized tables, because it cannot be made atomic without inventing data.",
        );
      }
    }
  }
  if (question === "revenue_by_city") {
    const cities = new Set(
      flatRows.map((r) => String(r.city ?? "")).filter(Boolean),
    );
    if (cities.has("Islamabad") && cities.has("Rawalpindi")) {
      anomalies.push(
        "In the flat table, Bilal Ahmed / Islamabad Traders appears under two cities (Islamabad and Rawalpindi), so one customer's revenue is split across two cities. The normalized tables store one city per customer, so the revenue is reported once.",
      );
    }
  }
  if (differences.length === 0) {
    differences.push(
      "Both designs agree on this question for your company.",
    );
  }
  return { differences, anomalies };
}

function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  // ---- Tools (the model chooses) -------------------------------------

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database schema",
      description:
        "Describe the Stockroom sales database: the tables, columns and keys in the normalized 3NF design (customers, categories, products, orders, order_items) and the flat staging table (staging.flat_sales). Use it when the user asks what data exists, what the tables are, or how the design works — for example 'explain the schema'. Read-only, scoped to your company.",
      inputSchema: z.object({}),
      outputSchema: DescribeSchemaOutput,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const tables = await describeSchema(env);
        const summary =
          tables.length === 0
            ? "No sales tables were found. The migrations may not have been applied yet (npm run db:migrate)."
            : tables
                .map(
                  (t) =>
                    `- ${t.schema}.${t.name} (${t.columns.length} columns, primary key: ${t.primaryKey.join(", ") || "none"})`,
                )
                .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `Sales schema (${tables.length} tables):\n${summary}`,
            },
          ],
          structuredContent: {
            tables,
            summary: `Sales schema: ${tables.length} tables.`,
          },
        };
      } catch (error) {
        return toolError(
          `Could not read the schema: ${safeErrorMessage(error)}`,
        );
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question from sales data",
      description:
        "Answer one named business question from your company's sales data — monthly revenue, top products, best customers, revenue by category, orders by month, average order value, most frequent buyers, products never ordered, revenue by city, or the top product each month. Each question is a fixed query written in the server; the model never writes SQL. Use it when the user asks a business question in words, for example 'who bought the most?' or 'top products last quarter?'. Read-only, scoped to your company.",
      inputSchema: BusinessQuestionInput,
      outputSchema: BusinessQuestionOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ question, year, limit }) => {
      try {
        const query = normalizedQuestionQuery(
          question,
          caller.orgId,
          questionTakesYear(question) ? year : undefined,
          questionTakesLimit(question) ? limit : undefined,
        );
        const rows = await queryNeon(env, query.text, query.values);
        const summary =
          rows.length === 0
            ? `No sales data for "${question}"${questionTakesYear(question) ? ` in ${year ?? currentYear()}` : ""} in your company yet.`
            : `"${question}" returned ${rows.length} row(s) for your company.`;
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            question,
            rows,
            rowCount: rows.length,
            summary,
          },
        };
      } catch (error) {
        return toolError(
          `Could not answer "${question}": ${safeErrorMessage(error)}`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized design",
      description:
        "Run one business question against BOTH the old flat spreadsheet (staging.flat_sales) and the normalized tables, and report the differences and the anomalies the flat design causes — for example a customer with two different cities, or revenue the flat table over-counts. Use it when the user asks why the old spreadsheet was wrong, or why normalization matters — for example 'why did the spreadsheet give a customer two different cities?'. Read-only, scoped to your company. One question (products_never_ordered) cannot be answered from the flat table at all — that is itself the finding.",
      inputSchema: BusinessQuestionInput,
      outputSchema: CompareDesignsOutput,
      annotations: { readOnlyHint: true },
    },
    async ({ question, year, limit }) => {
      try {
        const normalizedQuery = normalizedQuestionQuery(
          question,
          caller.orgId,
          questionTakesYear(question) ? year : undefined,
          questionTakesLimit(question) ? limit : undefined,
        );
        const normalizedRows = await queryNeon(
          env,
          normalizedQuery.text,
          normalizedQuery.values,
        );
        const flatQuery = flatQuestionQuery(
          question,
          caller.orgId,
          questionTakesYear(question) ? year : undefined,
          questionTakesLimit(question) ? limit : undefined,
        );
        if (!flatQuery) {
          return {
            content: [
              {
                type: "text",
                text: `"${question}" cannot be answered from the flat table: a product only exists there if it was ordered, so there is no way to list products that never sold. The normalized design keeps products independently of orders, and found ${normalizedRows.length} never-ordered product(s).`,
              },
            ],
            structuredContent: {
              question,
              flat: { rows: [], rowCount: 0, answerable: false },
              normalized: {
                rows: normalizedRows,
                rowCount: normalizedRows.length,
              },
              differences: [
                "The flat table cannot answer this question at all — a product only exists in staging.flat_sales if it was ordered.",
              ],
              anomalies: [
                "A flat spreadsheet cannot list a product that was never ordered. That is the insert anomaly: the table's grain is 'order line', so it has no place to record a product (or a customer) with no order.",
              ],
            },
          };
        }
        const flatRows = await queryNeon(env, flatQuery.text, flatQuery.values);
        const { differences, anomalies } = diffAnswers(
          question,
          flatRows,
          normalizedRows,
        );
        const text =
          `Comparing "${question}" — flat vs normalized:\n` +
          differences.map((d) => `- ${d}`).join("\n") +
          (anomalies.length > 0
            ? `\nAnomalies:\n${anomalies.map((a) => `- ${a}`).join("\n")}`
            : "");
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            question,
            flat: { rows: flatRows, rowCount: flatRows.length, answerable: true },
            normalized: {
              rows: normalizedRows,
              rowCount: normalizedRows.length,
            },
            differences,
            anomalies,
          },
        };
      } catch (error) {
        return toolError(
          `Could not compare designs for "${question}": ${safeErrorMessage(error)}`,
        );
      }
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
        "Stockroom MCP server (step 05 — Neon Postgres sales data, 3NF).\n" +
          "MCP endpoint: POST /mcp (OAuth bearer token required).\n" +
          "Sign in: /sign-in\n" +
          "Discovery: /.well-known/oauth-protected-resource/mcp\n" +
          (neonConfigured(env)
            ? "Neon: configured.\n"
            : "Neon: NOT configured — set NEON_URL (wrangler secret / .dev.vars).\n"),
        { headers: { "Content-Type": "text/plain; charset=utf-8" } },
      );
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
