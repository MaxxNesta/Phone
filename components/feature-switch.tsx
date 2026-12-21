"use client";

import { useActionState, type ReactNode } from "react";
import { useNotice } from "@/components/toast";
import type { ActionResult } from "@/lib/actions";

type Result = ActionResult | null;

/** A shop's own on/off switch for one feature, as a card: what it is, its state, one button. */
export function FeatureSwitch({ on, action, title, children }: {
  on: boolean; action: (prev: Result, fd: FormData) => Promise<Result>; title: string; children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state, { ok: "Saved." });
  return (
    <form action={formAction} className="card" style={{ marginBottom: "var(--s3)" }}>
      <div className="card-body" style={{ display: "flex", alignItems: "center", gap: "var(--s3)", flexWrap: "wrap" }}>
        <input type="hidden" name="on" value={on ? "0" : "1"} />
        <div style={{ flex: "1 1 320px" }}>
          <strong>{title}</strong>{" "}
          <span className={`pill ${on ? "ok" : "neutral"}`}>{on ? "On" : "Off"}</span>
          <div className="subline">{children}</div>
        </div>
        <button type="submit" className={on ? "ghost" : undefined} disabled={pending}>
          {pending ? "Saving…" : on ? "Turn off" : "Turn on"}
        </button>
      </div>
    </form>
  );
}
