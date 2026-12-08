// Step 17 — structured JSON logging + custom spans (src/logging.ts).
//
// Every log line is one JSON object on one line, so Workers Logs and
// `wrangler tail` can parse it without a collector. Fields:
//   ts          ISO timestamp
//   event       "tool_call_start" | "tool_call" | "span"
//   tool        tool name (tool_call events)
//   userId      the signed-in user's id — an id only, never an email/name
//   orgId       the caller's company id — an id only, from the verified
//               token, never from tool input (step 21 M7: a tool line
//               without the company cannot be attributed to a tenant)
//   requestId   server-generated id for one tool call, the same on its
//               start and completion lines so the pair joins; the MCP
//               SDK does not expose the JSON-RPC request id to tool
//               handlers, so the wrapper mints one per invocation
//               (step 21 M7)
//   durationMs  wall time for the completed call/span
//   result      "ok" | "error" | "refused" | "declined"
//   errorType   Error constructor name on failure (never the message —
//               messages can carry row contents)
//   span        span name (span events: "db.query", "queue.send")
//
// What is NEVER logged: tool arguments, row contents, personal data
// (names, emails, order contents), secrets, connection strings, SQL
// text, queue message bodies. A tool's arguments can hold a customer's
// name or an order id; the log records only that a call happened, how
// long it took, and how it ended.
//
// Best effort by design, like the audit log (src/audit.ts): logging
// never throws and never changes what the caller sees. A logging
// failure is swallowed — the tool result is what matters.

export type LogResult = "ok" | "error" | "refused" | "declined";

/** Emit one JSON log line. Never throws. */
export function logEvent(
  event: string,
  fields: Record<string, unknown>,
): void {
  try {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
  } catch {
    // Logging must never break the call it records.
  }
}

/**
 * Wrap one tool handler so every call is logged: a start line, then a
 * completion line with duration, user and result. Arguments and return
 * values pass through unchanged. A thrown error is logged (result
 * "refused" when the message carries the `RunRefused: ` marker — the
 * step-13 refusal contract — else "error") and re-thrown unchanged.
 *
 * Generic over the handler type so the exact (args, extra) signature
 * and return type are preserved at every call site. `any` is confined
 * to this adapter: the wrapper must accept every tool handler's
 * distinct signature while returning it unchanged, and the handler
 * type is carried by T and never inspected here.
 */
export function withToolLogging<T extends (...args: any[]) => Promise<any>>(
  tool: string,
  userId: string,
  orgId: string,
  handler: T,
): T {
  return (async (...args: any[]) => {
    const start = Date.now();
    // One id per call, minted here: the start and completion lines
    // share it, so a call's two lines join in the log stream. The
    // company id comes from the verified token (the wrapper's caller),
    // never from tool input.
    const requestId = crypto.randomUUID();
    logEvent("tool_call_start", { tool, userId, orgId, requestId });
    try {
      const out = await handler(...args);
      const result: LogResult =
        (out as { isError?: unknown } | null)?.isError === true
          ? "error"
          : "ok";
      logEvent("tool_call", {
        tool,
        userId,
        orgId,
        requestId,
        durationMs: Date.now() - start,
        result,
      });
      return out;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: LogResult = message.startsWith("RunRefused: ")
        ? "refused"
        : "error";
      logEvent("tool_call", {
        tool,
        userId,
        orgId,
        requestId,
        durationMs: Date.now() - start,
        result,
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      throw error;
    }
  }) as T;
}

/**
 * Run one operation as a named span: a single completion line with
 * duration and outcome. Used around the DB choke point (queryClient)
 * and queue sends — the two places a tool call can spend time outside
 * its own handler. `fields` carries at most a queue/binding name or a
 * run id — never a message body or SQL text.
 */
export async function withSpan<T>(
  span: string,
  fields: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  try {
    const out = await fn();
    logEvent("span", {
      span,
      ...fields,
      durationMs: Date.now() - start,
      result: "ok",
    });
    return out;
  } catch (error) {
    logEvent("span", {
      span,
      ...fields,
      durationMs: Date.now() - start,
      result: "error",
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    throw error;
  }
}
