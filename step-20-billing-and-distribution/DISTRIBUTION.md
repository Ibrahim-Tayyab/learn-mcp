# Step 20 — Distribution: Claude Connectors Directory + ChatGPT plugin directory

Stockroom's sales assistant is ready to be found: it is a public
remote MCP server with three plans, usage limits, and a Checkout +
webhook that only ever changes a plan when Stripe says so. This file
is the submission pack for the two directories. **Nothing here has
been submitted** — the README's checklist says "you don't have to
actually submit", and the Stripe account does not exist yet (see
"What's still missing" below), so a submission would fail review on
the payment flow alone.

## The server being listed

- Live staging URL: `https://learn-mcp-step-20-staging.caruseibu.workers.dev/mcp`
  (production URL: `https://learn-mcp-step-20.caruseibu.workers.dev/mcp` —
  not deployed yet; prod is blocked, see NOTES.md).
- Auth: OAuth (Better Auth, DCR disabled, pre-registered
  test-oauth-client; Client ID Metadata Documents preferred over DCR
  per the 2026-07-28 spec). No static bearer token anywhere.
- Tools: 31 (16 read-only, 15 write). Every tool sets
  `annotations.title` plus `readOnlyHint` / `destructiveHint`.
  Tool names are snake_case, all ≤ 64 characters.
- Widgets: 7 (`ui://stockroom/*`), all React, self-contained HTML,
  no external asset requests, host theming via the shared styles.
- Plans: Free (500 tool calls/month, $0), Pro (5,000, $19/mo),
  Team (25,000, $49/mo). Limits are enforced server-side on every
  tool call; the client never decides.

## Claude Connectors Directory — checklist

Against `.claude/skills/build-mcp-app/references/directory-checklist.md`
(each item is a hard review criterion):

| Area | Requirement | Status |
|---|---|---|
| Auth | OAuth (DCR or CIMD) or `none`. No static bearer token. | ✅ OAuth via Better Auth (CIMD preferred; DCR disabled, pre-registered test-oauth-client). |
| Tool annotations | Every tool sets `annotations.title` + relevant hints. | ✅ All 31 tools set a title; read-only tools set `readOnlyHint: true`; writes set `destructiveHint: false` where they are not destructive (only the confirmed destructive tools carry the confirmation gate). |
| Tool names | ≤ 64 chars, snake/kebab case. | ✅ All snake_case; longest is `search_sales_policy` (19). |
| Widget layout | Inline height ≤ 500px, no nested scroll, 44pt touch targets, WCAG-AA contrast both themes. | ✅ The plan-card widget reuses the step-19 library components (KpiCard) that already meet this; no nested scroll; links are plain text links, not buttons. |
| Theming | Transparent background, `color-scheme` meta, host tokens via `applyHostStyleVariables`. | ✅ Shared widget styles (step 09–19 pattern). |
| External links | Use `app.openLink`; declare each origin in Allowed link URIs. | ⚠️ The upgrade link opens Stripe Checkout **outside the chat** (URL-mode elicitation). The Checkout origin (`https://checkout.stripe.com`) must be declared in the connector's Allowed link URIs at submission time — it is not declared yet, because no Stripe account exists to give the real Checkout domain. The dev placeholder (`https://billing.stockroom.example/upgrade`) is not a real origin and must never be submitted. |
| Helper tools | Widget-only tools carry `_meta.ui.visibility: ["app"]`. | ✅ `list_catalog` is widget-only (`visibility: ["app"]`); no other helper tools exist. |
| Screenshots | 3–5 PNGs, ≥ 1000px wide, cropped to the app response only, no prompt text in frame. | ❌ Not taken yet — needs live Claude + ChatGPT sessions (human-only). See "Screenshots needed". |

## ChatGPT plugin directory — checklist

Against OpenAI's plugin guidelines (developers.openai.com/plugins)
and the submission guide:

| Area | Requirement | Status |
|---|---|---|
| MCP server | A public remote MCP server, Streamable HTTP at `/mcp`. | ✅ Same server as the Claude listing. |
| Auth | OAuth for the plugin (same Better Auth flow). | ✅ Same OAuth as Claude. |
| Commerce (§5.1) | A listed plugin may NOT show plans, promote upgrades, or link to checkout. | ✅ Planned: the Worker var `BILLING_HIDE_UPGRADE_LINK` (default false). **For the ChatGPT listing, set it to `true`** — the server then still enforces the plan limits on every tool call, but `get_my_plan` returns `upgradeUrl: null`, the plan-card widget shows "Upgrading is not set up yet" instead of a link, and the limit-reached error says the upgrade is not set up yet instead of pointing at a URL. No plan is shown, no upgrade is promoted, no Checkout link appears. The flag is tested by a pure unit test on `upgradeLink(env)` (test/billing.test.ts asserts the message contains no URL when the link is hidden — via the no-link path). |
| Privacy policy + terms | Linked from the listing, covering what data the plugin reads and stores. | ✅ Drafts below (not yet hosted — see "What's still missing"). |
| Test account | A reviewer account that can sign in and use the plugin. | ⚠️ Plan below; the account does not exist yet (needs a human to create it). |
| Screenshots | The submission guide asks for the plugin in use. | ❌ Not taken yet — needs a live ChatGPT session (human-only). |

### The ChatGPT listing setting (how it works)

`BILLING_HIDE_UPGRADE_LINK` is a Worker var (wrangler.jsonc,
top-level `vars`). The Claude listing leaves it `false` (the default):
the upgrade link is shown. The ChatGPT listing sets it `true` in the
deployed env's vars (a separate deploy of the same Worker, or the same
Worker with the var set for the ChatGPT-facing deployment). The plan
check, the usage counter and the limit-reached refusal are identical
in both — only the link disappears. This is a deployment setting, not
a code fork: the same commit serves both listings.

## Privacy policy (draft)

> **Stockroom Sales Assistant — Privacy Policy (draft)**
>
> **What this service is.** Stockroom Sales Assistant is an MCP
> server that lets a company's staff ask questions about their own
> sales data (orders, customers, products) and place orders, through
> Claude or ChatGPT. It is built for Stockroom's customers — small
> distributors and retailers — and each customer company sees only
> its own data.
>
> **What we collect.** When you sign in, we store your name, email
> address and the company you belong to (Better Auth, in a Cloudflare
> D1 database). When you use the tools, we store your company's
> sales records (customers, products, orders) in a Neon Postgres
> database, your draft orders and rate limits in Cloudflare Durable
> Objects, and an audit log of consequential tool calls (who, which
> tool, when, and whether it succeeded — never the arguments). We
> count your company's tool calls per month in a Durable Object to
> enforce your plan's limit.
>
> **What we do NOT collect.** We do not read your messages outside
> the tools you invoke. We do not sell your data, and we do not share
> it with any third party except the infrastructure providers that
> host it (Cloudflare for the Worker, D1, KV, Queues, Workflows and
> Durable Objects; Neon for the Postgres database) and, when you pay,
> Stripe (which processes the payment — your card details go to
> Stripe, never to us).
>
> **Payments.** Upgrades are paid through Stripe Checkout. We store
> the Stripe customer id, subscription id and Checkout session id
> against your company so we can apply the plan when Stripe confirms
> payment. We never see or store card numbers.
>
> **Your rights.** A company admin can remove a member (their access
> ends on the next call), and can ask us to delete the company's data.
> Contact: support@stockroom.example (placeholder — replace with the
> real support address before submitting).
>
> **Changes.** If this policy changes, the new version is dated here
> and the listing is updated.

## Terms of service (draft)

> **Stockroom Sales Assistant — Terms of Service (draft)**
>
> **Plans and limits.** Free: 500 tool calls per company per month.
> Pro: 5,000 calls/month, $19/month. Team: 25,000 calls/month,
> $49/month. Usage is counted per company, per calendar month (UTC),
> and resets on the 1st. When the limit is reached, tool calls are
> refused with a message telling you the limit and the renewal date
> until you upgrade or the month resets.
>
> **Payment.** Upgrades are paid through Stripe Checkout (test mode
> while this listing is being reviewed; live mode only after a real
> Stripe account exists). The plan changes when Stripe confirms the
> payment, not when the Checkout page opens. Cancelling a
> subscription returns the company to the Free plan immediately, and
> queued work (imports, reports) that was started under the paid
> plan is stopped at its next run-time check.
>
> **Fair use.** The limits protect the shared service from a single
> runaway company. Do not try to circumvent them (for example by
> creating multiple companies to multiply a free allowance) — we may
> suspend accounts that do.
>
> **Availability.** The service runs on Cloudflare Workers and Neon.
> We aim for continuous availability but give no uptime guarantee on
> the Free plan. Queued work (bulk imports, sales reports) runs in
> the background and may take minutes on large data.
>
> **Liability.** The sales data is yours; we store it as you provide
> it and do not warrant its accuracy. Our liability is limited to the
> fees you paid in the month the problem occurred.
>
> **Changes.** Plans, prices and these terms may change with notice
> on the listing. Contact: support@stockroom.example (placeholder).

## Test account plan (for reviewers)

A reviewer needs to sign in and use the plugin without asking us for
help. The plan:

1. Create a reviewer account in the deployed server: sign up with a
   dedicated email (e.g. `reviewer@stockroom.example`), which
   creates a company (the reviewer's own org) with a seeded demo
   dataset (the same demo company the tests seed: 5 customers, 9
   products, 27 orders) so every tool returns real data.
2. Give the reviewer the email + a password (set by a human, never
   committed), and the live `/mcp` URL. The reviewer signs in
   through the normal OAuth flow — no back door, no shared admin
   account.
3. The reviewer company is on the **Free** plan (500 calls/month),
   which is enough for a review pass (a full walk-through is ~30
   calls). If the reviewer hits the limit, `get_my_plan` shows the
   usage and the renewal date, and the limit message is itself part
   of what is being reviewed.
4. For the Stripe flow, the reviewer uses Stripe's test card
   (`4242 4242 4242 4242`, any future date, any CVC) — **test mode
   only**. A test-mode purchase upgrades the reviewer company to Pro
   and the webhook applies it; the reviewer can then see the higher
   limit in `get_my_plan`.
5. After the review, the reviewer company and its data are deleted
   (or left as the permanent demo company, at Stockroom's choice).

**Status: not created yet.** The account, the seeded demo data on
the live server, and the Stripe test-mode purchase all need a human
(the Stripe account is the blocker — see below).

## Screenshots needed

Both directories want the app in use, cropped to the app response
only (no prompt text in frame), ≥ 1000px wide, 3–5 PNGs. The step
README's submission checklist requires, in this folder,
`claude.png` and `chatgpt.png` showing **a usage limit being
reached** and **`get_my_plan` after a test-mode upgrade**, in Claude
and in ChatGPT. That needs live client sessions (human-only) and a
working Stripe test-mode purchase — neither exists yet. The shots to
take when they do:

1. `get_my_plan` in Claude — the plan card (Free, usage, remaining,
   renewal date).
2. A limit-reached refusal in Claude — the recoverable message with
   the upgrade link.
3. `get_my_plan` after a test-mode upgrade in Claude — the Pro plan
   card.
4. The same three in ChatGPT (with the upgrade link hidden by
   `BILLING_HIDE_UPGRADE_LINK=true` — the card shows the plan and
   usage, no link).
5. (Optional) The Stripe Checkout page for the Pro plan, in a
   browser, showing the test-mode banner.

## What's still missing before I could submit

1. **A Stripe account (in progress, was the blocker).** Stripe
   does not support Pakistan as an account country (verified live
   Dec 6 ~05:31 PKT on stripe.com/register: the Country picker
   returns "No results found" for Pakistan) — which is why the
   account is US-based: the owner explicitly authorized a
   Stripe-supported country (United States, business name Stockroom)
   for this test-mode hackathon account, and the signup is in
   progress (email verification next, Dec 6 ~05:56 PKT). The test
   secret key has not been received yet. When it lands: create the
   Pro/Team products + recurring monthly prices in test mode, store
   the `stripe_price_id` values on the Neon plans rows, create the
   webhook endpoint via the Stripe API (pointing at the deployed
   worker's `/webhooks/stripe` URL), set `STRIPE_SECRET_KEY` +
   `STRIPE_WEBHOOK_SECRET` as Wrangler secrets, redeploy, and run
   the test-mode purchase walk-through. Test mode only, never live
   keys.
2. **The test-mode purchase walk-through** (README step 7): a
   purchase, hitting a limit, upgrading, and checking `get_my_plan`,
   in Claude and ChatGPT. Blocked on (1).
3. **Screenshots** (`claude.png`, `chatgpt.png`): need live client
   sessions (human-only) + (1).
4. **The reviewer test account** (above): needs a human to create
   it on the live server with seeded demo data.
5. **The privacy policy + terms hosted**: the drafts above must be
   published at a real URL (e.g. `https://stockroom.example/privacy`
   and `/terms`) and linked from the listings. The
   `support@stockroom.example` address is a placeholder.
6. **The ChatGPT `BILLING_HIDE_UPGRADE_LINK=true` deployment**: the
   var exists and is tested, but the ChatGPT-facing deployment with
   it set to `true` has not been deployed or verified.
7. **The production deployment**: the prod Worker
   (`learn-mcp-step-20`) is not deployed (no prod Neon branch, no CI
   production gate, no manual approval). The directories should list
   the production URL, not staging.
8. **The Checkout origin in Allowed link URIs**: `https://checkout.stripe.com`
   must be declared in the Claude connector's Allowed link URIs at
   submission time (blocked on (1) — no real Checkout domain exists
   until the account does).

**Do NOT submit either directory until (1) is resolved (account created + test-mode purchase verified) and (2)–(5) are done.** The code is ready; the account and the human steps are not.
