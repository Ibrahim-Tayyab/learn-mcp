import { beforeAll, describe, expect, it } from "vitest";
import {
  callTool,
  discover,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { RATE_LIMIT_PER_MINUTE } from "../src/user-state";

// Step 21 (M7) — the 20-writes-per-minute gate (R10, SECURITY.md §11).
//
// The step-16 test did not survive the M1 clean base; this is its
// re-addition for the inventory tools. clear_po_draft is the probe:
// it is a write tool (so the gate runs first), it touches only the
// caller's UserState object (no Neon, no ids to invent), and it always
// succeeds when the gate passes — so exactly 20 of 21 parallel calls
// succeed and 1 is denied. Runs with and without a real database.

let discovery: Discovery;
let rpcId = 100;
const rpc = () => rpcId++;

describe("per-user rate limit", () => {
  beforeAll(async () => {
    discovery = await discover();
  });

  it(`allows ${RATE_LIMIT_PER_MINUTE} write calls, then refuses the next with retry-after`, async () => {
    // A fresh user, so the counter starts at 0. Twenty-one truly
    // simultaneous clear_po_draft calls: the UserState object serializes
    // them, so exactly 20 succeed and 1 is denied. (If the test
    // runtime runs the calls sequentially instead, the count is the
    // same — the atomicity proof is the DO's single-call
    // check-and-increment, which the platform serializes.)
    const bob = await signUp("bob-ratelimit@example.com", "Bob Ratelimit");
    const bobToken = await mintToken(discovery, bob.id);
    const results = await Promise.all(
      Array.from({ length: RATE_LIMIT_PER_MINUTE + 1 }, (_, i) =>
        callTool("clear_po_draft", {}, rpc(), bobToken).then(toolResult),
      ),
    );
    const ok = results.filter((r) => r.isError === undefined);
    const denied = results.filter((r) => r.isError === true);
    expect(ok).toHaveLength(RATE_LIMIT_PER_MINUTE);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.content?.[0]?.text).toContain("Rate limit exceeded");
    expect(denied[0]?.content?.[0]?.text).toContain("Try again in");
    // A different user still has their full budget.
    const carol = await signUp(
      "carol-ratelimit@example.com",
      "Carol Ratelimit",
    );
    const carolToken = await mintToken(discovery, carol.id);
    const carolClear = toolResult(
      await callTool("clear_po_draft", {}, rpc(), carolToken),
    );
    expect(carolClear.isError).toBeUndefined();
  });
});
