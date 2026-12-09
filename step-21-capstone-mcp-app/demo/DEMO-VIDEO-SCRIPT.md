# Demo video script — Stockroom Inventory (Step 21 capstone)

> **Status: PLACEHOLDER VIDEO DONE — Dec 9, 2026.**
> `demo/demo-video-PLACEHOLDER.mp4` (1:40, 1280×720) now exists: an
> honest narrated slideshow of the real Dec 9 client-demo screenshots
> (title card → Beat 0 → Beat 1 → Beat 2 → Beat 3a → clearly-labelled
> STATUS CARD for Beat 3b, which has no screenshot → Beat 4 → KPI
> close → end card), narrated by the Roman Urdu placeholder track
> (generic synthetic voice "Helio", rehearsal only). It is NOT a live
> screen recording — the browser has no screen-recording tool — and
> nothing in it is presented as one; see `NOTES.md` ("Demo video
> (≤3 min)") for the full honest record. The finished video in Carlo's
> own voice is still the Dec 10 item: he records it and replaces the
> placeholder. Do NOT present the placeholder narration track, or this
> script, as a finished video. The English placeholder narration audio is
> `~/workspace/hackathon-mcp/step-21-placeholders/demo-narration-PLACEHOLDER.mp3`
> (generic synthetic voice — rehearsal only; Carlo records his own voice on
> Dec 10 and replaces it).
>
> What the demo must show (CLIENT.md §4, acceptance tests 1–4):
> stock check → low-stock reorder → PO approval → delivery recorded.
> All four beats were already proven live on Dec 7, 2026 (live verify 81/0,
> `~/workspace/hackathon-mcp/live-verify-step21-staging.log`): 3 products
> created, stock movements recorded, low/out-of-stock reported, PO
> PO-20261207-0001 drafted → submitted → approved → sent → received,
> chair stock 3 → 8 after receipt, Bob's company seeing nothing of Alice's.

## Setup before recording (2 minutes)

- Sign in to Claude (or ChatGPT) with the Stockroom Inventory connector
  already connected to staging. Use the client's own company (UrbanNest
  Furniture) with real showroom data — a few sofas, beds, dining sets —
  already in stock. Do not use the Dec 7 live-verify throwaway accounts
  (alice/bob Live21) for the real demo.
- Keep the chat to one thread so the whole story reads in order.
- No scripted answers: ask in plain words, exactly as the client would.

## The script (≤3:00)

### 0:00–0:20 — Open: the problem

> "This is UrbanNest Furniture — a small family furniture business. Until
> now the owner tracked stock in a paper register, in WhatsApp chats with
> the workshops, and in his head. This is Stockroom Inventory: the same
> questions, asked in a chat, answered from the real stock ledger."

On screen: the Claude/ChatGPT thread, connector connected.

### 0:20–0:50 — Beat 1: stock check (acceptance test 1)

Ask, in plain words: **"How many three-seater sofas do we have ready?"**

On screen: the answer with the number, plus the stock-table widget
(`ui://stockroom/stock-table`) showing the item, on-hand quantity and
reorder point. Point out: no register, no phone call — the number is
right there.

### 0:50–1:30 — Beat 2: what is running low (acceptance test 2)

Ask: **"What's running low, and what should I order?"**

On screen: the low-stock list with the reorder-form widget
(`ui://stockroom/reorder-form`) — each low item with a suggested
quantity. Say one line about why: the suggestion comes from the reorder
point and recent sales, not a guess.

### 1:30–2:20 — Beat 3: purchase order, approval, send (acceptance test 3)

Say: **"Add two three-seater sofas to my purchase-order draft, then
submit it as a real order."** Then: **"Approve the order and send it to
the workshop."**

On screen: the draft fills in, the order is submitted for approval, the
manager approves it (sealed confirmation), and it is sent. Show the
purchase-order card widget (`ui://stockroom/purchase-order-card`) with
the order status moving draft → pending approval → approved → sent.
One line: only the manager can approve — staff can check stock but
cannot approve an order or change a price (acceptance test 5, shown by
the approval step needing the manager).

### 2:20–2:50 — Beat 4: delivery recorded (acceptance test 4)

Say: **"Record the delivery: the two sofas arrived."**

On screen: the receipt is recorded and the stock number goes up. Show
the stock check again — the same question as beat 1, now with the
higher number. One line: stock is never typed in by hand; it is derived
from the movements ledger, so the number cannot drift from reality.

### 2:50–3:00 — Close

> "Stock check, reorder, approval, delivery — all in the chat, all from
> one ledger. That is Stockroom Inventory."

On screen: the KPI dashboard widget (`ui://stockroom/kpi-dashboard`) —
total SKUs, low-stock count, open orders — as the closing frame.

## Narration text (placeholder track — generic synthetic voice)

The placeholder narration track reads the beats above in plain speech
(about 400 words, about 2 minutes 45 seconds). It is a rehearsal track
only. Carlo records his own voice on Dec 10 and replaces it before
anything is submitted. The narration text is:

> "This is UrbanNest Furniture, a small family furniture business. Until
> now, the owner tracked stock in a paper register, in WhatsApp chats with
> the workshops, and in his head. This is Stockroom Inventory: the same
> questions, asked in a chat, answered from the real stock ledger. How many
> three-seater sofas do we have ready? The number is right there, with the
> stock table showing the item, how many are on hand, and the reorder
> point. No register, no phone call. What's running low, and what should I
> order? The low-stock list appears, with a suggested quantity for each
> item, based on the reorder point and recent sales, not a guess. Add two
> three-seater sofas to my purchase-order draft, then submit it as a real
> order. The draft fills in, the order is submitted for approval, the
> manager approves it, and it is sent to the workshop. Only the manager
> can approve. Staff can check stock, but they cannot approve an order or
> change a price. The delivery arrives. Record it, and the stock number
> goes up. Ask the same question as before, and the number is higher.
> Stock is never typed in by hand. It is worked out from the movements
> ledger, so the number cannot drift from reality. Stock check, reorder,
> approval, delivery. All in the chat, all from one ledger. That is
> Stockroom Inventory."
