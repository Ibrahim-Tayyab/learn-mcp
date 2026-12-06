// Form — a submit shell for data entry (Step 19 library).
//
// Use it when the user needs to enter something: a new order, a
// filter, a confirmation. The fields are children (the wrapper owns
// their state); the shell owns only the title, the submit button and
// the error/success messages, so every form in the dashboard behaves
// the same way. Do NOT use it to show results — that is Table, Chart,
// KpiCard or Report.

import type { ReactNode } from "react";

export interface FormProps {
  title: string;
  children: ReactNode;
  submitLabel: string;
  submittingLabel?: string;
  submitting?: boolean;
  onSubmit: () => void;
  error?: string | null;
  success?: string | null;
}

export function Form({
  title,
  children,
  submitLabel,
  submittingLabel,
  submitting = false,
  onSubmit,
  error,
  success,
}: FormProps) {
  return (
    <div className="widget">
      <h1>{title}</h1>
      {children}
      <button onClick={onSubmit} disabled={submitting}>
        {submitting ? (submittingLabel ?? "Submitting…") : submitLabel}
      </button>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
    </div>
  );
}
