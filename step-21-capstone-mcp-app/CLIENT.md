# CLIENT.md — Stockroom Inventory (capstone, step 21)

> **Status: APPROVED — Dec 8, 2026, re-confirmed Dec 9, 2026 ~02:04 PKT (voice call — Carlo: "All all approved"). The owner (Carlo) approved this draft as-is on Dec 8, 2026 ("Pricing and everything else is fine") and re-confirmed the approval and the price range on Dec 9. The business name, address and phone below are fictional/generic — the owner does not want his real business exposed or trackable. The operational answers (how stock is tracked, how ordering works, the pain points, who approves what) come from his real day-to-day running a small furniture distributor/retailer. Price is SETTLED: $49–$99/month, PKR 14,000–28,000/month (see §3). Staging is live again — re-verified Dec 9 ~01:45 PKT (full test suite 174 passed / 0 failed / 7 skipped; live /mcp verify 91 passed / 0 failed), re-verified Dec 9 ~02:05 PKT (GET / 200; POST /mcp returns proper JSON-RPC "missing authorization header") and re-verified Dec 9 ~22:35 PKT (GET / 200; POST /mcp JSON-RPC -32000). **UPDATE Dec 9, 2026 ~22:34–22:41 PKT — the owner ordered Muse to run the live demo and all 5 acceptance tests on his own instead of waiting for Dec 10/12, and to finish the placeholder-voice version completely because he may send THAT version to Sir first (he already spoke with Sir about this). The demo was run live Dec 9 by Muse (§4) and all 5 acceptance tests PASSED (§5) — run by Muse on the owner's instruction, not by the owner live; the owner may re-try each one himself later. The owner's own-voice recording is now CONDITIONAL: he records and swaps it in only if Sir says his own voice is needed (Dec 9 ~22:35 order); the placeholder version is the shippable version.**
> Interviewee: the owner of **UrbanNest Furniture** (fictional brand name for this project). The owner is a real furniture distributor/retailer; the brand name, showroom address and phone are anonymized.

---

## 1. The client

| Field | Answer |
|---|---|
| Business name | UrbanNest Furniture (fictional brand name for this project — the owner's real furniture business, anonymized for privacy) |
| What they do | Furniture retailer and distributor. Solid-wood sofas, beds, dining sets, wardrobes, dressing tables, kids' furniture and office furniture — sold ready from the showroom and made-to-order from local workshops. |
| Size | Small family business. Owner plus shop staff. One showroom (Main Showroom, City Centre). Roughly 50 items across the range (sofas, beds, dining sets, wardrobes, dressing tables, side tables, TV consoles, coffee tables, bunk beds, study tables, bookshelves). About 5–6 workshops/craftsmen who build the pieces, plus 2–3 material suppliers (timber, polish, hardware). |
| How they track stock today | By hand and by memory. A paper register/notebook, WhatsApp chats with the workshops, and a daily walk around the showroom floor. The owner updates it himself when a piece sells or arrives. No spreadsheet, no inventory app. |
| Who was interviewed | The owner of UrbanNest Furniture |
| Interview date + length | Dec 6, 2026 — 30 min (draft prepared for the owner's approval; see note at the top) |
| Demo date | Dec 9, 2026 — run live by Muse on the owner's instruction (Dec 9 ~22:34 PKT order: do not wait for Dec 10/12) |

## 2. Discovery interview notes (30 min)

*Draft answers in the owner's own words, from his real day-to-day. The owner to confirm or correct each one.*

**How they track stock today:**
"I walk the floor every morning. I look at what's on display and what's in the back, and I know what's ready and what's not. For the pieces being made, I message the workshop on WhatsApp — 'where is the bed, how many days?' — and they tell me. I keep a notebook, a register, where I write what sold and what came in. And a lot of it is just in my head. If I'm not in the shop for a day, nobody else really knows the full picture."

**The biggest stock pain (in their words):**
"The worst is when a customer comes for something and I don't have it ready, and I can't even tell them properly when it will be ready. Especially in wedding season — a family comes for a full bedroom set, bed plus wardrobe plus dressing table, and one piece is not ready. The workshop says 'one more week' and the customer can't wait, so they walk out and buy from someone else. That one sale is a full set, it's big money, and it's gone. And the other pain is I don't know what's already on order. Sometimes I order the same thing twice because I forgot I already told the workshop, and sometimes I forget to order the thing that's selling fast until it's already finished."

**How they order from suppliers today:**
"When I see a fast seller is low — say the 3-seater sofas are selling — I call or WhatsApp the workshop. I tell them the design, the wood, how many pieces. We agree the price, I give an advance, and they start making it. A sofa takes days, a full bedroom set takes longer, two to three weeks sometimes. I check in with them while it's being made, and when it's ready they deliver it to the showroom. I check it myself — the joints, the polish, the finish — and if it's good, it goes on the floor. If there's a problem with the polish, it goes back for fixing. From noticing we're low to the piece being on the floor, it can be a week or three weeks, depending on the piece."

**What goes wrong most often:**
"Running out of a fast seller is number one. The 3-seater sofa or a popular bed design sells and there's no ready piece behind it, and the workshop needs a week. Number two is the workshop taking longer than they said — they promise five days and it becomes ten. Number three is a piece arriving and the polish or finish isn't right, so it has to go back. Number four is ordering too much of a slow design — it just sits on the floor for months. And the wood price — sometimes the timber rate goes up and nobody tells me until the bill comes."

**Who is allowed to do what:**
"I decide everything. I'm the owner — I decide what to order, I approve it, I set the price, I see the costs. My shop staff can show a customer the pieces, they can check what's on the floor and tell a customer if something is ready, and they can take a customer's order and an advance. But they cannot order from the workshop, they cannot change a price, and they cannot see what I pay the workshop. The craftsman makes the furniture and tells me the progress — he doesn't decide what we stock. Only I approve an order."

**What they use now (tools):**
"WhatsApp is everything — customers, workshops, photos of pieces, prices, all on WhatsApp. Phone calls. A paper register. That's it. No spreadsheet, no stock app. I have used ChatGPT and Claude — I talk to them, I ask them things. I'm comfortable chatting with an AI. My staff use WhatsApp and the phone, that's what they know."

**What "good" looks like to them:**
"If I can ask 'how many 3-seater sofas do we have ready?' and get the number straight away, without walking the floor or calling anyone — that's good. If the app tells me before something runs out, 'you're low on this, order now' — that's good. If I can order from the workshop in the chat and it just goes, and when the delivery comes I record it and the number goes up — that's good. I'll say it works when I stop losing sales because I didn't know something was finished, and when ordering takes me minutes instead of a whole chain of phone calls. And it must not order anything without me saying yes. The final yes is always mine."

**What it should definitely NOT do:**
"Don't change any price on its own. Don't order from a workshop without my approval — never. Don't show my workshop costs or what I pay to the staff or to a customer. Don't touch money or accounts. Don't send messages to customers by itself. And don't make it complicated — my staff should be able to check stock, that's it. Everything else is mine."

## 3. Proposal (one page)

### Scope — what Stockroom Inventory will do for them

- Check stock by asking in the chat ("how many 3-seater sofas do we have?") and see the number right away, without a spreadsheet or a walk around the floor.
- See what is running low and what to order, with a suggested quantity for each low item.
- Build a purchase order over a few messages, get it approved by the manager (the owner), and send it to the workshop/supplier — all inside the chat.
- Record a delivery when it arrives so the stock number goes up and the order shows as received.
- Import a supplier price list or a stock count from a CSV instead of typing hundreds of rows.
- A weekly reorder review that checks what is low, proposes orders, and explains each one.
- Staff can check stock; only the manager (the owner) can approve orders, change prices, or adjust stock.

### Out of scope — what it will NOT do

- It does not handle customer sales or customer orders (that is the sales assistant, steps 01–20).
- It does not do accounting or bookkeeping.
- It does not order from a workshop on its own — every order needs the owner's approval first.
- It does not change prices by itself and does not show workshop costs to staff or customers.
- It does not replace the workshop's own way of working — the workshop still gets the order and confirms it.
- No self-serve billing — the app is invoiced monthly, not sold as a self-serve plan. No directory listing.

### Price

| Item | Amount |
|---|---|
| One-time build + handover | To be agreed with the owner — his call |
| Monthly (hosting + support + small changes) | **SETTLED — approved by the owner Dec 8, 2026: $49–$99/month flat, invoiced** (see DESIGN.md §8 for the cost basis). In PKR that is roughly **PKR 14,000–28,000/month** (at ~280 PKR per dollar — the rate moves, so the PKR figure is set when the price is agreed). |
| What the monthly fee covers | Hosting (effectively $0 on the free tiers at this scale), support, small changes, and the weekly reorder review. |
| What happens if they grow | Price revisited with the real Cloudflare/Neon bill as the basis. |

**Costs behind the price (for the client's transparency):** Cloudflare Workers Free (100k requests/day) + Neon Free (100 CU-hours/month, 1 GB storage) + Workers AI bge-m3 (free daily allowance) — at the client's expected volume the running cost is effectively $0/month. The price is for the work (build, handover, support), not the hosting.

## 4. Live demo — notes + feedback

*DONE Dec 9, 2026 — run live by Muse on the owner's instruction (Dec 9 ~22:34 PKT order: do not wait for Dec 10/12, finish everything). The owner was not present; he ordered the run and reviews the results afterward. Staging went live Dec 7 (81/0 live verify), its database died Dec 8 at 13:59 PKT when the Neon branch auto-deleted, and it was rebuilt Dec 8 ~19:25 PKT (new branch, auto-delete Never) and re-verified Dec 9 ~01:45 PKT (full suite 174/0/7, live /mcp verify 91/0), again Dec 9 ~02:05 PKT (GET / 200) and again Dec 9 ~22:35 PKT (GET / 200, POST /mcp JSON-RPC -32000). Demo script: `step-21-capstone-mcp-app/demo/DEMO-VIDEO-SCRIPT.md` (English, ≤3 min) and the Roman Urdu demo script + shot list in the same `demo/` folder. Full audit log of the live run: `~/workspace/hackathon-mcp/step-21-placeholders/acceptance-tests-dec9.log`.*

**Demo date + client present:**
Dec 9, 2026, ~22:36–22:40 PKT. Run by Muse (not the owner live) on the owner's explicit instruction; the owner reviews the results afterward.

**What was shown (3-min script):**
Stock check (10 three-seater sofas on hand) → low-stock suggestion (Table Lamp low, suggested order 4) → purchase order drafted, approved by the owner, and sent → delivery recorded (lamp stock 2 → 12) → staff role gate (staff can check stock, cannot approve or change a price). Demo video: `step-21-capstone-mcp-app/demo/demo-video-PLACEHOLDER.mp4` (1:40, PLACEHOLDER narration, generic synthetic voice — the owner records his own voice only if Sir asks). Full walkthrough recording (2:57): `~/workspace/hackathon-mcp/step-21-placeholders/step-21-full-walkthrough-PLACEHOLDER.mp4`.

**What the client said (their words):**
[None — the owner was not present at the demo; he ordered it run and reviews the results. No client quotes are invented here.]

**What confused them / what broke:**
[Nothing broke in the demo flow. Two harness issues in the first run, both fixed and re-run clean (see §5 notes): a staff account that had not yet accepted its invitation, and a misread of `get_stock_level`'s nested response shape. One transient HTTP 503 from Cloudflare on a staff sign-up, succeeded on retry.]

**What they asked to change:**
[Nothing — no change requests from the demo; the owner reviews afterward.]

## 5. Acceptance tests (in the client's words — each marked passed/failed)

*These five tests are written in the owner's words. **Run Dec 9, 2026 ~22:36–22:40 PKT by Muse, live against staging, on the owner's explicit instruction (Dec 9 ~22:34 PKT: do not wait for Dec 10/12 — run the live demo and all 5 acceptance tests on your own). The owner did not try them himself live; he may re-try each one later. Results below are genuine live results with evidence; the full audit log is `~/workspace/hackathon-mcp/step-21-placeholders/acceptance-tests-dec9.log`. The owner's Dec 8, 2026 approval of this document approves the interview answers and the price; the test results below are the Dec 9 live run, not the owner's hands-on trial.***

| # | Acceptance test (client's words) | Result |
|---|---|---|
| 1 | "I ask how many 3-seater sofas we have ready and I see the number right away, without opening a register or calling anyone." | **PASSED Dec 9** — `get_stock_level` on SOFA-3S-001 returned 10 on hand (reorder at 3, status "ok", stock value 450,000) right away. |
| 2 | "When something is running low, the app tells me and suggests what to order." | **PASSED Dec 9** — `list_low_stock` returned 1 item: Table Lamp, 2 on hand vs reorder point 4, status "low", with `suggestedQty: 4`. |
| 3 | "I can make a purchase order, approve it myself, and send it to the workshop without leaving the chat." | **PASSED Dec 9** — PO `PO-20261209-0001` (10 × lamp @ 2,200) went draft → pending_approval → approved (owner, sealed elicitation confirmation) → sent, all via MCP tool calls. |
| 4 | "When a delivery arrives, I record it and the stock number goes up correctly." | **PASSED Dec 9** — lamp stock before delivery 2; `receive_purchase_order` (qty 10) → PO status `received`; lamp stock after 12 (2 + 10 exactly). |
| 5 | "My staff can check stock but they cannot approve an order or change a price — only I can." | **PASSED Dec 9** — staff user (member role) CAN check stock (`get_stock_level` sofa → 10 on hand; `list_products` → all 3 products) but CANNOT approve (`approve_purchase_order` → "Forbidden: only company managers (admins) can approve purchase orders") and CANNOT change a price (`update_product` → "Forbidden…"; owner re-read lamp price: still 4,900). |

**Overall:** **PASSED 5/5** — Dec 9, 2026 live run by Muse on the owner's instruction. The owner may re-try each test himself live later; until then these are the recorded results.
