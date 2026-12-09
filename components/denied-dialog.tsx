"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Lock, PackagePlus } from "lucide-react";

/** Raised by useNotice when an action is refused for want of a permission. */
export const DENIED_EVENT = "erp:denied";

/** What a permission is called, in words a person reads. */
const WHAT: Record<string, string> = {
  "pos.sell": "the counter sale", "sales.view": "sales", "sales.post": "posting sales",
  "sales.return": "returns and credit notes", "documents.void": "voiding and correcting documents",
  "discount.unlimited": "discounts above the limit", "cost.view": "costs and margins",
  "purchase.view": "purchases", "purchase.post": "posting purchases",
  "inventory.view": "inventory", "inventory.manage": "receiving, transferring and adjusting stock", "inventory.count": "counting stock",
  "partners.manage": "customers and suppliers", "items.manage": "products",
  "accounting.view": "accounting", "accounting.post": "posting to the books", "reports.view": "reports",
  "settings.manage": "settings", "users.manage": "users", "receipts.manage": "receipt templates",
};
/** The add-ons, by the key a refusal carries: "(add-on product_photos)". */
const ADDON: Record<string, string> = {
  product_photos: "Product photos", landed_cost: "Landed cost",
  hr: "HR & Payroll", management: "Management Reports", ai_assistant: "AI assistant", crm: "CRM",
};
/** Package features, by the key a refusal carries: "(package stock_views)", and the lowest package with them. */
const PACKAGE: Record<string, [string, "Standard" | "Advanced"]> = {
  stock_views: ["Grouped and Matrix stock views", "Standard"],
  financial_statements: ["Financial statements", "Standard"],
  ar_ap_aging: ["AR and AP aging reports", "Standard"],
  inventory_aging: ["Inventory aging reports", "Standard"],
  sales_report: ["Detailed sales reports", "Standard"],
  price_history: ["Price history reports", "Advanced"],
  supply_chain: ["Supply chain reports", "Advanced"],
  financial_ratios: ["Financial ratios", "Advanced"],
  supplier_performance: ["Supplier performance scores", "Advanced"],
  replenishment: ["Replenishment planning", "Advanced"],
  equity: ["Equity pages", "Standard"],
  fixed_assets: ["Fixed asset pages", "Standard"],
  logistics: ["Logistics pages", "Standard"],
};
const packageLine = (key: string) => {
  const [name, from] = PACKAGE[key] ?? ["These", "Standard"];
  return `${name} come with the ${from === "Advanced" ? "Advanced package" : "Standard and Advanced packages"}.`;
};
const nameOf = (perm: string | null) => (perm && WHAT[perm]) || (perm?.startsWith("hr.") ? "HR & Payroll" : "this");

function Dialog() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const ref = useRef<HTMLDialogElement>(null);
  const [perm, setPerm] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [addon, setAddon] = useState<string | null>(null);

  // A page refused at the door arrives here with ?denied=<permission>, or
  // ?denied=package:<feature> / addon:<module> when the package lacks it (middleware).
  useEffect(() => {
    const d = params.get("denied");
    if (!d) return;
    if (d.startsWith("package:")) { setAddon(`pkg:${d.slice(8)}`); setPerm(null); }
    else if (d.startsWith("addon:")) { setAddon(d.slice(6)); setPerm(null); }
    else setPerm(d);
    setDetail(null);
  }, [params]);

  // An action refused on the server says so in its error.
  useEffect(() => {
    const on = (e: Event) => {
      const msg = (e as CustomEvent<string>).detail;
      const pk = /\(package ([a-z_]+)\)/.exec(msg)?.[1] ?? null;
      const a = pk ? `pkg:${pk}` : /\(add-on ([a-z_]+)\)/.exec(msg)?.[1] ?? null;
      setAddon(a);
      setPerm(a ? null : /\(([a-z.]+)\)/.exec(msg)?.[1] ?? null);
      setDetail(a ? null : msg);
    };
    window.addEventListener(DENIED_EVENT, on);
    return () => window.removeEventListener(DENIED_EVENT, on);
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if ((perm || detail || addon) && !d.open) d.showModal();
  }, [perm, detail, addon]);

  const close = () => {
    ref.current?.close();
    setPerm(null); setDetail(null); setAddon(null);
    if (params.get("denied")) {
      const next = new URLSearchParams(params.toString());
      next.delete("denied");
      router.replace(next.size ? `${path}?${next}` : path, { scroll: false });
    }
  };

  return (
    <dialog ref={ref} className="denied" onCancel={(e) => { e.preventDefault(); close(); }}
            onClick={(e) => { if (e.target === ref.current) close(); }} aria-labelledby="denied-title">
      <div className="denied-panel">
        {addon ? (
          <>
            <span className="denied-icon"><PackagePlus size={22} aria-hidden="true" /></span>
            <h2 id="denied-title">Not in your package</h2>
            <p>{addon.startsWith("pkg:")
              ? packageLine(addon.slice(4))
              : `${ADDON[addon] ?? "This"} is an add-on. Add it to the package to use it.`}</p>
            <div className="denied-actions">
              <button type="button" className="btn ghost" onClick={close}>Not now</button>
              <Link className="btn primary" href="/settings/plan?tab=package" onClick={close} autoFocus>See the package</Link>
            </div>
          </>
        ) : (
          <>
            <span className="denied-icon"><Lock size={22} aria-hidden="true" /></span>
            <h2 id="denied-title">You don’t have access</h2>
            <p>
              Your role doesn’t include {nameOf(perm)}. Ask an administrator if you need it.
            </p>
            {detail && <p className="denied-detail">{detail}</p>}
            <button type="button" className="btn primary" onClick={close} autoFocus>OK</button>
          </>
        )}
      </div>
    </dialog>
  );
}

/** One per page, in the layout: shows itself when a page or an action is refused. */
export function DeniedDialog() {
  return <Suspense fallback={null}><Dialog /></Suspense>;
}
