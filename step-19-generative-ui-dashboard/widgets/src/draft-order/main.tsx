// DraftOrder widget ← view_draft (Step 19).
//
// The draft is a small row list — one line per product — so it gets
// the Table library, not a form (the form belongs to create_order;
// the draft is built with add_to_draft over several messages, then
// submitted with submit_draft). The draft carries product IDs only,
// no names or prices, so the table shows IDs honestly rather than
// inventing names. Read-only: it never edits the draft.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Table } from "../library";
import {
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
} from "../shared/runtime";
import type { DraftOrderResult } from "../shared/types";
import "../shared/styles.css";

function DraftOrder() {
  const [data, setData] = useState<DraftOrderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("DraftOrder", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The draft could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as DraftOrderResult | null;
        if (!parsed || !Array.isArray(parsed.items)) {
          setError("The draft could not be loaded — the text answer is above.");
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
    }).catch((e: unknown) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : "The draft view could not start.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="widget">
      <h1>Draft order</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for the draft…</p>}
      {data && (
        <>
          <p className="muted">
            {data.customerId
              ? `For customer ${data.customerId} · ${data.lineCount} line(s)`
              : "No customer set yet · add lines with add_to_draft."}
          </p>
          <Table
            columns={[
              { key: "productId", label: "Product" },
              { key: "quantity", label: "Quantity", numeric: true },
            ]}
            rows={data.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
            }))}
            emptyText="The draft is empty — add a product with add_to_draft."
            caption={data.summary}
          />
          {data.items.length > 0 && (
            <p className="caption">
              Ask in chat to submit this draft as a real order, or to clear it and start over.
            </p>
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<DraftOrder />);
