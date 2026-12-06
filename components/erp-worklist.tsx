import { TrailEnd } from "@/components/top-crumb";
import type { LucideIcon } from "lucide-react";

/**
 * The parts a worklist screen is made of — receiving goods, sending them out.
 *
 * Both screens ask the same question of opposite sides of the business: what
 * is still owed, what does it add up to, and what has already happened. They
 * had drifted into two different answers — one stacked every open order's
 * full form down the page, the other led with invoices — so they are built
 * from the same pieces here and differ only in vocabulary.
 *
 * Shared with the order screen's .erp-card, deliberately: a list and a
 * document should not look like two products.
 */

/**
 * Where this screen sits, and every step of the way back.
 *
 * The eyebrow it replaces named the section — "PURCHASES" — which says which
 * corner of the app you are in and nothing about how to leave it. A crumb
 * that links is the difference between a label and a way out, and it is what
 * lets a document open in the page you were already on rather than in a tab
 * you have to remember to close.
 *
 * Three kinds of step, because a trail has three kinds of place. The last is
 * where you are. One with an href is a page you can go to. One without is a
 * grouping that has no page of its own — "Financial reports" is a heading in
 * the nav, not a route — and it is drawn quietly rather than linked to a
 * sibling that happens to sit near it. Pointing a parent crumb at a page
 * beside it is how Balance sheet came to claim it lived under General ledger.
 */
export function ErpCrumbs({ steps }: { steps: { label: string; href?: string }[] }) {
  // Drawn once in the top bar since 2026-12-06 (components/top-crumb.tsx): hand over the list and the page.
  const last = steps[steps.length - 1];
  const parent = [...steps.slice(0, -1)].reverse().find((s) => s.href)?.href;
  return last ? <TrailEnd parent={parent} steps={[{ label: last.label }]} /> : null;
}

/** Back to the document that sent you here. */
export function ErpBackCrumb({
  listHref, listLabel, doc, here,
}: {
  listHref: string;
  listLabel: string;
  /** The order, bill or invoice this page was opened from. */
  doc?: { id: string; docNo: string } | null;
  here: string;
}) {
  void listLabel;
  // The top bar draws it (components/top-crumb.tsx): the list, the document it came from, this page.
  return <TrailEnd parent={listHref} steps={[...(doc ? [{ label: doc.docNo, href: `/documents/${doc.id}` }] : []), { label: here }]} />;
}

export function ErpPageHead({
  title, lead, action,
}: {
  /** Kept for the callers; the top bar's trail names the section now. */
  eyebrow: string;
  title: string;
  lead: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="erp-pagehead">
      <div>
        {/* The section is in the top bar's trail now (components/top-crumb.tsx). */}
        <h1>{title}</h1>
        <span className="erp-pagehead-lead">{lead}</span>
      </div>
      {action && <div className="erp-pagehead-actions">{action}</div>}
    </header>
  );
}

export function ErpSection({
  title, count, lead, action, children, foot,
}: {
  title: string;
  /** Shown as a pill beside the title. Omitted rather than drawn as zero. */
  count?: number;
  lead?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  foot?: React.ReactNode;
}) {
  return (
    <section className="erp-card">
      <div className="erp-card-head erp-section-head">
        <div>
          <h2>
            {title}
            {count !== undefined && count > 0 && <span className="erp-count">{count}</span>}
          </h2>
          {lead && <span className="erp-section-lead">{lead}</span>}
        </div>
        {action}
      </div>
      <div className="erp-card-body">{children}</div>
      {foot && <div className="erp-card-foot">{foot}</div>}
    </section>
  );
}

export type Summary = {
  icon: LucideIcon;
  label: string;
  value: string;
  note: string;
  /** "warn" for a figure somebody has to act on. */
  tone?: "warn";
};

/**
 * Three figures across a card. Not period-filtered, and deliberately: two of
 * these are balances that have to agree with a ledger account to the kyat, and
 * a balance cut to "last 30 days" is not that account any more. The one figure
 * that could take a period says the count it covers instead.
 */
export function ErpSummary({ stats }: { stats: Summary[] }) {
  return (
    <div className="erp-summary">
      {stats.map((s) => {
        const Icon = s.icon;
        return (
          <div key={s.label} className={`erp-summary-item${s.tone ? " " + s.tone : ""}`}>
            <span className="erp-summary-icon" aria-hidden="true"><Icon size={18} /></span>
            <div>
              <span className="erp-summary-label">{s.label}</span>
              <strong className="erp-summary-value">{s.value}</strong>
              <span className="erp-summary-note">{s.note}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
