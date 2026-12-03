# Step 01 — Hello World — NOTES.md

**Live `/mcp` URL:** local only for now — `http://localhost:8787/mcp` (via `npm run dev`).
No public `workers.dev` URL yet: deployment needs the Cloudflare account, whose
sign-up is being arranged separately (parent browser task). Once `wrangler login`
succeeds, run `npm run deploy` and replace this line with the live URL
(`https://learn-mcp-step-01.<subdomain>.workers.dev/mcp`).

## What was built

A minimal remote MCP server for Stockroom on Cloudflare Workers, in
`step-01-hello-world/`, Worker name `learn-mcp-step-01`:

- `src/index.ts` — one `createMcpHandler` (from `agents/mcp/server`) created once
  at module level; its factory builds a fresh `McpServer` (MCP SDK v2,
  `@modelcontextprotocol/server` 2.4.0, the exact version `agents` 0.34.1 lists
  as its peer dependency) and registers the tools on every request. Nothing
  about a request is kept in module scope.
- Tools: `greet` (required `name`, 1–100 chars) and `get_time` (optional IANA
  `timezone`, defaults to UTC; an unknown timezone returns a clear `isError`
  message instead of throwing). Both are `readOnlyHint`, with Zod 4 schemas
  wrapped in `z.object(...)` for input and output, and return text plus
  `structuredContent`.
- `wrangler.jsonc` — `compatibility_date` 2026-12-03 (today, UTC), no
  `nodejs_compat` flag (Node compatibility is on by default for dates from
  2026-08-04). `tsconfig.json` — TypeScript 7 (`noEmit`, type-check only),
  `moduleResolution: "bundler"`, `isolatedModules`, types
  `./worker-configuration.d.ts`, `node`, `@cloudflare/vitest-plugin/types`.
- `test/stateless.test.ts` — Vitest + `@cloudflare/vitest-plugin` 1.10.2
  (config is the current `cloudflareTest()` Vite-plugin shape, not the removed
  `defineWorkersConfig`): 20 concurrent `tools/call` requests to `greet` with
  different names, each checked to receive its own name, plus a `get_time`
  timezone / bad-timezone check.
- `.dev.vars.example` — step 01 needs no secrets.

## How to run, test and deploy

```bash
cd step-01-hello-world
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8787 — /mcp is live there
npm run deploy      # needs `wrangler login` (Cloudflare account) — not done yet
```

MCP Inspector (CLI, against the local server):

```bash
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --method tools/list
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --method tools/call --tool-name greet --tool-arg name=Inspector
```

## Verification (all live, 2026-12-03)

- `npm run typecheck` — PASSED (after fixing two issues below).
- `npm test` — PASSED, 2 tests: 20 concurrent `greet` calls each returned their
  own name; `get_time` answered `Asia/Karachi` correctly and rejected
  `Not/AZone` with a clean `isError`.
- `wrangler dev` + curl — `tools/list` returned both tools with correct JSON
  Schemas; `greet` returned `Hello, Alice! Welcome to Stockroom.`;
  `get_time` returned `Thursday, 3 December 2026 at 17:16:00 GMT+5
  (Asia/Karachi)` and `12:16:00 UTC` with no timezone.
- MCP Inspector CLI — `tools/list` listed both tools; `tools/call greet`
  returned `Hello, Inspector! Welcome to Stockroom.`
- Deploy to Cloudflare — NOT DONE (no Cloudflare account yet). Claude/ChatGPT
  connection and `claude.png` / `chatgpt.png` — NOT DONE (need the live URL
  first; screenshots need live client sessions via parent browser tasks).

## What was hard and how I got past it

- The installed `@cloudflare/vitest-plugin` 1.10.2 no longer exports
  `defineWorkersConfig` (removed in v1); the current shape is the
  `cloudflareTest()` Vite plugin, confirmed against Cloudflare's live
  Vitest-integration docs, with `remoteBindings: false` for fully offline runs.
- The Vitest requests first failed with HTTP 403 `Missing Host header` (the SDK
  v2 handler requires a `Host` header and `SELF.fetch` does not set one), then
  406 (Streamable HTTP requires `Accept` to include `text/event-stream`), so
  the test sends `Host: localhost`, full Streamable-HTTP `Accept`, and parses
  the `data:` line out of the SSE response.
- Sending `MCP-Protocol-Version: 2026-07-28` without the per-request `_meta`
  envelope is rejected (`Invalid params`); plain requests without that header
  work, as the Inspector and curl calls prove.

## Reflection

- What I learned: how a stateless remote MCP server works end to end — one handler, a fresh server per request, Zod schemas as the tool contract, and Streamable HTTP's header rules.
- What was hard and how I got past it: the test harness fought back (missing Host header, 406 on Accept, SSE parsing) — I read the SDK's actual error bodies and the installed packages' types instead of guessing, and fixed each one at its cause.
- What I will learn next on my own: the KV-backed notes tools of step 02, and how tool annotations and destructive hints shape what the model does with them.
