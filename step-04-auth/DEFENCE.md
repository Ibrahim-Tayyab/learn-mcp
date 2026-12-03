# Step 04 — Defence

## 1. What Better Auth does here

Better Auth is the OAuth 2.1 **authorization server** for the MCP server,
not a sign-in helper bolted on the side. In this step it does three things:

1. **It owns identity.** Users sign up and sign in with email + password
   (`/api/auth/sign-up/email`, `/api/auth/sign-in/email`). Sessions live
   in the D1 `session` table; passwords are hashed by Better Auth
   (scrypt, per-user salt) in the `user` table. No password is ever
   readable — the column holds the hash.
2. **It issues OAuth tokens.** The `mcp()` plugin turns Better Auth into
   an OAuth provider: discovery documents, the authorize endpoint (PKCE
   `S256`, consent screen), the token endpoint (authorization_code +
   refresh_token grants, strict refresh reuse — `refreshTokenReuseInterval:
   0`), and a JWKS endpoint. The issued access token is a JWT signed
   with the plugin's Ed25519 key (`alg: EdDSA`, header `typ: at+jwt`).
3. **It owns companies and roles.** The `organization()` plugin adds the
   `organization` / `member` / `invitation` tables. A user belongs to a
   company through a `member` row; that row's `role` is `member` or
   `admin` (creator gets `admin`).

The MCP server itself never stores passwords, never mints tokens, and
never trusts a claim about role that arrived in the token. It verifies
the token, then looks the caller up in D1.

### Where the code is

| Piece | File |
|---|---|
| Auth instance (plugins, hooks, factory) | `src/auth.ts` (`createAuth(env)`, `resolveCaller`, `toAuthInfo`, `callerFromAuthInfo`, `isAdminRole`) |
| `/mcp` gate | `src/index.ts` (`requireMcpAuth`, `mcpHandler.fetch(req, { authInfo })`) |
| CIMD transport (Workers fetch) | `src/cimd-fetch.ts` |
| Sign-in / consent pages | `src/pages.ts` |
| Generated D1 schema | `src/db/auth-schema.ts` (from `auth.config.ts` + `npx auth generate`) |
| SQL migration | `migrations/0000_dashing_toad_men.sql` |
| Tests | `test/auth.test.ts`, `test/notes.test.ts`, `test/cimd-fetch.test.ts`, `test/helpers.ts`, `test/apply-migrations.ts` |

## 2. How orgs and roles work

- **First sign-in creates a personal company.** The hook
  `databaseHooks.user.create.after` calls `auth.api.createOrganization`
  server-side with `body: { name, slug, userId }` (no session headers —
  it is the server acting, not the browser). The creator is `admin`
  (`creatorRole: "admin"`). If the hook ever fails, `resolveCaller()`
  creates the company lazily on the first MCP call, so a user is never
  left without a company.
- **Roles are exactly `member` and `admin`.** The member table stores
  `role` as text with default `"member"`. The organisation plugin also
  recognises `owner` in its role hierarchy; `isAdminRole()` treats
  `admin` **or** `owner` as admin, so an owner is never locked out of an
  admin tool by accident. There is no other role.
- **Membership and role are re-read from D1 on every request**
  (`resolveCaller` queries `member` joined to `organization`, ordered
  by creation). A removal or demotion takes effect on the next call —
  nothing is cached in the token, in memory, or in KV.
- **A user in several companies acts as their first (oldest) membership**
  today. There is no switch-company tool, and none was added: per
  AGENTS.md, no tool takes a company id as input. Choosing an active
  company at connect time is a later step's work (step 7's tenant
  module). The defence does not claim otherwise.

## 3. How per-user isolation is enforced — and where it could leak

### Enforcement, in order

1. **The gate.** `/mcp` is behind `requireMcpAuth`, which verifies the
   bearer token against the auth instance's own JWKS: signature with the
   live Ed25519 key, issuer `http://localhost:8791/api/auth` (the
   deployed base URL in production), audience = the resource
   (`…/mcp`), expiry, and the required claim `azp`. An unknown key, an
   expired token, a wrong audience, or a missing `azp` is rejected —
   all covered by tests.
2. **The caller is resolved from D1, not from the token.** The token's
   `sub` is the user id. `resolveCaller()` reads that user's membership
   and role from the `member` table and builds the caller
   (`{ userId, email, orgId, orgName, role }`). The token never carries
   a role or an org — a stolen or edited claim cannot promote anyone.
3. **The KV key carries org AND user.**
   `org:<orgId>:user:<userId>:note:<noteId>`. Both values come only from
   the resolved caller. No tool, resource or prompt takes an org id or
   a user id as an argument, so a caller cannot ask for another user's
   prefix.
4. **Reads are scoped the same way.** `list_notes` lists only
   `org:<orgId>:user:<userId>:note:`; `get_note` and `delete_note`
   build the key from the caller's prefix, so a note id belonging to
   someone else simply does not exist under your prefix; the
   `note://{id}` resource template and the `summarize_notes` prompt
   use the same prefix.
5. **Admin power is bounded.** `list_company_members` is the only tool
   that crosses the user boundary, and it is admin-only: it lists the
   members of the caller's own company (id, email, name, role, joined
   date) and nothing else — no notes, no other companies. A member
   calling it gets an `isError` result that reveals nothing beyond
   their own role.

### Where it could leak

- **The token itself.** A bearer token is a credential: anyone holding
  it acts as that user until it expires (1 hour). Tokens must travel
  only over HTTPS, never in logs, URLs or screenshots. Refresh tokens
  are single-use (`refreshTokenReuseInterval: 0`); a replayed refresh
  token is rejected and the family is invalidated.
- **Cross-user KV keys are a convention, not a database constraint.**
  KV has no access control per key — the isolation is the key prefix
  plus the fact that only the server builds keys from the verified
  caller. A bug in a future tool that let a caller supply part of the
  key would break isolation; that is why the rule "no tool takes org
  or user id as input" exists and why the tests probe it (user B cannot
  see user A's notes through tools or resources).
- **The admin tool trusts the membership table.** If a row's `role`
  were changed directly in D1, the next request honours it — that is
  by design (D1 is the source of truth), but it means D1 write access
  is effectively admin access to every company.
- **CIMD DNS pinning is not achievable in a Worker.** See §6.
- **The first-company rule.** A user invited into a second company
  still acts as their first company on MCP calls until an active-company
  choice exists (step 7). Today that is a limitation, not a leak —
  they see less, not more.

## 4. What the JWT contains

A real token issued by the live flow (decoded 2026-12-03; values are
local test data, not production):

```
Header:  { "typ": "at+jwt", "alg": "EdDSA", "kid": "VU2aKe8EGX0CIciXUfKuEmrmjvjT2y04" }
Payload: {
  "sub":       "qdpeKZBl879UbzATYeD5fOWCr7ycW1CM",   // the user id
  "aud":       ["http://localhost:8791/mcp",
                "http://localhost:8791/api/auth/oauth2/userinfo"],
  "client_id": "test-oauth-client",
  "azp":       "test-oauth-client",                 // required by requireMcpAuth
  "scope":     "openid profile email offline_access",
  "sid":       "H3gAx2lj3punZ99pXz2UbzDrzpJz7nQo",  // session id
  "iss":       "http://localhost:8791/api/auth",
  "iat": 1796302082, "exp": 1796305682,             // 1 hour lifetime
  "jti":       "QiPv7cBUO5_DI09iXI7OBoc-n9Av8lCU"
}
```

What it does **not** contain: no role, no org id, no email, no name.
Those are looked up from D1 on every request (§2). The signing key is
an Ed25519 keypair generated by the `jwt()` plugin and stored in the
D1 `jwks` table; the private key is encrypted at rest with
`BETTER_AUTH_SECRET` (the plugin encrypts keys by default) — that is
why the test helper decrypts it with `symmetricDecrypt` before
minting test tokens. The public key is published at
`/api/auth/jwks`, so any verifier can check the token without a secret.

## 5. Exact commands to re-verify everything live

Run from `step-04-auth/`, with the dev server on port 8791
(`npm run dev`). Replace the token value with a fresh one from the
flow in §5.3.

```bash
# 5.1 Typecheck and tests (offline, in the Workers runtime)
npm run typecheck
npm test                                   # 29 tests, 3 files

# 5.2 Discovery (no auth needed)
curl -s http://localhost:8791/.well-known/oauth-protected-resource/mcp
curl -s http://localhost:8791/api/auth/.well-known/oauth-authorization-server

# 5.3 Full OAuth flow (needs a registered client; the local test client
#     was inserted directly into local D1 for this check — in production
#     clients register via CIMD/DCR)
curl -s -c /tmp/c.txt -X POST http://localhost:8791/api/auth/sign-in/email \
  -H 'Content-Type: application/json' \
  -d '{"email":"debug@example.com","password":"<your-local-debug-password>"}'
#    -> session cookie in /tmp/c.txt (use the password of a user you signed
#       up locally; the local debug account's password is NOT recorded here)
# authorize (PKCE S256; code_verifier/challenge generated with node crypto):
curl -s -D - -o /dev/null -b /tmp/c.txt \
  "http://localhost:8791/api/auth/oauth2/authorize?client_id=test-oauth-client&redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcallback&response_type=code&scope=openid%20profile%20email%20offline_access&state=xyz123&code_challenge=<CHALLENGE>&code_challenge_method=S256&resource=http%3A%2F%2Flocalhost%3A8791%2Fmcp"
#    -> 302 Location: /consent?<signed query>
# consent (Origin header required; oauth_query verbatim, not URL-encoded):
curl -s -b /tmp/c.txt -X POST http://localhost:8791/api/auth/oauth2/consent \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:8791' \
  -d '{"accept":true,"oauth_query":"<query from the Location header>"}'
#    -> {"redirect":true,"url":"http://localhost:8080/callback?code=<CODE>&state=xyz123&iss=…"}
# token exchange:
curl -s -X POST http://localhost:8791/api/auth/oauth2/token \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=authorization_code" \
  --data-urlencode "code=<CODE>" \
  --data-urlencode "redirect_uri=http://localhost:8080/callback" \
  --data-urlencode "client_id=test-oauth-client" \
  --data-urlencode "code_verifier=<VERIFIER>" \
  --data-urlencode "resource=http://localhost:8791/mcp"
#    -> {"access_token":"eyJ…","refresh_token":"…","id_token":"eyJ…","scope":"openid profile email offline_access","expires_in":3600}

# 5.4 The gate: unauthenticated (expect 401 + WWW-Authenticate + -32000)
curl -s -X POST http://localhost:8791/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# 5.5 Authenticated tools (expect all five tools; create + admin list work)
TOKEN=<access_token from 5.3>
curl -s -X POST http://localhost:8791/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
curl -s -X POST http://localhost:8791/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_company_members","arguments":{}}}'

# 5.6 MCP Inspector CLI (same token)
npx -y @modelcontextprotocol/inspector --cli http://localhost:8791/mcp \
  --header "Authorization: Bearer $TOKEN" --method tools/list
npx -y @modelcontextprotocol/inspector --cli http://localhost:8791/mcp \
  --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name list_notes

# 5.7 State checks (local D1 / KV — no login needed)
npx wrangler d1 execute learn-mcp-step-04-auth --local \
  --command "SELECT id, name FROM organization; SELECT user_id, organization_id, role FROM member;"
npx wrangler kv key list --binding NOTES --local
#    -> keys look like org:<orgId>:user:<userId>:note:<noteId>

# 5.8 After the Cloudflare account exists (NOT done yet — blocked on the
#     human verification at sign-up)
wrangler login
wrangler d1 create learn-mcp-step-04-auth            # id -> wrangler.jsonc
wrangler d1 migrations apply learn-mcp-step-04-auth --remote
wrangler kv namespace create learn-mcp-step-04-notes # id -> wrangler.jsonc
wrangler secret put BETTER_AUTH_SECRET               # fresh production secret
npm run deploy
#    then repeat 5.2–5.6 against https://learn-mcp-step-04.<subdomain>.workers.dev
#    and test sign-in from Claude (Connect → Custom MCP, OAuth flow) and
#    ChatGPT (Settings → Connectors → Add custom connector) with screenshots.
```

## 6. CIMD — what the transport does and what it cannot do

ChatGPT (and other CIMD clients) identifies itself by a **client
metadata document URL** as its `client_id`, e.g.
`https://chatgpt.com/oauth/client.json`. The `cimd()` plugin fetches
that document to learn the client's redirect URIs and keys, instead of
trusting a pre-registered `client_id`. The fetch runs in the Worker
through `src/cimd-fetch.ts`:

- **Refuses redirects** (301/302/303/307/308 are returned unfollowed —
  a metadata document that bounces to another host is not followed),
  **lets 304 Not Modified through** (revalidation with
  If-None-Match), **https only** (http loopback allowed for local
  dev), **rejects URLs with credentials** and **IP-literal hosts in
  special-use ranges** (loopback, private, link-local, CGNAT, …).
  Each rule has a unit test in `test/cimd-fetch.test.ts` (one per
  redirect status).
- **Honest limitation: no DNS pinning.** The secure pattern is
  resolve-once, check the address, then connect to that exact address.
  A Worker cannot do that: `fetch` resolves DNS internally and there
  is no API to pin a resolved address. Cloudflare's resolver is
  trusted instead. A DNS-rebinding attack against a metadata document
  (public DNS answer pointing at a private address) is therefore
  mitigated only by the IP-literal check above, not by pinning — the
  document's hostname is public and the transport only ever fetches
  the URL as given. Recorded here so the defence does not claim a
  guarantee the runtime cannot give.
- The real ChatGPT document has **not** been fetched yet (needs the
  deployed URL and a live ChatGPT connection); the step README warns
  the local dev fetch can hit a bot-check 403, which is expected to
  disappear once deployed.

## 7. What is deliberately NOT in this step

- **No SSO** (step 04 prompt 9, optional): the `@better-auth/sso`
  plugin is not installed and no test identity provider was set up.
- **No Enterprise-Managed Authorization / ID-JAG**: not implemented;
  Better Auth support was not checked beyond the step README's pointer.
- **No social sign-in** (Google/GitHub): needs a real OAuth app per
  provider; email + password is the only configured method.
- **No production deployment yet**: the Cloudflare account is blocked
  on sign-up's human check; D1/KV ids in `wrangler.jsonc` are
  placeholders (`00000000-0000-0000-0000-000000000000`) until created
  after login, and `BETTER_AUTH_URL` in `.dev.vars` points at the
  local dev server.
