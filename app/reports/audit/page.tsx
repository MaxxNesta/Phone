import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { auditTrail, auditWatch, AUDIT_KINDS, type AuditKind } from "@/lib/audit";
import { dateWindow, type DateRange } from "@/lib/date-range";
import { HelpHint } from "@/components/help-hint";
import { InvoicePeriod } from "@/components/invoice-overview";
import { AuditTrailView } from "@/components/audit-trail";

export const metadata = { title: "Audit trail" };

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Reports › Audit trail (0253; preview approved 2026-12-06): who did what and
 * when — documents posted, voided and corrected; every change to customers,
 * suppliers, products and prices, accounts, users and settings, field by
 * field; every sign-in, failure and lockout. Administrators only: it shows
 * every branch, every person and where they signed in from.
 */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission("users.manage");
  const sp = await searchParams;
  // Opens on the last 7 days; "Any date" is written as dp=all so it is not taken for "nothing chosen yet".
  const dates: DateRange = { preset: (sp.dp === "all" ? "" : sp.dp ?? "7d") as DateRange["preset"], from: sp.dfrom ?? "", to: sp.dto ?? "" };
  const w = dateWindow(dates);
  const kind: AuditKind | "" = (AUDIT_KINDS as string[]).includes(sp.kind ?? "") ? (sp.kind as AuditKind) : "";
  const who = /^[0-9a-f-]{36}$/.test(sp.who ?? "") ? sp.who! : "";
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const filter = {
    from: w && Number.isFinite(w[0]) ? iso(w[0]) : null,
    to: w && Number.isFinite(w[1]) ? iso(w[1]) : null,
    kind, who, q: (sp.q ?? "").slice(0, 80),
  };

  const [trail, watch, users] = await Promise.all([
    auditTrail(user.companyId, filter, page),
    auditWatch(user.companyId, filter),
    sql`select id, name from app_user where company_id = ${user.companyId} order by is_active desc, name`,
  ]);
  const label = { "": "Any date", today: "Today", yesterday: "Yesterday", "7d": "Last 7 days", "30d": "Last 30 days", month: "This month",
    lastmonth: "Last month", year: "This year", lastyear: "Last year", custom: "Custom range" }[dates.preset] ?? "Period";

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <h1>Audit trail</h1>
          <HelpHint>
            Everything that happened, who did it and when. Rows can only be added: nobody, not even an administrator, can change or
            delete them. Records from before this page existed say who posted them only where that was kept.
          </HelpHint>
        </div>
        <span className="iv-head-acts">
          <InvoicePeriod label="When" value={dates} anyAs="all" />
        </span>
      </div>

      <AuditTrailView
        period={label}
        cards={trail.cards}
        events={trail.events}
        byKind={trail.byKind}
        total={trail.total}
        more={trail.more}
        page={page}
        kind={kind}
        who={who}
        q={filter.q}
        users={users.map((u) => ({ id: u.id as string, name: u.name as string }))}
        people={trail.people}
        watch={watch}
      />
    </>
  );
}
