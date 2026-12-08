// PurchaseOrderCard widget ← get_purchase_order (Step 21, M4).
//
// One order on one screen: header (number, supplier, status, total),
// lines with ordered/received quantities, and the actions its status
// allows. Role-gating is enforced server-side by the tools — the
// widget only HIDES manager-only actions when it knows the caller
// is staff (list_my_companies, single company). When the role is
// unknown the buttons stay visible and the server refuses staff with
// a clear error, which the widget shows. Approve and cancel need a
// confirmation form: the first call returns an input_required
// elicitation, which the host shows in chat — the widget then tells
// the user where to confirm, and refreshes from the tool result
// when the action completes.

import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Table } from "../library";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
  type WidgetConnection,
} from "../shared/runtime";
import {
  asMoney,
  asNumber,
  type GetPurchaseOrderResult,
  type ListMyCompaniesResult,
  type PurchaseOrder,
} from "../shared/types";
import "../shared/styles.css";

function statusTone(status: string): string {
  if (status === "cancelled") return "badge-out";
  if (status === "pending_approval") return "badge-low";
  if (status === "draft") return "badge";
  return "badge-ok";
}

function shortDate(value: string | null): string {
  if (!value) return "—";
  return value.slice(0, 10);
}

function PurchaseOrderCard() {
  const [po, setPo] = useState<PurchaseOrder | null>(null);
  const [isManager, setIsManager] = useState<boolean | null>(null);
  const [conn, setConn] = useState<WidgetConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, number>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    connectWidget("PurchaseOrderCard", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The purchase order could not be loaded.");
          setPo(null);
          setLoaded(true);
          return;
        }
        const parsed = resultData(result) as GetPurchaseOrderResult | null;
        if (!parsed || typeof parsed.purchaseOrder !== "object" || parsed.purchaseOrder === null) {
          setError("The purchase order could not be loaded — the text answer is above.");
          setPo(null);
          setLoaded(true);
          return;
        }
        setError(null);
        setPo(parsed.purchaseOrder);
        const r: Record<string, number> = {};
        for (const line of parsed.purchaseOrder.lines) {
          r[line.id] = Math.max(
            0,
            asNumber(line.quantity) - asNumber(line.receivedQty),
          );
        }
        setReceipts(r);
        setLoaded(true);
      },
    })
      .then((c) => {
        if (!cancelled) setConn(c);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "The purchase order card could not start.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The caller's role, for hiding manager-only actions. Definitive
  // only when the caller belongs to exactly one company; with more
  // than one, the card's company is not in the result, so the role
  // stays unknown and the server enforces it instead.
  useEffect(() => {
    if (!loaded || !conn?.app || isManager !== null) return;
    let cancelled = false;
    callTool(conn.app, "list_my_companies", {})
      .then((result) => {
        if (cancelled) return;
        const parsed = resultData(result) as ListMyCompaniesResult | null;
        if (parsed && parsed.companies.length === 1) {
          setIsManager(parsed.companies[0].role === "admin");
        }
      })
      .catch(() => {
        // Role unknown — the buttons stay, the server enforces.
      });
    return () => {
      cancelled = true;
    };
  }, [loaded, conn, isManager]);

  function applyActionResult(result: ToolResultLike, action: string) {
    const parsed = resultData(result) as GetPurchaseOrderResult | null;
    if (parsed && typeof parsed.purchaseOrder === "object" && parsed.purchaseOrder !== null) {
      setPo(parsed.purchaseOrder);
      setError(null);
      setNotice(null);
      return;
    }
    const text = resultText(result);
    if (result.isError) {
      setError(text || `Could not ${action} — the server refused it.`);
      return;
    }
    if (/confirm/i.test(text)) {
      // Approve / cancel mint a confirmation form, which the host
      // shows in chat — the widget cannot type the word for the user.
      setNotice(
        `This action needs confirmation — the form should appear in chat. ` +
          `Type the PO number there to confirm, then ask in chat to show the order again.`,
      );
      setError(null);
      return;
    }
    setError(text || `Could not ${action} — no updated order was returned.`);
  }

  async function runAction(action: string, tool: string, args: Record<string, unknown>) {
    if (!conn?.app || !po || busy) return;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const result = await callTool(conn.app, tool, args);
      applyActionResult(result, action);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : `Could not ${action}.`);
    } finally {
      setBusy(null);
    }
  }

  const remainingLines = useMemo(
    () =>
      (po?.lines ?? []).filter(
        (line) => asNumber(line.quantity) - asNumber(line.receivedQty) > 0,
      ),
    [po],
  );

  const canReceive = po !== null && (po.status === "sent" || po.status === "confirmed");
  const managerOnly = isManager === false;

  return (
    <div className="widget">
      <h1>Purchase order{po ? ` ${po.poNumber}` : ""}</h1>
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted">{notice}</p>}
      {!loaded && !error && <p className="muted">Waiting for the purchase order…</p>}
      {po && (
        <>
          <p>
            <span className={`badge ${statusTone(po.status)}`}>{po.status}</span>{" "}
            <span className="muted">
              from {po.supplierName ?? "unknown supplier"} · total {asMoney(po.total)}
            </span>
          </p>
          <p className="muted">
            Created {shortDate(po.createdAt)}
            {po.approvedBy ? ` · approved by ${po.approvedBy} ${shortDate(po.approvedAt)}` : ""}
            {po.sentAt ? ` · sent ${shortDate(po.sentAt)}` : ""}
            {po.receivedAt ? ` · received ${shortDate(po.receivedAt)}` : ""}
          </p>
          {po.notes && <p>{po.notes}</p>}
          <Table
            columns={[
              { key: "productName", label: "Product" },
              { key: "productSku", label: "SKU" },
              { key: "quantity", label: "Ordered", numeric: true },
              { key: "receivedQty", label: "Received", numeric: true },
              { key: "unitCost", label: "Unit cost", numeric: true },
              { key: "lineTotal", label: "Line total", numeric: true },
            ]}
            rows={po.lines.map((line) => ({
              productName: line.productName,
              productSku: line.productSku,
              quantity: asNumber(line.quantity),
              receivedQty: asNumber(line.receivedQty),
              unitCost: asNumber(line.unitCost),
              lineTotal: asNumber(line.lineTotal),
            }))}
            format={(key, value) =>
              key === "unitCost" || key === "lineTotal" ? asMoney(value) : String(value ?? "")
            }
            emptyText="This order has no lines."
            caption={`${po.lines.length} line(s), total ${asMoney(po.total)}.`}
          />

          {po.status === "draft" && (
            <div>
              <button
                disabled={busy !== null}
                onClick={() => runAction("submit", "submit_po_for_approval", { poId: po.id })}
              >
                {busy === "submit" ? "Submitting…" : "Submit for approval"}
              </button>
              {!managerOnly && (
                <button
                  className="secondary"
                  disabled={busy !== null}
                  onClick={() => runAction("cancel", "cancel_purchase_order", { poId: po.id })}
                >
                  {busy === "cancel" ? "Cancelling…" : "Cancel order"}
                </button>
              )}
            </div>
          )}
          {po.status === "pending_approval" && (
            <div>
              {!managerOnly && (
                <button
                  disabled={busy !== null}
                  onClick={() => runAction("approve", "approve_purchase_order", { poId: po.id })}
                >
                  {busy === "approve" ? "Approving…" : "Approve"}
                </button>
              )}
              {!managerOnly && (
                <button
                  className="secondary"
                  disabled={busy !== null}
                  onClick={() => runAction("cancel", "cancel_purchase_order", { poId: po.id })}
                >
                  {busy === "cancel" ? "Cancelling…" : "Cancel order"}
                </button>
              )}
              {managerOnly && (
                <p className="muted">
                  This order is waiting for a manager to approve it — you are staff, so ask a
                  company manager.
                </p>
              )}
            </div>
          )}
          {po.status === "approved" && (
            <div>
              {!managerOnly && (
                <button
                  disabled={busy !== null}
                  onClick={() => runAction("send", "send_purchase_order", { poId: po.id })}
                >
                  {busy === "send" ? "Sending…" : "Send to supplier"}
                </button>
              )}
              {!managerOnly && (
                <button
                  className="secondary"
                  disabled={busy !== null}
                  onClick={() => runAction("cancel", "cancel_purchase_order", { poId: po.id })}
                >
                  {busy === "cancel" ? "Cancelling…" : "Cancel order"}
                </button>
              )}
              {managerOnly && (
                <p className="muted">
                  This order is approved — a manager sends it to the supplier.
                </p>
              )}
            </div>
          )}
          {canReceive && (
            <div>
              <h2>Record a delivery</h2>
              {remainingLines.length === 0 && (
                <p className="muted">Every line is fully received.</p>
              )}
              {remainingLines.map((line) => (
                <div className="reorder-item" key={line.id}>
                  <span className="reorder-name">
                    {line.productName} ({line.productSku})
                  </span>
                  <p className="muted">
                    Received {asNumber(line.receivedQty)} of {asNumber(line.quantity)} ·{" "}
                    {asNumber(line.quantity) - asNumber(line.receivedQty)} remaining
                  </p>
                  <div className="reorder-inputs">
                    <div>
                      <label htmlFor={`recv-${line.id}`}>Arrived now</label>
                      <input
                        id={`recv-${line.id}`}
                        type="number"
                        min={0}
                        max={asNumber(line.quantity) - asNumber(line.receivedQty)}
                        step={1}
                        value={receipts[line.id] ?? 0}
                        onChange={(e) =>
                          setReceipts((prev) => ({
                            ...prev,
                            [line.id]: Math.max(
                              0,
                              Math.min(
                                asNumber(line.quantity) - asNumber(line.receivedQty),
                                Math.floor(Number(e.target.value) || 0),
                              ),
                            ),
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}
              {remainingLines.length > 0 && (
                <button
                  disabled={busy !== null}
                  onClick={() => {
                    const receiptsList = remainingLines
                      .filter((line) => (receipts[line.id] ?? 0) > 0)
                      .map((line) => ({ lineId: line.id, quantity: receipts[line.id] }));
                    if (receiptsList.length === 0) {
                      setError("Enter how many units arrived for at least one line.");
                      return;
                    }
                    runAction("record delivery", "receive_purchase_order", {
                      poId: po.id,
                      receipts: receiptsList,
                    });
                  }}
                >
                  {busy === "record delivery" ? "Recording…" : "Record delivery"}
                </button>
              )}
              {!managerOnly && (
                <button
                  className="secondary"
                  disabled={busy !== null}
                  onClick={() => runAction("cancel", "cancel_purchase_order", { poId: po.id })}
                >
                  {busy === "cancel" ? "Cancelling…" : "Cancel order"}
                </button>
              )}
            </div>
          )}
          {(po.status === "received" || po.status === "closed") && (
            <p className="muted">This order is {po.status} — no further actions.</p>
          )}
          {po.status === "cancelled" && (
            <p className="muted">This order was cancelled.</p>
          )}
          {managerOnly && po.status !== "pending_approval" && po.status !== "approved" && (
            <p className="muted">
              You are staff in your company — approve, send and cancel need a manager. You can
              submit a draft for approval and record deliveries.
            </p>
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PurchaseOrderCard />);
