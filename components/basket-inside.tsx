"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Package, X } from "lucide-react";
import { basketOnInvoice, bundleMoreAction } from "@/lib/basket-actions";
import { shortDate } from "@/lib/format";
import type { Inside } from "@/lib/gift-baskets";

const n0 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function Pic({ src }: { src: string | null }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <span className="gv-pic">{src ? <img src={src} alt="" loading="lazy" /> : <Package size={18} strokeWidth={1.5} aria-hidden="true" />}</span>;
}

/** What one basket holds, side by side in a wide window, with room to tick it onto the printed invoice. */
export function BasketInside({ name, inside, print, onPrint, onClose }: {
  name: string; inside: Inside[]; print?: boolean; onPrint?: (on: boolean) => void; onClose: () => void;
}) {
  const t = useTranslations("giftBaskets");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const packing = inside.filter((l) => l.isPacking);
  return (
    <dialog ref={ref} className="gb-inside gv" aria-labelledby="gb-inside-title" onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <div>
        <header><h2 id="gb-inside-title">{t("insideOne", { name })}</h2>
          <button type="button" className="gb-x" aria-label={t("close")} onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button></header>
        <ul>{inside.filter((l) => !l.isPacking).map((l) => (
          <li key={l.itemId}><Pic src={l.photo} />
            <span className="gv-name"><b>{l.name}</b><small>{l.expiry ? t("goodUntil", { day: shortDate(l.expiry) }) : ""}</small></span>
            <strong>{n0(l.qty)} <small>{l.unit}</small></strong></li>
        ))}</ul>
        {packing.length > 0 && <p className="gv-hint">{t("packedIn", { what: packing.map((l) => l.name).join(", ") })}</p>}
        <footer>
          {onPrint && <label className="gb-tick"><input type="checkbox" checked={!!print} onChange={(e) => onPrint(e.target.checked)} />{t("printList")}</label>}
          <button type="button" className="gv-go" onClick={() => ref.current?.close()}>{t("close")}</button>
        </footer>
      </div>
    </dialog>
  );
}

/** Under a basket on an invoice: what is in it and, when too few are ready, bundling the rest without leaving the invoice. */
export function BasketLine({ id, name, locationId, short, print, onPrint }: {
  id: string; name: string; locationId: string; short: number; print: boolean; onPrint: (on: boolean) => void;
}) {
  const t = useTranslations("giftBaskets");
  const router = useRouter();
  const [here, setHere] = useState<Awaited<ReturnType<typeof basketOnInvoice>>>(null);
  const [open, setOpen] = useState(false);
  const [says, setSays] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, start] = useTransition();
  const key = useRef("");
  const missing = Math.ceil(short);
  useEffect(() => {
    let live = true;
    basketOnInvoice(id, locationId).then((r) => { if (live) setHere(r); }, () => { if (live) setHere(null); });
    return () => { live = false; };
  }, [id, locationId, missing > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!here) return null;
  const qty = Math.min(missing, here.more ?? 0);
  const bundle = () => start(async () => {
    key.current ||= crypto.randomUUID();
    const r = await bundleMoreAction({ key: key.current, basketId: id, locationId, qty }).catch(() => ({ error: t("notSaved") }));
    // Answered, so the next press is a new one. Not answered: the same key, so it cannot bundle twice.
    if ("error" in r) { setSays({ text: r.error, bad: true }); if (r.error !== t("notSaved")) key.current = ""; return; }
    key.current = "";
    setSays({ text: t("bundled", { n: qty, no: r.ok?.no ?? "" }) });
    router.refresh();
  });
  return (
    <div className="gb-line">
      <button type="button" className="gb-open" onClick={() => setOpen(true)}>{t("showInside")}</button>
      {missing > 0 && here.more != null && (qty > 0
        ? <span className="gb-more">{t("canBundle", { n: qty, name })}<button type="button" disabled={busy} onClick={bundle}>{t("bundleMore", { n: qty })}</button></span>
        : here.first && <span>{t("cannotBundle", { name, first: here.first })}</span>)}
      {says && (says.bad || missing <= 0) && <span role="status" className={says.bad ? "bad" : undefined}>{says.text}</span>}
      {open && <BasketInside name={name} inside={here.inside} print={print} onPrint={onPrint} onClose={() => setOpen(false)} />}
    </div>
  );
}
