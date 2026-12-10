# Step 03 — Resources and Prompts: The Other Two MCP Primitives — NOTES.md

> **Live server:** https://learn-mcp-step-03.caruseibu.workers.dev/mcp
> (Worker `learn-mcp-step-03`, deployed version
> `77c5912e-39ee-4874-a77d-f235815a356a`, verified live Dec 11, 2026 ~01:58 PKT:
> MCP `initialize` returns 200 with server `learn-mcp-step-03` 0.1.0 and
> tools + resources + prompts capabilities. KV namespace
> `learn-mcp-step-03-notes` (`dff6bcd5b153469db27c807637c20c62`), binding
> `NOTES`. No auth on this step — the `/mcp` endpoint is open. Local dev
> still on `http://localhost:8787/mcp` via `npm run dev`.)

## What was built

Step 02's notes server, copied per "Copying a step" in AGENTS.md and extended
in `step-03-resources-and-prompts/`, Worker name `learn-mcp-step-03`, own KV
namespace `learn-mcp-step-03-notes` (`dff6bcd5b153469db27c807637c20c62`,
created live Dec 11, 2026).
The same notes are now reachable three ways:

- **Tools** (the model chooses): `list_notes`, `get_note`, `create_note`,
  `delete_note` — unchanged from step 02.
- **Resources** (the app or user chooses to attach): each note is a resource
  at `note://{id}`, with the note's title and full text as `text/plain`.
  Registered with `registerResource` + a `ResourceTemplate("note://{id}")`
  whose `list` callback returns every note, so `resources/list` shows them
  and `resources/read` returns the text. Reading an unknown id throws
  `ResourceNotFoundError` (a proper JSON-RPC error, not a text message).
- **Prompt** (the user picks from a menu): `summarize_notes`, with an
  optional `tag` argument. Its message tells the model to use `list_notes`
  / `get_note` (or attach the `note://` resources) and group the summary by
  customer or topic with action items. Notes have no stored tags, so `tag`
  here means "only notes whose title or body mentions this word" — the
  description says so, so the model is not misled.
- **List-changed notification:** `create_note` and `delete_note` call
  `ctx.mcpReq.notify({ method: "notifications/resources/list_changed" })`
  after the KV write. It is best effort (wrapped in try/catch) so a
  notification failure can never break the tool call.

## The three primitives, and who controls each

- **Tools — the model chooses.** The user asks in their own words; the model
  searches tool names and descriptions and picks. Use a tool when the model
  should decide when to act, and when the action has inputs (a title, a body)
  or side effects (creating, deleting).
- **Resources — the app or user chooses.** A resource has a fixed address and
  the user (or their app) attaches it on purpose. Use a resource for
  reference data the user wants in context — a note, a policy, a price list —
  rather than leaving it to the model to fetch.
- **Prompts — the user chooses.** A prompt is a ready-made message template a
  person picks, often from a slash menu, to start a repeated task. Use a
  prompt when users repeat the same request and shouldn't have to retype it.

## Tool, resource or prompt? — this server's features

| Feature | Primitive | Why |
|---|---|---|
| List notes | Tool (`list_notes`) | The model decides when to look; output is a summary, not data to attach |
| Read one note | Tool (`get_note`) **and** resource (`note://{id}`) | The model reads it when it needs detail; a person attaches the same note when *they* want it in context |
| Create a note | Tool only | A write with inputs — only a tool can do that |
| Delete a note | Tool only, `destructiveHint` | A destructive write — a resource is read-only by definition |
| Summarize notes | Prompt (`summarize_notes`) | A repeated task the user starts on purpose; the prompt's message then tells the model which tools/resources to use |
| Nothing should move | — | `list_notes` could have been a resource only, but the model needs to discover notes on its own, so the tool stays |

## Why prompts are rarely used today, and what replaced them

Prompts are still in the spec, but few servers ship them: client support is
patchy (some clients show no prompt menu at all), a prompt is just a fixed
message template — it cannot carry procedures, examples or files — and it
only runs when a person remembers to pick it. A **skill served over MCP**
(step 10) does the same job better: the skill is a resource (`skill://`) the
model loads when it needs it, it can carry full instructions, examples and
reference files, and it works across clients because the model, not the
client UI, decides to load it. The prompt stays in this step because it is
the primitive the spec offers for a user-picked starting point — but for any
real procedure, a skill is the modern choice.

## How to run, test and deploy

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8787 — /mcp is live there
npm run deploy      # deployed live Dec 11, 2026 — see live URL at top
```

Five realistic prompts to try in Claude/ChatGPT once deployed: "Save a note
that I called Ali at Karachi Foods and he wants a price list on Friday" ·
"Attach the note about Ali at Karachi Foods to this chat" · "What notes do we
have?" · "Run the summarize my notes prompt" · "Summarize just the notes
about Karachi Foods".

## Verification (all live, 2026-12-03)

- `npm run typecheck` — PASSED (after two real fixes, below).
- `npm test` — PASSED, 8 tests: the step-02 CRUD flow, unknown-id error,
  empty-title validation, a notification test (create_note's stream carries
  `notifications/resources/list_changed`), `resources/list` + `resources/read`
  round-trip, the `note://{id}` template listing, unknown-URI not-found error,
  and `prompts/list` + `prompts/get` for `summarize_notes` (tag optional,
  message mentions `list_notes`).
- `wrangler dev` + curl — `tools/list` returned all four tools;
  `resources/templates/list` returned the `note` template;
  `prompts/list` returned `summarize_notes`; live flow: created note
  `f5a86d15-9f5a-4647-8129-36575c3b59ab` ("Ali at Karachi Foods") — its
  response stream carried the `notifications/resources/list_changed` event
  before the result — then `resources/list` showed
  `note://f5a86d15-9f5a-4647-8129-36575c3b59ab`, `resources/read` returned
  "Ali at Karachi Foods\n\nCalled Ali, wants a price list on Friday.", and
  `prompts/get` with `tag: "Karachi"` returned the summary instruction.
- **Notification limitation, verified live:** the step's suggested two-curl
  demo (hold a `subscriptions/listen` stream open, create a note from another
  curl) does NOT work against this server — `subscriptions/listen` answers
  `{"code": -32601, "message": "Method not found"}` in this SDK version.
  The notification instead travels on the triggering request's own response
  stream (verified above). That is the honest behaviour of a stateless
  handler: there is no shared event bus between requests, so a client on
  another request cannot be pushed. The client that changed the notes
  re-lists them on its next `resources/list` call anyway.
- MCP Inspector CLI — NOT re-run for step 03 (the tools are unchanged from
  step 02, verified there); resources/prompts will be checked in the
  Inspector during the next verification pass.
- Deploy to Cloudflare — NOT DONE (no Cloudflare account yet; KV namespace
  id is a placeholder). Claude/ChatGPT connection and `claude.png` /
  `chatgpt.png` — NOT DONE (need the live URL first; screenshots need live
  client sessions via parent browser tasks). Client support note for
  ChatGPT: how ChatGPT shows resources and prompts today is still
  unrecorded — it needs a live session once deployed.

## What was hard and how I got past it

- `server.notification(...)` does not exist on `McpServer`'s public type —
  the notification goes through the current request's context,
  `ctx.mcpReq.notify(...)`, which is the second argument of a tool callback.
  Found by reading the SDK's `ServerContext` type, not by guessing.
- The resource template's `variables.id` is typed `string | string[]`
  (a variable can match several segments); a note id is one segment, so the
  read callback takes the first element when it is an array.
- The test helper had to learn that one response can carry several SSE
  messages: it now collects every `data:` line and picks the one with a
  `result`, which is also how the notification test reads the stream.
- Copying the step: this time the copy landed flat (individual files copied,
  not the folder), so there was no nesting accident like step 02's.

## Reflection

- What I learned: the three MCP primitives are about who chooses — the model picks tools, the user attaches resources, the user picks prompts — and matching a feature to the right primitive is a design decision, not a default.
- What was hard and how I got past it: the SDK's notification path was not where I first looked (it lives on the request context, not the server) — reading the SDK's own type definitions, and the live -32601 answer from subscriptions/listen, told me the honest behaviour instead of the documented one.
- What I will learn next on my own: authorization with Better Auth and D1 in step 04 — sign-in, companies and roles, and per-user notes.
