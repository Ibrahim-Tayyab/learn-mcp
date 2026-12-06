// PlanCard widget ← get_my_plan (Step 20).
//
// A plan IS a number (calls used this month) plus a name — so it gets
// the KPI card library component, with the plan name, the renewal date
// and the upgrade link as plain text underneath. The widget is
// read-only: it never starts a checkout (there is no such widget
// action — upgrade_plan returns a Checkout link through the tool
// itself), it only shows the caller's own company's plan and usage.
// The upgrade link is shown as a plain link when one is configured;
// when it is null (no Stripe account yet) the widget says the upgrade
// is not set up yet instead of pointing at a dead URL.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { KpiCard } from "../library";
import {
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
} from "../shared/runtime";
import type { GetMyPlanResult } from "../shared/types";
import "../shared/styles.css";

function PlanCardWidget() {
  const [data, setData] = useState<GetMyPlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("PlanCardWidget", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "Your plan could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as GetMyPlanResult | null;
        if (!parsed || typeof parsed.planId !== "string") {
          setError("Your plan could not be loaded — the text answer is above.");
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
    }).catch((e: unknown) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : "Your plan could not start.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const usagePercent =
    data && data.monthlyToolCalls > 0
      ? Math.round((data.usedThisMonth / data.monthlyToolCalls) * 100)
      : 0;

  return (
    <div className="widget">
      <h1>Your plan{data ? ` — ${data.planName}` : ""}</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for your plan…</p>}
      {data && (
        <>
          <div className="kpi-row">
            <KpiCard
              label="Calls used this month"
              value={String(data.usedThisMonth)}
              caption={`of ${data.monthlyToolCalls} on the ${data.planName} plan`}
              tone={usagePercent >= 90 ? "warn" : "default"}
            />
            <KpiCard
              label="Calls remaining"
              value={String(data.remaining)}
              caption={`Usage resets on ${data.renewalDate}`}
              tone={data.remaining === 0 ? "danger" : "ok"}
            />
            <KpiCard
              label="Usage"
              value={`${usagePercent}%`}
              caption={`in ${data.usageMonth}`}
              tone={usagePercent >= 90 ? "warn" : "default"}
            />
          </div>
          <p className="caption">
            {data.planStatus === "canceled"
              ? "Your plan was canceled — you are on the Free plan now. "
              : ""}
            {data.priceCents === 0
              ? "The Free plan costs $0."
              : `The ${data.planName} plan costs $${(data.priceCents / 100).toFixed(0)} per month.`}{" "}
            {data.upgradeUrl ? (
              <a href={data.upgradeUrl} target="_blank" rel="noreferrer">
                Upgrade your plan
              </a>
            ) : (
              "Upgrading is not set up yet — ask the workspace admin about a higher plan."
            )}
          </p>
          <p className="caption">{data.summary}</p>
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PlanCardWidget />);
