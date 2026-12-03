# Step 02 — Designing Good Tools — NOTES.md

**Live `/mcp` URL:** local only for now — `http://localhost:8787/mcp` (via `npm run dev`).
No public `workers.dev` URL yet: deployment needs the Cloudflare account, whose
sign-up is being arranged separately (parent browser task). Once `wrangler login`
succeeds, create the KV namespace, deploy, and replace this line with the live
URL (`https://learn-mcp-step-02.<subdomain>.workers.dev/mcp`).

## What was built

Step 01's server, copied per "Copying a step" in AGENTS.md and refactored into
a notes toolset for Stockroom, in `step-02-tool-design/`, Worker name
`learn-mcp-step-02`:

- Tools: `list_notes` (newest first, limit 1–100, default 20), `get_note`,
  `create_note` (title 1–100 chars, body 1–5000), `delete_note`. All return
  structured content plus a short human-readable text summary.
- Storage: Workers KV, binding `NOTES`, keys `note:<uuid>`, values
  `{id, title, body, createdAt, updatedAt}`. Nothing is kept in the Worker's
  memory — Cloudflare may run many copies of this Worker, and memory can
  vanish between calls. KV is eventually consistent (up to ~1 minute across
  regions); fine for notes, business data moves to Postgres in step 05.
- Annotations: `list_notes` and `get_note` are `readOnlyHint`;
  `delete_note` is `destructiveHint` (no confirmation is built in yet —
  elicitation confirmations come in step 16).
- Errors are recoverable: an unknown id returns `isError: true` with "No note
  with id … Call list_notes to see the notes that do exist". Invalid input
  fails at Zod validation and the SDK answers `isError: true` with "Input
  validation error: Invalid arguments for tool …" naming the field.
- `src/bad-design.ts` (never imported) + `BAD-VS-GOOD.md`: a deliberately bad
  `do_stuff` tool (vague name, no description, `z.any()` schema, opaque
  thrown error) compared against `create_note`, explaining why the good
  version gets called correctly more often.
- `wrangler.jsonc` — KV binding `NOTES`. The `id` is currently a placeholder
  (`00000000000000000000000000000000`): the real namespace does not exist
  yet. After `wrangler login`, run
  `wrangler kv namespace create learn-mcp-step-02-notes` and put the returned
  id in `wrangler.jsonc` (local dev/tests use Miniflare's in-memory KV and do
  not need the real id).

## How to run, test and deploy

```bash
cd step-02-tool-design
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8787 — /mcp is live there
# after login:
wrangler kv namespace create learn-mcp-step-02-notes   # put the id in wrangler.jsonc
npm run deploy      # needs `wrangler login` (Cloudflare account) — not done yet
```

Five realistic prompts to try in Claude/ChatGPT once deployed (worded the way
a user would, without naming any tool): "Save a note that I called Ali at
Karachi Foods and he wants a price list on Friday" · "What notes do we have?"
· "Show me the note about Ali at Karachi Foods" · "Remind me what the
Karachi Foods note says" · "Delete the note about Ali at Karachi Foods".

## Verification (all live, 2026-12-03)

- `npm run typecheck` — PASSED (after fixing one real bug, below).
- `npm test` — PASSED, 3 tests: full create → list → get → delete flow
  (deleted note then reads back as a recoverable error); unknown id returns
  the recoverable error; empty title returns the validation error.
- `wrangler dev` + curl — `tools/list` returned all four tools with the right
  annotations (`readOnlyHint` on the reads, `destructiveHint` on delete);
  live flow: created note `6453adc8-452f-465f-8390-28f48b44cf9a` ("Ali at
  Karachi Foods"), listed it, read it back, deleted it, and the next read
  returned the `isError` "No note with id …" message.
- MCP Inspector CLI — `tools/call create_note` returned a note with id
  `1d2ad83f-ecfe-4b67-b9ff-4632b6ed3a4e`.
- Deploy to Cloudflare — NOT DONE (no Cloudflare account yet; KV namespace
  id is a placeholder). Claude/ChatGPT connection and `claude.png` /
  `chatgpt.png` — NOT DONE (need the live URL first; screenshots need live
  client sessions via parent browser tasks).

## What was hard and how I got past it

- A shared `notFoundError()` helper widened the content `type` from the
  literal `"text"` to `string`, so `registerTool`'s overloads stopped
  matching (TS2769 on `get_note` and `delete_note`). Fix: `as const` on the
  literal fields — the error type now stays assignable.
- Copying the step: `cp -r step-01-hello-world step-02-tool-design` landed
  the copy in a nested folder (the step-02 folder already existed with its
  bootcamp README), and the move then overwrote step-02's README with
  step-01's. Fix: restored the bootcamp README from git (`git checkout --`),
  which is exactly the file that must never change.
- The validation test first expected a JSON-RPC error; the SDK actually
  returns validation failures as a tool result with `isError: true` and a
  message naming the field — better for the model, and the test now asserts
  that shape.

## Reflection

- What I learned: tool design is the interface — names and descriptions are what the model searches and reads, tight schemas fail early with usable messages, and annotations tell the host which calls are safe.
- What was hard and how I got past it: TypeScript's overload errors pointed at the schema when the real fault was a widened literal in a shared helper — reading the full error and the SDK's overloads, not the first line, found it.
- What I will learn next on my own: MCP resources and prompts in step 03 — exposing notes as `note://{id}` and a `summarize_notes` prompt.
