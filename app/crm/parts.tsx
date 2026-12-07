import Link from "next/link";
import { Phone, MessageCircle, MessageSquare, MapPin, NotebookPen, FileText, CreditCard, Undo2, CalendarCheck, Banknote } from "lucide-react";
import type { Facts, Tl } from "@/lib/crm";
import { short, money, ago } from "./shared";

/** The five facts above every customer in the space: what they owe, how late, buying, contact, promises. */
export function FactsRow({ f, rate }: { f: Facts; rate: number | null }) {
  const over = f.credit_limit !== null && f.credit_limit > 0 && f.owes > f.credit_limit;
  const trend = f.bought_prev_90 > 0 ? Math.round(((f.bought_90 - f.bought_prev_90) / f.bought_prev_90) * 100) : null;
  return (
    <div className="crx-facts">
      <div><small>Owes</small><b>{short(f.owes)}</b>
        <span className={over ? "bad" : ""}>{rate ? `≈ $${short(f.owes / rate)}` : ""}{f.credit_limit ? `${rate ? " · " : ""}${over ? "over limit" : "limit"} ${short(f.credit_limit)}` : rate ? "" : `${f.terms ?? 30}-day terms`}</span></div>
      <div><small>Overdue</small><b className={f.overdue > 0.5 ? "bad" : ""}>{f.overdue > 0.5 ? short(f.overdue) : "—"}</b><span>{f.oldest ? `oldest ${f.oldest} days` : "nothing late"}</span></div>
      <div><small>Last bought</small><b>{ago(f.last_bought)}</b>
        <span>{trend !== null ? <><i className={`crx-d ${trend > 0 ? "up" : trend < 0 ? "down" : "flat"}`}>{trend > 0 ? "+" : trend < 0 ? "−" : ""}{Math.abs(trend)}%</i> vs 3 months before</> : `${short(f.bought_90)} in 90 days`}</span></div>
      <div><small>Last contact</small><b>{ago(f.last_contact)}</b><span>{f.owner ?? "No owner yet"}</span></div>
      <div><small>Promises</small><b>{f.kept + f.broken ? `${f.kept}/${f.kept + f.broken}` : "—"}</b><span className={f.broken >= 2 ? "bad" : ""}>{f.kept + f.broken ? `kept · ${f.broken} broken` : "none yet"}</span></div>
    </div>
  );
}

const ICON: Record<string, React.ComponentType<{ size?: number }>> = {
  call: Phone, viber: MessageCircle, messenger: MessageSquare, visit: MapPin, note: NotebookPen,
  sales_invoice: FileText, customer_receipt: CreditCard, sales_return: Undo2, credit_note: Undo2, promise: CalendarCheck, money: Banknote,
};
const CONTACT = ["call", "viber", "messenger", "visit", "note"];
const TITLE: Record<string, string> = { sales_invoice: "Sales invoice", customer_receipt: "Payment received", sales_return: "Customer return", credit_note: "Credit note" };

/** A customer's story, newest first. ERP documents link to themselves. */
export function TimelineList({ rows, title, compact }: { rows: Tl[]; title: string; compact?: boolean }) {
  return (
    <section className="crx-tl">
      <span className="crx-lab">{title}</span>
      {rows.length === 0 && <p className="crx-empty">Nothing yet.</p>}
      <ol>
        {rows.map((r, i) => {
          const I = ICON[r.kind] ?? NotebookPen;
          const doc = TITLE[r.kind];
          return (
            <li key={i}>
              <span className={`crx-tl-ic${CONTACT.includes(r.kind) ? " ct" : r.tone ? ` ${r.tone}` : ""}`}><I size={15} /></span>
              <div>
                <b>{doc ? `${doc} ${r.title}` : r.title}</b>
                {r.sub && !compact && <p>{r.sub}</p>}
                {r.sub && compact && CONTACT.includes(r.kind) && <p>{r.sub}</p>}
                <small>{new Date(r.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}{r.who ? ` · ${r.who}` : doc ? " · from the ERP" : ""}</small>
              </div>
              {r.amount !== null && (r.doc_id && doc
                ? <Link href={`/documents/${r.doc_id}`} className={`crx-tl-amt${r.kind === "customer_receipt" ? " ok" : ""}`}>{r.kind === "customer_receipt" || r.kind === "sales_return" || r.kind === "credit_note" ? "−" : ""}{money(r.amount)}</Link>
                : <span className="crx-tl-amt">{money(r.amount)}</span>)}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
