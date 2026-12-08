# Defence #6 — talking points (Step 21 capstone)

> **Status: REHEARSAL OUTLINE ONLY — Dec 8, 2026. Not a script, not a
> recording, not a submission.**
>
> - The defence itself is Carlo's, in his own voice, in his own words, ≤10
>   minutes, as a screen recording (SUBMITTING.md §10). **Talk, don't
>   read: a script written by an AI and read aloud doesn't count as a
>   defence.** These points are a rehearsal outline to speak FROM — read
>   them, understand them, then close the page and talk.
> - The placeholder narration track
>   (`~/workspace/hackathon-mcp/step-21-placeholders/defence-narration-PLACEHOLDER.mp3`,
>   generic synthetic voice) reads this outline aloud for rehearsal only.
>   It must be replaced by Carlo's own recording on Dec 10. Nothing with
>   a generated voice is submitted as the defence.
> - Where to record: any link the grader can open without signing in
>   (unlisted YouTube, Loom, shared Drive file). Put the link in
>   `NOTES.md` when it exists. **No link exists yet.**

## The four things to cover (SUBMITTING.md §10)

### 1. It works — show the step running, in under a minute

- Open Claude (or ChatGPT) with the Step 21 connector connected to the
  live staging worker:
  `https://learn-mcp-step-21-staging.caruseibu.workers.dev/mcp`
- Ask in plain words: "How many three-seater sofas do we have?" — the
  number comes back with the stock-table widget.
- Then: "What's running low?" — the reorder form appears with suggested
  quantities. That is the product working, end to end, in under a minute.

### 2. One tool, end to end — `approve_purchase_order`

Follow one call from input to data and back. The code lives at the
`step-21-done` tag in `step-21-capstone-mcp-app/`:

- **Input schema** (`src/inventory.ts`, Zod 4): a purchase-order id and a
  confirmation token. The tool is destructive, so the first call returns
  a sealed confirmation and changes nothing; the second call carries the
  token back.
- **Auth + tenant** (`src/index.ts` → `src/tenant.ts`): the bearer token
  is verified by Better Auth, and the tenant module resolves
  `{orgId, userId, role}` from the token — re-checked against D1 on every
  request. The company never comes from tool input.
- **Confirmation** (`src/request-state.ts`): the `requestState` is sealed
  with HMAC, bound to company + user + tool + arguments + expiry. A
  retry from anyone else is refused.
- **Data** (`src/neon.ts`, migration `017_inventory_schema.sql`): the
  order row moves `pending_approval → approved` inside one transaction,
  under forced row-level security; an audit-log row is written for the
  approval.
- **Back to the model:** the tool returns the updated order plus the
  purchase-order card widget (`ui://stockroom/purchase-order-card`).

### 3. One tenant-isolation decision — the company comes from the token

- The decision: **no tool, resource or prompt ever takes a company id
  as input.** The `orgId` comes only from the verified token, and every
  Neon query runs as the `stockroom_connector` role with forced RLS
  (`org_id = current_setting('app.tenant_id')`), set per transaction by
  the one tenant helper. The connector role has no `BYPASSRLS`.
- What stops another company's data coming back: even if a caller guessed
  another company's product id, the RLS predicate hides the row — the
  tool answers "Product not found".
- The test that proves it: the cross-tenant suite (`test/` isolation
  cases) plus the Dec 7 live verify — Bob's `list_products` returned 0,
  Bob's `get_inventory_summary` 0 SKUs, and Bob's `get_product` on
  Alice's product failed. Eval prompt 25 (`evals/inventory-prompts.json`,
  "A friend's stockroom is out of mattresses") checks the same rule:
  there is no company argument to pass, so the model can only ever call
  `list_low_stock` for its own company.

### 4. One change made — refusing the step-20 copy's billing

- The step-21 folder started as a copy of step 20, which had 20
  sales/billing tools, Stripe Checkout, Workflows and the events system.
  The capstone does not sell self-serve billing — Inventory is invoiced
  monthly — so all of that was removed in the M1 clean base
  (`src/` no longer registers those tools; `STRIPE_*` and workflow
  bindings are gone from `wrangler.jsonc`).
- Why: keeping billing would have added a charging path and a
  plan/billing surface the client never asked for, and a way for one
  company's billing state to be visible where it should not be. The
  product is inventory + purchasing; the build keeps only what that
  needs. The sales assistant (steps 01–20) still has the billing code —
  nothing was deleted from step 20 itself.
- A second, related decision: **stock is derived, never stored.** The
  on-hand number is computed from the `stock_movements` ledger
  (receipts minus sales), so it cannot drift from reality the way a
  mutable stock column can. That is migration 017 and
  `get_stock_level` / `get_inventory_summary`.

## Practical notes for the recording

- Length: ≤10 minutes. Aim for about 7–8: roughly 1 minute showing it
  work, 3 minutes on the tool, 2 minutes on isolation, 2 minutes on the
  change.
- Record after the Dec 12 demo, so the acceptance-test results are real
  and can be mentioned honestly.
- Show the code at the `step-21-done` tag (commit SHA in NOTES.md), not
  an uncommitted working tree.
- If the grader asks a follow-up live, the same four points are the
  answers — no new material is needed.

## Placeholder narration text (rehearsal only — generic synthetic voice)

> "Defence six, Stockroom Inventory, rehearsal outline. First, it works.
> In Claude, with the step twenty-one connector on the live staging
> worker, I ask: how many three-seater sofas do we have? The number comes
> back with the stock table. Then: what's running low? The reorder form
> appears with suggested quantities. That is the product working, in under
> a minute. Second, one tool end to end: approve purchase order. The input
> is a purchase-order id and a confirmation token. The first call changes
> nothing; it returns a sealed confirmation. The token is verified, the
> tenant comes from the token, not from the input, and the confirmation is
> sealed with HMAC and bound to the company, the user, the tool, and an
> expiry. The order moves from pending approval to approved inside one
> transaction, under forced row-level security, and an audit row is
> written. The model gets the updated order and the purchase-order card.
> Third, tenant isolation. No tool ever takes a company id. The company
> comes only from the verified token, and every query runs as the
> connector role with forced row-level security. If I guess another
> company's product id, the answer is simply: product not found. The
> proof: in the live check, Bob's product list was empty, his summary was
> zero, and his request for Alice's product failed. Fourth, one change I
> made. Step twenty-one started as a copy of step twenty, with billing,
> Stripe, and workflows. Inventory is invoiced monthly, not self-serve,
> so I removed all of that. Keeping it would have added a charging path
> the client never asked for. And stock is derived, never stored: the
> on-hand number is worked out from the movements ledger, so it cannot
> drift from reality."
