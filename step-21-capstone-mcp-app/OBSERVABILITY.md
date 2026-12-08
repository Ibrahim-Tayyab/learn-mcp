# Step 17: Observability

How the Stockroom server is observed: structured JSON logs, Workers
Logs and traces, and custom spans — what is recorded, what is never
recorded, and how to read it. The implementation is `src/logging.ts`;
the boundaries it must respect are in `ARCHITECTURE.md` (rules R4, R5).

## What "observability" means here

Three things, in order of how often you will use them:

1. **Logs** — one structured JSON object per line, written with
   `console.log`, read in the Cloudflare dashboard under **Workers &
   Pages → learn-mcp-step-21 → Logs** (or `wrangler tail` while
   developing locally). One line per event, so a log line is grep-able
   and a log stream is machine-readable.
2. **Spans** — a named, timed operation with a start and a completion
   line. A span answers "how long did this take, and how did it end?"
   for one operation. Spans nest by naming: a tool call span contains
   the database query spans inside it (the tool span's `durationMs`
   covers the query spans' time).
3. **Traces** — the Cloudflare side: Workers traces show the request
   flowing through the Worker, its Durable Objects, Queues and
   Workflows. Logs and spans are the server's own record; traces are
   the platform's. This step records logs and spans; the platform
   traces come with the deployment.

The MCP Logging feature is deprecated in the 2026-07-28 spec, so the
server does not use it. Logs go to Workers Logs instead.

## The log format

Every log line is one JSON object on one line:

```json
{"ts":"2026-12-06T01:20:00.000Z","event":"tool_call","tool":"find_products","userId":"user_01…","orgId":"org_01…","requestId":"550e8400-e29b-41d4-a716-446655440000","durationMs":142,"result":"ok"}
```

Fields:

| Field | Always present? | Meaning |
| --- | --- | --- |
| `ts` | yes | ISO timestamp of the event. |
| `event` | yes | What happened: `tool_call_start`, `tool_call`, `span`, or a domain event name (for example `import_completed`). |
| `tool` | on tool events | The tool name. |
| `userId` | when known | The authenticated user, from the verified token. Never a company or user ID taken from tool input. |
| `orgId` | on tool events | The caller's company, from the verified token — an id only, never from tool input (step 21 M7: a tool line without the company cannot be attributed to a tenant). |
| `requestId` | on tool events | Server-generated id for one tool call, the same on its start and completion lines so the pair joins (step 21 M7; the MCP SDK does not expose the JSON-RPC request id to tool handlers, so the wrapper mints one per call). |
| `durationMs` | on completions | How long the operation took, in milliseconds. |
| `result` | on completions | `ok`, `error`, or `refused`. |
| `errorType` | on errors | The error's constructor name (for example `Error`), never the message. |
| `span` | on span lines | The span name (`db.query`, `queue.send`). |
| `importId` | when relevant | The id of the import the span is about — an id, never the contents. |

## What is logged

- **Every tool call** (`withToolLogging`, wired once around
  `server.registerTool` in `src/index.ts`): a `tool_call_start` line
  when the call begins and a `tool_call` line when it ends, with the
  tool name, the user, the company, the request id, the duration and
  the result. The wrapper covers all 41 tools by construction —
  including the 5 widget tools, whose `registerAppTool` delegates to
  `registerTool` internally — so a new tool gets logging for free and
  there is no per-tool wiring to forget.
  The handler's return value is passed through unchanged; on an error
  the wrapper logs and re-throws.
- **Every database query** (`db.query` span, inside `queryClient` in
  `src/neon.ts`): one completion line per query execution, with the
  duration and the outcome. `queryClient` is the choke point every
  query passes through once, so no query is logged twice and none is
  missed.
- **Queue sends** (`queue.send` span around each
  `ORDER_IMPORTS_QUEUE.sendBatch`, in both bulk-import tools): whether
  the enqueue succeeded. A failed enqueue is logged and the error is
  swallowed (the tool call already succeeded; the enqueue is
  best-effort) — the span still records the failure, so a broken queue
  is visible in the logs instead of silent. There is no event-publish
  span: the Events extension is served at the HTTP layer and Inventory
  keeps no event queue (events are not a chosen extra). There is no
  report span: Workflows were removed in M1.

## What is never logged

- Tool arguments, row contents, personal data (customer names, emails,
  order contents), secrets, SQL text, or queue message bodies. The
  `db.query` span records only that a query ran, how long it took and
  how it ended — never the SQL or the values, because both can carry
  personal data. `logEvent` takes an explicit fields object; there is
  no "log the whole request" helper, by design.
- The `userId` and `orgId` are the only identity in a log line, and
  they come from the verified token, never from tool input.

## Reading the logs

- **"Is the server healthy?"** — look for `tool_call` lines with
  `result:"error"` and for `span` lines with `result:"error"`. A healthy
  server shows mostly `result:"ok"`.
- **"Which tool is slow?"** — group `tool_call` lines by `tool` and
  compare `durationMs`. A slow tool usually has a slow `db.query` span
  inside it; compare the two durations to tell whether the time is in
  the database or in the handler.
- **"Did the import enqueue?"** — look for the `queue.send` span
  for the import; a `result:"error"` there means the queue send failed
  and the import never started.
- **"Which company made this call?"** — group `tool_call` lines by
  `orgId`. A `tool_call_start` and its `tool_call` share one
  `requestId`, so one call's two lines join even when calls interleave.

## Tests

`test/logging.test.ts` asserts that tool calls emit JSON log lines and
that spans are recorded. The test reads the log lines the wrapper
emits (by capturing `console.log`) and checks the shape — one JSON
object per line, with `ts`, `event`, `tool`, `orgId`, `requestId` and
`result` — rather than asserting on any particular message text.

## What this step does not do

- **No log shipping.** Logs stay in Workers Logs (retained by the
  Cloudflare plan). Shipping them to an external store is a later
  step's decision, not this one's.
- **No OpenTelemetry exporter.** The step records structured logs and
  spans in the server's own format (above). Exporting spans to an
  OpenTelemetry collector is not wired up here; the span shape
  (`span`, `durationMs`, `result`) is deliberately close to what an
  exporter would need, so adding one later does not change the call
  sites.
- **No per-company log separation.** Log lines carry `userId` and
  `orgId` but are not split per company. A company-scoped log view
  would need a store that enforces the tenant on reads; that is out
  of scope for this step.
