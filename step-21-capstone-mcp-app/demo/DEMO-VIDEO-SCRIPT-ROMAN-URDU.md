# Demo video script — Roman Urdu (Step 21 capstone)

> **Status: PLACEHOLDER VIDEO DONE — Dec 9, 2026.**
> `demo/demo-video-PLACEHOLDER.mp4` (1:40, 1280×720) now exists: an
> honest narrated slideshow of the real Dec 9 client-demo screenshots,
> narrated by the Roman Urdu placeholder track (generic synthetic voice
> "Helio", rehearsal only). It is NOT a live screen recording — the
> browser has no screen-recording tool — and nothing in it is presented
> as one; see `NOTES.md` ("Demo video (≤3 min)") for the full honest
> record. The finished video in Carlo's own voice is still the Dec 10
> item: he records it and replaces the placeholder. Do NOT present this
> script as a finished video.
> Narration is in Roman Urdu, Carlo's own voice when he records it. The
> placeholder narration track is a generic synthetic voice (Helio) —
> rehearsal only, never Carlo's voice, never submitted as his.
>
> **What the demo must show (CLIENT.md §4, acceptance tests 1–5):**
> stock check → low-stock reorder → PO approval → delivery recorded →
> staff/manager separation. All beats were already proven live on
> Dec 7, 2026 (live verify 81/0,
> `~/workspace/hackathon-mcp/live-verify-step21-staging.log`): 41 tools,
> 7 resources, PO drafted → submitted → approved → sent → received,
> stock 3 → 8 after receipt, Bob's company seeing nothing of Alice's.
>
> **Gate before recording:** staging must be green again. The staging
> database died Dec 8 at 13:59 PKT (Neon branch expiry); a rebuild is
> in progress. Record ONLY after
> `~/workspace/hackathon-mcp/live-verify-step21-staging-rebuild.log`
> shows the full live verify green (expect 81/0).

## Setup before recording (2 minutes)

- Sign in to Claude (or ChatGPT) with the Stockroom Inventory connector
  already connected to staging. Use the client's own company (UrbanNest
  Furniture) with real showroom data — a few sofas, beds, dining sets —
  already in stock. Do not use the Dec 7 live-verify throwaway accounts
  (Alice/Bob) for the real demo.
- Keep the chat to one thread so the whole story reads in order.
- No scripted answers: ask in plain words, exactly as the client would.
- Recording tooling from the Dec 8 full walkthrough is reusable:
  `~/workspace/hackathon-mcp/walkthrough/` (Xvfb + headed Chromium +
  ffmpeg; see `VIDEO-NOTES.md` in `step-21-placeholders/`).

## The script — Roman Urdu (≤3:00, ~220 words, ~2:00–2:20 spoken)

### 0:00–0:20 — Open: the problem

> "Ye hai UrbanNest Furniture — ek chhota family furniture business.
> Ab tak owner stock ko paper register mein track karta tha, workshops
> ke saath WhatsApp par, aur apne dimaag mein. Ye hai Stockroom
> Inventory — wohi sawaal, chat mein, aur jawab seedha stock ledger se."

On screen: the Claude/ChatGPT thread, connector connected.

### 0:20–0:50 — Beat 1: stock check (acceptance test 1)

Ask, in plain words: **"Hamare paas kitne three-seater sofas ready hain?"**

> "Dekho — number foran saamne hai, stock table ke saath: item, kitne
> haath mein hain, aur reorder point. Na register kholna para, na kisi
> ko call karni pari."

On screen: the answer with the number, plus the stock-table widget
(`ui://stockroom/stock-table`) showing the item, on-hand quantity and
reorder point.

### 0:50–1:30 — Beat 2: what is running low (acceptance test 2)

Ask: **"Kya low ho raha hai, aur kya order karna chahiye?"**

> "Low-stock list saamne aati hai — har item ke saath suggested
> quantity. Ye andaza nahi hai; ye reorder point aur recent sales se
> nikli hui hai."

On screen: the low-stock list with the reorder-form widget
(`ui://stockroom/reorder-form`) — each low item with a suggested
quantity.

### 1:30–2:20 — Beat 3: purchase order, approval, send (acceptance test 3 + 5)

Say: **"Do three-seater sofas ko mere purchase-order draft mein add
karo, phir use asal order bana kar submit karo."** Then: **"Order ko
approve karo aur workshop ko bhej do."**

> "Draft bhar jata hai, order approval ke liye jata hai, manager
> approve karta hai, aur workshop ko bhej diya jata hai. Sirf manager
> approve kar sakta hai — staff stock dekh sakta hai, lekin order
> approve nahi kar sakta, price change nahi kar sakta."

On screen: the draft fills in, the order is submitted for approval,
the manager approves it (sealed confirmation), and it is sent. Show
the purchase-order card widget (`ui://stockroom/purchase-order-card`)
with the order status moving draft → pending approval → approved →
sent. The approval step needing the manager is acceptance test 5,
shown live.

### 2:20–2:50 — Beat 4: delivery recorded (acceptance test 4)

Say: **"Delivery aa gayi — do sofas mil gaye, record karo."**

> "Usay record karo — aur stock ka number upar chala jata hai. Wohi
> pehla sawaal dobara poocho — number ab zyada hai. Stock kabhi haath
> se type nahi hota; ye movements ledger se nikalta hai, is liye
> number kabhi reality se door nahi hota."

On screen: the receipt is recorded and the stock number goes up. Show
the stock check again — the same question as beat 1, now with the
higher number.

### 2:50–3:00 — Close

> "KPI dashboard dekho — total items, kitne low hain, kitne orders
> khule hain. Stock check, reorder, approval, delivery — sab chat
> mein, sab ek ledger se. Ye hai Stockroom Inventory."

On screen: the KPI dashboard widget (`ui://stockroom/kpi-dashboard`) —
total SKUs, low-stock count, open orders — as the closing frame.

## Shot list (for the recording + claude.png / chatgpt.png)

Record in Claude first, then repeat the key beats in ChatGPT. Capture
each shot as a still as well as in the moving recording — the stills
are the `claude.png` / `chatgpt.png` screenshots (SUBMITTING.md wants
≥3 different screens in BOTH clients; steps 00–20 have none, and
step 21's are still open too).

| # | Shot | Client | What must be visible | Covers |
|---|---|---|---|---|
| 0 | Server home page | Browser | `https://learn-mcp-step-21-staging.caruseibu.workers.dev` — the remote MCP server's page (NOT a website; the tools appear inside Claude/ChatGPT) | Proof the staging URL is live |
| 1 | Connected thread | Claude | Chat thread with the Stockroom Inventory connector connected | Setup |
| 2 | Beat 1 — stock check | Claude | Question + number answer + stock-table widget (item, on-hand, reorder point) | Acceptance test 1 |
| 3 | Beat 2 — low stock | Claude | Low-stock list + reorder-form widget with suggested quantities | Acceptance test 2 |
| 4 | Beat 3a — PO draft | Claude | Draft filling with the 2 sofas | Acceptance test 3 |
| 5 | Beat 3b — approval | Claude | Submit → sealed confirmation → manager approves → sent; PO card widget status transitions | Acceptance tests 3 + 5 |
| 6 | Beat 4 — delivery | Claude | Receipt recorded; stock check repeated with the higher number | Acceptance test 4 |
| 7 | Close — KPI dashboard | Claude | KPI dashboard widget (total SKUs, low count, open orders) | Close |
| 8 | Beat 1 — stock check | ChatGPT | Same question + answer in ChatGPT (custom MCP server) | Acceptance test 1 (ChatGPT) |
| 9 | Beat 3 — PO card | ChatGPT | PO card widget / order status in ChatGPT | Acceptance test 3 (ChatGPT) |
| 10 | Close — KPI dashboard | ChatGPT | KPI dashboard in ChatGPT | Close (ChatGPT) |

**Honest notes for the recording (from the Dec 8 walkthrough):**
- Widgets render their rows ONLY inside Claude/ChatGPT — the MCP Apps
  host supplies their data. Loaded standalone in a browser they show a
  blank frame. Record inside the client, never standalone, and do not
  present a standalone blank frame as a failure.
- If a tool abstains or a queue job is still running (e.g. supplier
  search with no seeded documents, CSV import status "pending"), show
  the honest answer on screen — it is correct behaviour, not a
  failure. Do not re-take to hide it.
- Keep the browser chrome visible (it proves the real staging URLs);
  nothing staged or faked.
- Screenshots `claude.png` / `chatgpt.png` for step 21 go in
  `step-21-capstone-mcp-app/` (≥3 different screens each). Steps
  00–20 have no screenshots and their servers/DBs are down or
  deleted, so theirs are unobtainable — do NOT fabricate them.
