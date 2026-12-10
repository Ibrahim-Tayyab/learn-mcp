# Step 04 — Adding Authorization with Better Auth and D1 — NOTES.md

> **Live server:** https://learn-mcp-step-04.caruseibu.workers.dev/mcp
> (Worker `learn-mcp-step-04`, deployed version
> `5f0a378c-43e7-431e-ade8-da52750ce257`, verified live Dec 11, 2026 ~02:06 PKT:
> unauthenticated MCP `initialize` returns 401 with the RFC 9728
> `WWW-Authenticate` challenge (OAuth-protected, as designed — this step
> adds Better Auth sign-in); protected-resource metadata
> `/.well-known/oauth-protected-resource/mcp` returns 200, `/sign-in`
> returns 200, D1 `learn-mcp-step-04-auth`
> (`b52d9da2-3abd-42de-a9d1-ee8919bb354b`, auth migration applied remote,
> 45 commands) and KV `learn-mcp-step-04-notes`
> (`12315ceffcd2497c83a9cf1bf42ee6a5`) live. Local dev still on
> `http://localhost:8791/mcp` via `npm run dev`.)

## What was built

Step 03's notes server, copied per "Copying a step" in AGENTS.md and put
behind Better Auth sign-in in `step-04-auth/`, Worker name
`learn-mcp-step-04`, own KV namespace `learn-mcp-step-04-notes`
(placeholder id until created after login) and own D1 database
`learn-mcp-step-04-auth` (placeholder id until created after login).

- **Better Auth as the OAuth server** (`src/auth.ts`, one `createAuth(env)`
  factory per request): `better-auth` 1.7.29 with the Drizzle adapter over
  D1 (`drizzle-orm` 0.45.4), `jwt()` from `better-auth/plugins`
  (`disableSettingJwtHeader: true`, `disabledPaths: ["/token"]`),
  `mcp()` from `@better-auth/mcp` 1.7.29 (the OAuth 2.1 provider),
  `cimd()` from `@better-auth/cimd` 1.7.29
  (`metadataProfile: "mcp-2026-07-28"`), and `organization()` from
  `better-auth/plugins` (`creatorRole: "admin"`). Email + password sign-in
  is enabled; no social provider is configured (that needs a real OAuth
  app). `refreshTokenReuseInterval: 0` (strict replay handling — the MCP
  default is a 30-second reuse window).
- **Schema** (`src/db/auth-schema.ts`, generated with
  `npx auth generate --config ./auth.config.ts --adapter drizzle --dialect sqlite`,
  CLI config kept at the step root and mirroring the runtime plugin list):
  user, session, account, verification, jwks, oauthClient, oauthResource,
  oauthClientResource, oauthRefreshToken, oauthAccessToken, oauthConsent,
  oauthClientAssertion, organization, member, invitation. SQL migration
  `migrations/0000_dashing_toad_men.sql` (via `drizzle-kit generate`),
  applied LOCALLY with `wrangler d1 migrations apply learn-mcp-step-04-auth --local`
  (45 commands, no login needed).
- **CIMD transport** (`src/cimd-fetch.ts`): a Workers fetch transport for
  the CIMD plugin. It refuses redirects (301/302/303/307/308 returned
  unfollowed, never fetched), lets 304 Not Modified through (If-None-Match
  revalidation), allows only https (plus http loopback for local dev),
  rejects URLs with credentials and IP-literal hosts in special-use ranges.
  Known gap, recorded honestly: a Worker cannot pin DNS (resolve-once +
  address pinning) — Cloudflare's resolver is trusted instead. See
  DEFENCE.md.
- **Sign-in / consent pages** (`src/pages.ts`): plain same-origin HTML at
  `/sign-in` and `/consent`. Sign-in posts to Better Auth's own
  `/api/auth/sign-in/email` (or sign-up), then resumes the OAuth flow via
  `POST /api/auth/oauth2/continue`; consent posts
  `POST /api/auth/oauth2/consent` with `{ accept, oauth_query }`.
- **The `/mcp` gate** (`src/index.ts`): `requireMcpAuth` verifies the
  bearer token against the auth instance's keys (signature, issuer,
  audience, expiry, `azp` required) and answers unauthenticated requests
  with a JSON-RPC 401 plus the RFC 9728 `WWW-Authenticate` challenge
  naming the protected-resource metadata. The verified claims plus the
  caller resolved fresh from D1 become the SDK's `AuthInfo`
  (`extra: { userId, email, orgId, orgName, role }`), which travels into
  every tool/resource/prompt handler as `ctx.authInfo`.
- **Companies and roles:** a first sign-in creates a personal company
  (the `databaseHooks.user.create.after` hook calls
  `auth.api.createOrganization` server-side with `body.userId`; if the
  hook ever fails, `resolveCaller()` creates the company lazily on the
  first MCP call). The creator is an `admin` (`creatorRole: "admin"`), so
  the step's roles stay exactly `member`/`admin`. Membership and role are
  re-read from the `member` table on **every** request, so a removal or
  demotion takes effect on the next call.
- **Per-user notes:** every KV key is now
  `org:<orgId>:user:<userId>:note:<noteId>` — the org AND the user are in
  the key, so two users in the same company still cannot see each other's
  notes. No tool takes an org or user id as input; the prefix comes only
  from the verified token. Tools, the `note://{id}` resource template and
  the `summarize_notes` prompt are all scoped the same way.
- **New admin-only tool `list_company_members`:** reads the `member`
  table joined to `user` for the caller's company. Members get a clear
  `isError` result ("Forbidden: only company admins can list company
  members. Your role … is "member"") and learn nothing else; admins (and
  owners, who outrank admins) see id, email, name, role and join date.
- **Secrets:** `BETTER_AUTH_SECRET` comes only from the environment
  (`.dev.vars` locally — git-ignored, placeholder value generated with
  `openssl rand -hex 32` — or `wrangler secret put` when deployed). It is
  never in a committed file; `.dev.vars.example` carries placeholders only.

## How to run, test and deploy

```bash
cd step-04-auth
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8791 — /mcp is live there
# local D1 (no login needed):
wrangler d1 migrations apply learn-mcp-step-04-auth --local
# after login:
wrangler d1 create learn-mcp-step-04-auth            # put the id in wrangler.jsonc
wrangler d1 migrations apply learn-mcp-step-04-auth --remote
wrangler kv namespace create learn-mcp-step-04-notes # put the id in wrangler.jsonc
wrangler secret put BETTER_AUTH_SECRET
npm run deploy      # needs `wrangler login` (Cloudflare account) — not done yet
```

## Verification (all live, 2026-12-03)

- `npm run typecheck` — PASSED.
- `npm test` — PASSED, 29 tests in 3 files: 11 CIMD-transport unit tests
  (one per redirect status 301/302/303/307/308, 304, 200, non-HTTPS,
  loopback, credentials, private IPs); 9 notes tests (the step-03 CRUD /
  resources / prompt suite, now with a real access token); 9 auth tests
  (discovery documents, sign-in/consent pages, unauthenticated 401 with
  challenge, unknown-key / expired / wrong-audience tokens rejected,
  personal company created at sign-up with role admin, per-user isolation
  across tools and resources, admin lists members while a member gets the
  forbidden error). Test D1 migrations are applied per test file by
  `test/apply-migrations.ts` (the plugin does not auto-apply them).
- `wrangler dev` on port 8791 + curl — all live:
  - `GET /.well-known/oauth-protected-resource/mcp` →
    `{"resource":"http://localhost:8791/mcp","authorization_servers":["http://localhost:8791/api/auth"],...}`
  - `GET /api/auth/.well-known/oauth-authorization-server` →
    issuer `http://localhost:8791/api/auth`,
    `client_id_metadata_document_supported: true`, authorize/token/jwks
    endpoints, PKCE `S256`.
  - `POST /api/auth/sign-up/email` created user
    `qdpeKZBl879UbzATYeD5fOWCr7ycW1CM` (debug@example.com); the sign-up
    hook created their personal company (member row, role `admin`) —
    verified directly in D1.
  - Unauthenticated `POST /mcp` → 401, `WWW-Authenticate` naming the
    protected-resource metadata, JSON-RPC error `-32000 "missing authorization header"`.
  - **Full real OAuth flow with curl:** sign-in (session cookie) →
    `GET /api/auth/oauth2/authorize` (PKCE S256, `resource=…/mcp`) → 302
    to `/consent` with the signed query → `POST /api/auth/oauth2/consent`
    `{accept:true}` → `{"redirect":true,"url":"…/callback?code=…"}` →
    `POST /api/auth/oauth2/token` (authorization_code + verifier) →
    a real `access_token` (`typ: at+jwt`, `alg: EdDSA`), `refresh_token`,
    `id_token`, scope `openid profile email offline_access`.
  - That token's payload: `sub` = the user id, `aud` =
    `[http://localhost:8791/mcp, http://localhost:8791/api/auth/oauth2/userinfo]`,
    `client_id`/`azp` = `test-oauth-client`, `iss` =
    `http://localhost:8791/api/auth`, `sid`, `iat`/`exp`, `jti`.
    Header: `typ: at+jwt`, `alg: EdDSA`, `kid` = the JWKS key id.
  - With that token: `tools/list` returned all five tools including
    `list_company_members`; `create_note` created note
    `8369b8aa-71fd-4cae-9037-16b2d74a629e`; `list_company_members`
    returned "Debug User's company" with 1 admin member; the KV key in
    local storage is exactly
    `org:zPUIxComgQgisSDofqGXq75xqP16vwsK:user:qdpeKZBl879UbzATYeD5fOWCr7ycW1CM:note:8369b8aa-…`.
  - MCP Inspector CLI with `--header "Authorization: Bearer <real token>"`:
    `tools/list` returned the five tools; `tools/call list_notes`
    returned the live note (count 1).
- `npx auth check --config ./auth.config.ts` — NOT meaningful here: it
  answers "Schema validation is not available for adapter memory" because
  the CLI config has no database (generation used `--adapter drizzle`).
  The real schema check is Better Auth's own startup validation (it
  refused to start until all 15 tables were in the adapter schema) plus
  the live sign-up/OAuth flow above.
- Deploy to Cloudflare — NOT DONE (no Cloudflare account yet; D1 and KV
  ids are placeholders). Claude/ChatGPT connection and `claude.png` /
  `chatgpt.png` — NOT DONE (need the live URL first; screenshots need live
  client sessions via parent browser tasks). ChatGPT's CIMD document
  (`https://chatgpt.com/oauth/client.json`) is fetched through the
  transport only when ChatGPT connects — not yet exercised against the
  real document (see Honest limitations).

## What was hard and how I got past it

- **Two copies of Zod → `ZodLazy is not a constructor` at Worker
  startup.** The MCP SDK imports `zod/v4` while Better Auth imports
  `zod`; esbuild bundled both. Fixed exactly as the step README suggests:
  `"alias": { "zod/v4": "zod" }` in `wrangler.jsonc`.
- **The Drizzle adapter needs ALL 15 tables in its `schema` object.**
  Passing only the core tables made `betterAuth()` fail at startup with
  "Drizzle schema mismatch — Missing tables: oauthClient, oauthResource,
  …". The generated schema file has them all; the fix was listing them.
- **Test D1 starts empty.** The Vitest plugin does not apply migrations
  automatically. The documented pattern is now wired in:
  `readD1Migrations` in `vitest.config.ts` → `TEST_MIGRATIONS` binding →
  `test/apply-migrations.ts` setup file applies them per test file.
- **The JWT key is EdDSA, and its private key is encrypted at rest.**
  The JWKS row's `alg` is `EdDSA` (never assume ES256), and the stored
  `private_key` is a hex blob encrypted with `BETTER_AUTH_SECRET` — the
  test helper decrypts it with Better Auth's own `symmetricDecrypt`,
  exactly as the plugin does when signing. Minted test tokens then verify
  through the real `requireMcpAuth` path.
- **Consent needs an Origin header.** Cookie-authenticated POSTs to
  `/api/auth/oauth2/consent` are rejected with `MISSING_OR_NULL_ORIGIN`
  without one (Better Auth's CSRF check). Browsers send Origin
  automatically; curl needs `-H 'Origin: http://localhost:8791'`.
  Passing the signed authorize query also has to be verbatim — URL-encoding
  the whole `oauth_query` breaks the signature (`invalid_signature`).

## Honest limitations — what is NOT verified live

- **No Cloudflare account yet** (sign-up blocked on the "Verify you are
  human" check; no account created, nothing entered). So all of this
  still needs the account: `wrangler login`; `wrangler d1 create
  learn-mcp-step-04-auth` (real database id); `wrangler d1 migrations
  apply … --remote`; `wrangler kv namespace create
  learn-mcp-step-04-notes` (real namespace id); `wrangler secret put
  BETTER_AUTH_SECRET` (fresh production secret, never the local dev one);
  `npm run deploy`; then replace the URL at the top of this file.
- **Claude / ChatGPT sign-in not tested.** Needs the deployed URL plus
  live client sessions. In particular, ChatGPT identifies itself with a
  CIMD document at `https://chatgpt.com/oauth/client.json`, which the
  auth server fetches through the Workers transport in `src/cimd-fetch.ts`
  — the redirect/304 unit tests prove the transport's behaviour with a
  stub, but the real document has not been fetched yet (the step README
  warns the local dev fetch can hit a bot-check 403; the deployed Worker
  should get it fine).
- **No screenshots** (`claude.png` / `chatgpt.png`) — need the live URL
  and live client sessions.
- **No project-defence recording yet** — see DEFENCE.md for the prepared
  script; the recording needs a live session.
- **Placeholder voice (rehearsal only):**
  `~/workspace/hackathon-mcp/defence-scripts/audio/defence-01-roman-urdu-reference-helio-PLACEHOLDER.mp3`
  (2:42, Roman Urdu, generic synthetic voice "Helio" —
  `avocado_v2:MAI_03`, rendered Dec 7, 2026 from
  `~/workspace/hackathon-mcp/defence-scripts/defence-01-roman-urdu.txt`).
  PLACEHOLDER — Carlo records his own voice on Dec 10 and replaces it.
  Never a clone of Carlo's voice, never submitted as the defence.
- **Multi-company users:** `resolveCaller()` uses the user's first
  (oldest) membership, so a user in several companies always acts as
  their first one. There is no switch-company tool (per AGENTS.md there
  must not be one that takes a company id as input) — choosing an active
  company at connect time is a later step's work (step 7's tenant
  module). Recorded here so the defence does not over-claim.
- **SSO is not implemented** (step 04 prompt 9, optional): no
  `@better-auth/sso` plugin, no test identity provider. Enterprise-Managed
  Authorization (ID-JAG) is not implemented either — Better Auth support
  was not checked beyond the step README's pointer; see DEFENCE.md.

## Reflection

- What I learned: OAuth for MCP is three separate jobs — the auth server (Better Auth as provider, discovery, PKCE, consent), the token check at the gate (requireMcpAuth against the JWKS), and the per-request identity lookup (membership + role from D1) — and the token alone proves who you are, never which company or role you have.
- What was hard and how I got past it: the test environment fought back in three different ways at once (two Zod copies crashing startup, an empty test D1 with no auto-migrations, and an encrypted EdDSA signing key) — each one yielded to reading the library's own code and error messages instead of guessing, and the full curl OAuth flow at the end proved the result is real, not just test-shaped.
- What I will learn next on my own: Neon and relational design in step 05 — moving business data out of KV into Postgres, and what changes when the notes become real sales records.
