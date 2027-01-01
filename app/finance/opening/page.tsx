import { levelsAt } from "@/lib/price-levels";
import { shortDate, todayLocal } from "@/lib/format";
import Link from "next/link";
import { ArrowUpRight, Building2, CheckCircle2, ChevronLeft, FileText, FileX, Landmark, Package, Plus, Undo2 } from "lucide-react";
import { getFinanceData, getFormData, createOpeningBatch, undoOpening, addOpeningBalances } from "@/lib/actions";
import { getCompany, getOpeningBatch, getOpeningBranches, getOpeningDraft, getVariantAttributes } from "@/lib/queries";
import { currentUser } from "@/lib/auth";
import { money, sql } from "@/lib/db";
import { OpeningSetup } from "@/components/opening-setup";
import { HelpHint } from "@/components/help-hint";
import { serialTrackingOn, consignmentOn } from "@/lib/features";
import { ClearOpeningDraft, type OpeningFormPart } from "@/components/opening-draft-clear";
import { DeleteButton } from "@/components/confirm-delete";
import { hasModule } from "@/lib/plans";
import { openingAssets } from "@/lib/fa-opening";
import { allCategories } from "@/lib/tree";

/**
 * The cutover screen.
 *
 * Once a batch is posted this becomes a record of it rather than a form. A
 * company opens its books once, and a screen that still offers to do it
 * again is an invitation to double every balance on it.
 */
/** How to correct a posted opening: one card per kind of mistake; only the matching one applies. */
const FIXES: { icon: typeof FileText; wrong: string; fix: string; href: string; cta: string; stock?: true }[] = [
  // A note always names the invoice it reduces: chosen in the list below, not typed fresh.
  { icon: FileText, wrong: "A customer owes less than entered", fix: "Find their opening receivable in the list below and choose Credit note for the difference.",
    href: "#opening-documents", cta: "Choose the invoice" },
  { icon: FileText, wrong: "A supplier is owed less than entered", fix: "Find their opening payable in the list below and choose Debit note for the difference.",
    href: "#opening-documents", cta: "Choose the bill" },
  { icon: FileX, wrong: "A customer or supplier balance should not exist", fix: "Void that opening invoice on its own page, while nothing is paid against it.",
    href: "#opening-documents", cta: "See the documents" },
  { icon: Package, wrong: "Stock quantity or cost", fix: "Post a stock adjustment for the difference.",
    href: "/inventory/adjustments/new", cta: "New stock adjustment", stock: true },
  { icon: Landmark, wrong: "Cash, bank, capital or a loan", fix: "Post a journal voucher for the difference against Opening Balance Equity.",
    href: "/finance/journal", cta: "Journal vouchers" },
  { icon: Building2, wrong: "Fixed asset cost or depreciation", fix: "Post a journal voucher for the difference, then link it to the asset.",
    href: "/fixed-assets/reconcile", cta: "Journal reconciliation" },
];

type OpeningBranch = Awaited<ReturnType<typeof getOpeningBranches>>[number];

/** The branches and where each stands: pick one to open; a posted one can be viewed, not opened again (0285). */
function BranchChoice({ branches, current }: { branches: OpeningBranch[]; current?: string | null }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "0.75rem", marginBottom: "1rem" }}>
      {branches.map((b) => (
        <Link key={b.id} href={`/finance/opening?branch=${b.id}`} className="card"
              style={{ padding: "1rem 1.1rem", display: "flex", flexDirection: "column", gap: "0.35rem", outline: b.id === current ? "2px solid var(--blue)" : undefined, color: "inherit" }}>
          <strong>{b.name}</strong>
          <span className="ob-pills">
            <PartPill what="Stock" start={b.stock_start} draft={b.stock_draft} />
            <PartPill what="Balances" start={b.balances_start} draft={b.balances_draft} />
          </span>
          <span className="page-sub">{b.stock_start ?? b.balances_start ? `Starts ${shortDate(b.stock_start ?? b.balances_start)}`
            : b.draft_start && /^\d{4}-\d{2}-\d{2}$/.test(b.draft_start) ? `Starts ${shortDate(b.draft_start)} (draft)` : "Start date not set yet"}</span>
        </Link>
      ))}
    </div>
  );
}

function PartPill({ what, start, draft }: { what: string; start: string | null; draft: string | null }) {
  return start ? <span className="pill ok">{what} · Posted</span>
    : <span className="pill">{what} · {draft ? `Draft saved ${draft}` : "Not started"}</span>;
}

type Posted = NonNullable<Awaited<ReturnType<typeof getOpeningBatch>>>;
type Doc = { id: string; doc_no: string; doc_type: string; gross_total: string; reference: string | null; status: string;
  partner_name: string | null; reversal_id: string | null; reversal_no: string | null; added_on: string | null };
const standingOf = (p: Posted) => (p.documents as unknown as Doc[]).filter((d) => d.status !== "REVERSED");

/** What a part's draft holds, for its card: counted here, not posted anywhere. */
function draftSummary(d: unknown) {
  const o = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
  const rows = (k: string) => (Array.isArray(o[k]) ? o[k] as Record<string, unknown>[] : []);
  const num = (v: unknown) => Number(String(v ?? "").replace(/,/g, "")) || 0;
  const stock = rows("stock").filter((r) => r.itemId && num(r.qty) > 0);
  const phoneCost = (r: Record<string, unknown>) => (Array.isArray(r.phones) ? (r.phones as { serial?: string; cost?: string }[]) : [])
    .filter((ph) => String(ph.serial ?? "").trim()).reduce((s, ph) => s + (String(ph.cost ?? "").trim() ? num(ph.cost) : num(r.unitCost)), 0);
  const partner = (k: string) => rows(k).filter((r) => r.partnerId && num(r.amount));
  const signed = (r: Record<string, unknown>) => (r.advance ? -1 : 1) * num(r.amount);
  return {
    stockLines: stock.length,
    units: stock.reduce((s, r) => s + num(r.qty), 0),
    value: stock.reduce((s, r) => s + (Array.isArray(r.phones) && r.phones.length ? phoneCost(r) : num(r.qty) * num(r.unitCost)), 0),
    customers: partner("receivables"), suppliers: partner("payables"),
    ar: partner("receivables").reduce((s, r) => s + signed(r), 0), ap: partner("payables").reduce((s, r) => s + signed(r), 0),
    accounts: rows("others").filter((r) => r.accountId && (num(r.debit) || num(r.credit))).length,
    hundi: rows("hundi").filter((r) => r.partnerId && num(r.amount)).length
      + rows("nonTrade").filter((r) => r.partnerId && num(r.amount)).length,
  };
}

/** One part of a branch's opening, as a card: posted (with its figures), a saved draft, or not started. */
function PartCard({ part, href, posted, draft, start, serials }: {
  part: "STOCK" | "BALANCES"; href: string; posted: Posted | null; draft: { draft: unknown; savedAt: string } | null; start: string | null; serials?: boolean;
}) {
  const isStock = part === "STOCK";
  const Icon = isStock ? Package : Landmark;
  const d = draft ? draftSummary(draft.draft) : null;
  const standing = posted ? standingOf(posted) : [];
  const stock = posted?.stock as { lines: number; units: string; value: string } | undefined;
  return (
    <section className="ob-part" aria-labelledby={`ob-part-${part}`}>
      <div className="ob-part-head">
        <span className="ob-fix-icon"><Icon size={17} aria-hidden="true" /></span>
        <h3 id={`ob-part-${part}`}>{isStock ? "Stock opening" : "Balances opening"}</h3>
        {posted ? <span className="pill ok"><CheckCircle2 size={13} aria-hidden="true" /> Posted</span>
          : <span className="pill">{draft ? `Draft saved ${draft.savedAt}` : "Not started"}</span>}
      </div>
      <p>
        {isStock ? `Stock on hand at cost${serials ? ", each phone with its IMEI" : ""}.` : "Customers, suppliers, hundi agents, other receivables and payables, fixed assets, cash, bank and other accounts."}
        {" "}{posted ? `Figures as at ${shortDate(posted.batch.as_at)}; trading started ${shortDate(posted.batch.cutover_date)}.`
          : start ? `Starts ${shortDate(start)}, the same day as the other part.` : "Either part can go first; the second takes its start date."}
      </p>
      {posted && isStock && stock && (
        <dl className="ob-stats">
          <div><dt>Lines</dt><dd>{stock.lines.toLocaleString("en-US")}</dd></div>
          <div><dt>Units</dt><dd>{Number(stock.units).toLocaleString("en-US")}</dd></div>
          <div><dt>Value</dt><dd>{money(stock.value)}</dd></div>
        </dl>
      )}
      {posted && !isStock && (
        <dl className="ob-stats">
          <div><dt>Documents</dt><dd>{standing.length}</dd></div>
          <div><dt>Total</dt><dd>{money(standing.reduce((s, x) => s + Number(x.gross_total), 0))}</dd></div>
          {standing.some((x) => x.added_on) && <div><dt>Added later</dt><dd>{standing.filter((x) => x.added_on).length}</dd></div>}
        </dl>
      )}
      {!posted && d && isStock && (
        <ul className="ob-part-list">
          <li><span>{d.stockLines.toLocaleString("en-US")} lines · {d.units.toLocaleString("en-US")} units</span><span>{money(d.value)}</span></li>
        </ul>
      )}
      {!posted && d && !isStock && (
        <ul className="ob-part-list">
          <li className={d.customers.length ? "" : "none"}><span>Customers ({d.customers.length})</span><span>{d.customers.length ? money(d.ar) : "Not entered yet"}</span></li>
          <li className={d.suppliers.length ? "" : "none"}><span>Suppliers ({d.suppliers.length})</span><span>{d.suppliers.length ? money(d.ap) : "Not entered yet"}</span></li>
          <li className={d.accounts + d.hundi ? "" : "none"}><span>Cash, bank, hundi & others</span><span>{d.accounts + d.hundi ? `${d.accounts + d.hundi} lines` : "Not entered yet"}</span></li>
        </ul>
      )}
      <div className="ob-part-go">
        <Link href={href} className={posted ? "btn ghost" : "btn"}>
          {posted ? `View ${isStock ? "stock" : "balances"} opening` : draft ? `Continue ${isStock ? "stock" : "balances"}` : `Start ${isStock ? "stock" : "balances"}`}
        </Link>
      </div>
    </section>
  );
}

/** A posted opening, or one part of it: what it wrote, and how to correct it. */
function PostedOpening({ title, choice, posted, part, branchId, canAdd, base }: {
  title: string; choice: React.ReactNode; posted: Posted; part: "ALL" | "STOCK" | "BALANCES"; branchId: string | null; canAdd: boolean; base: string;
}) {
  const { batch } = posted;
  const documents = posted.documents as unknown as Doc[];
  // A voided opening document stays listed, marked, and out of the totals.
  const standing = standingOf(posted);
  const voided = documents.length - standing.length;
  const total = standing.reduce((s, d) => s + Number(d.gross_total), 0);
  const stock = posted.stock as { lines: number; units: string; value: string };
  const fixes = FIXES.filter((f) => part === "ALL" || (part === "STOCK") === Boolean(f.stock));
  const what = part === "STOCK" ? "stock opening" : part === "BALANCES" ? "balances opening" : "opening";
  const clear: OpeningFormPart[] = part === "ALL" ? ["ALL", "STOCK", "BALANCES", "ADD"] : part === "STOCK" ? ["STOCK"] : ["BALANCES", "ADD"];
  return (
    <>
      <ClearOpeningDraft branchId={branchId} parts={clear} />
      <div className="page-head">
        <h1>{title}</h1>
        <HelpHint>
          Balances as at the day before {batch.cutover_date}, the first day in this system.
        </HelpHint>
      </div>
      {choice}
      {part !== "ALL" && <Link href={base} className="ob-back"><ChevronLeft size={14} aria-hidden="true" /> Both parts of the opening</Link>}

      <div className="ob-hero">
        <div className="ob-hero-main">
          <span className="pill posted"><CheckCircle2 size={13} aria-hidden="true" /> Posted</span>
          <h2>{part === "STOCK" ? "Stock opening is in" : part === "BALANCES" ? "Balances opening is in" : "Opening balances are in"}</h2>
          <p>Figures as at {shortDate(batch.as_at)}. Trading in this system starts {shortDate(batch.cutover_date)}.</p>
        </div>
        <dl className="ob-stats">
          {part === "STOCK" ? (
            <>
              <div><dt>Lines</dt><dd>{stock.lines.toLocaleString("en-US")}</dd></div>
              <div><dt>Units</dt><dd>{Number(stock.units).toLocaleString("en-US")}</dd></div>
              <div><dt>Value</dt><dd>{money(stock.value)}</dd></div>
            </>
          ) : (
            <>
              <div><dt>Documents</dt><dd>{standing.length}{voided > 0 && <small className="ob-stat-note"> + {voided} voided</small>}</dd></div>
              <div><dt>Total</dt><dd>{money(total)}</dd></div>
            </>
          )}
          <div><dt>Start date</dt><dd>{shortDate(batch.cutover_date)}</dd></div>
        </dl>
      </div>

      <section className="ob-fix" aria-labelledby="ob-fix-title">
        <div className="ob-fix-head">
          <h2 id="ob-fix-title">Something wrong or missing?</h2>
          <p>
            Posted opening balances are never edited. Find the one case that matches and do only
            that; everything else stays as it is. Date every correction on or after {shortDate(batch.cutover_date)}.
          </p>
        </div>
        <div className="ob-fix-grid">
          {part !== "STOCK" && canAdd && (
            <div className="ob-fix-card add">
              <span className="ob-fix-icon"><Plus size={17} aria-hidden="true" /></span>
              <h3>A customer or supplier balance was left out</h3>
              <p>Add it to this opening, dated {shortDate(batch.as_at)} like the rest. Their balance, ledger and ageing change at once.</p>
              <Link href={`${base}${base.includes("?") ? "&" : "?"}part=add`} className="btn">Add balances</Link>
            </div>
          )}
          <div className="ob-fix-card lead">
            <span className="ob-fix-icon"><Undo2 size={17} aria-hidden="true" /></span>
            <h3>Several figures are wrong</h3>
            <p>Undo the {what} while nothing is recorded against it. The entries come back filled in to correct and post again.{part === "STOCK" ? " The balances opening stays." : part === "BALANCES" ? " The stock opening stays." : ""}</p>
            <DeleteButton action={undoOpening} className="btn ghost danger" label={`Undo ${what}`}
              pendingLabel="Undoing…" confirmLabel={`Undo ${what}`} failTitle={`The ${what} cannot be undone yet`}
              title={`Undo the ${what} as at ${batch.cutover_date}?`}
              detail={
                <ul className="confirm-list" style={{ textAlign: "left" }}>
                  <li>All {standing.length} standing documents are voided together and kept in the history{standing.some((d) => d.added_on) ? ", balances added later included" : ""}.</li>
                  <li>The opening screen returns with the entries filled in, to correct and post again.</li>
                  <li>Refused while anything is built on it: {part === "STOCK" ? "opening stock sold or moved" : part === "BALANCES" ? "a paid invoice, a used deposit, or depreciation posted since" : "a paid invoice, a used deposit, opening stock sold or moved, or depreciation posted since"}.</li>
                </ul>
              }>
              <input name="reason" required maxLength={300} placeholder="Why (required)" aria-label={`Why the ${what} is undone`}
                style={{ flexBasis: "100%" }} />
              <input type="hidden" name="branch_id" value={branchId ?? ""} />
              {part !== "ALL" && <input type="hidden" name="part" value={part} />}
            </DeleteButton>
          </div>
          {fixes.map(({ icon: Icon, wrong, fix, href, cta }) => (
            <Link key={wrong} href={href} className="ob-fix-card">
              <span className="ob-fix-icon"><Icon size={17} aria-hidden="true" /></span>
              <h3>{wrong}</h3>
              <p>{fix}</p>
              <span className="ob-fix-go">{cta} <ArrowUpRight size={14} aria-hidden="true" /></span>
            </Link>
          ))}
        </div>
      </section>

      <section id="opening-documents">
        <div className="card">
          <div className="card-head">
            <h2>What it wrote</h2>
            <span className="page-sub">{documents.length} document{documents.length === 1 ? "" : "s"}{voided > 0 ? `, ${voided} voided` : ""}</span>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Document</th><th>Type</th><th>Partner</th>
                  <th>Their reference</th><th>Status</th><th className="r">Amount</th><th><span className="sr-only">Correct</span></th>
                </tr>
              </thead>
              <tbody>
                {documents.map((d) => (
                  <tr key={d.id} className={d.status === "REVERSED" ? "ob-voided" : undefined}>
                    <td className="code">
                      <Link href={`/documents/${d.id}`} style={{ color: "var(--link)" }}>
                        {d.doc_no}
                      </Link>
                    </td>
                    <td>{d.doc_type === "OPENING_BALANCE" ? "Opening balance"
                        : d.doc_type === "SALES_INVOICE" ? "Opening receivable"
                        : d.doc_type === "CUSTOMER_RECEIPT" ? "Customer advance"
                        : d.doc_type === "SUPPLIER_PAYMENT" ? "Supplier advance"
                        : "Opening payable"}</td>
                    <td>{d.partner_name ?? ""}</td>
                    <td className="code">{d.reference ?? ""}</td>
                    <td>
                      {d.status === "REVERSED"
                        ? <span className="pill reversed" style={{ gap: "0.3em" }}>Voided{d.reversal_no ? <> by <Link href={`/documents/${d.reversal_id}`}>{d.reversal_no}</Link></> : null}</span>
                        : <span className="ob-pills"><span className="pill posted">Posted</span>{d.added_on && <span className="pill">Added {shortDate(d.added_on)}</span>}</span>}
                    </td>
                    <td className="r">{d.status === "REVERSED" ? <s aria-label={`${money(d.gross_total)}, voided`}>{money(d.gross_total)}</s> : money(d.gross_total)}</td>
                    <td className="r">
                      {d.status === "POSTED" && d.doc_type === "SALES_INVOICE" && (
                        <Link href={`/sales/credit-notes/new?invoice=${d.id}`} style={{ color: "var(--link)" }}>Credit note</Link>
                      )}
                      {d.status === "POSTED" && d.doc_type === "PURCHASE_INVOICE" && (
                        <Link href={`/purchases/debit-notes/new?bill=${d.id}`} style={{ color: "var(--link)" }}>Debit note</Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td colSpan={5}>Total{voided > 0 ? " standing (voided not counted)" : ""}</td><td className="r">{money(total)}</td><td /></tr>
              </tfoot>
            </table>
          </div>
        </div>
      </section>

      <div className="actions" style={{ marginTop: "1rem" }}>
        {part !== "STOCK" && <Link href="/ledger" className="btn ghost">Check the trial balance</Link>}
        {part !== "BALANCES" && <Link href="/items/stock" className="btn ghost">Check opening stock</Link>}
      </div>
    </>
  );
}

export default async function OpeningSetupPage({ searchParams }: { searchParams: Promise<{ branch?: string; part?: string }> }) {
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  // One opening per branch (0285). A branch admin sees only their own branch.
  const me = await currentUser().catch(() => null);
  const allBranches = await getOpeningBranches(company.id);
  const mine = me?.branchId ? allBranches.filter((b) => b.id === me.branchId) : allBranches;
  const multi = allBranches.length > 1;
  const sp = await searchParams;
  const chosen = multi ? mine.find((b) => b.id === sp.branch) ?? (mine.length === 1 ? mine[0] : null) : null;
  if (multi && !chosen) {
    return (
      <>
        <div className="page-head"><h1>Opening balances</h1></div>
        <p className="page-sub" style={{ marginBottom: "1rem" }}>Each branch opens on its own start date, in two parts: stock, then balances, or the other way round. Choose a branch.</p>
        <BranchChoice branches={mine} />
      </>
    );
  }
  const branchId = chosen?.id ?? null;
  const title = chosen ? `Opening balances for ${chosen.name}` : "Opening balances";
  const choice = multi && mine.length > 1 ? <BranchChoice branches={mine} current={branchId} /> : null;

  // An opening in two parts (0287): stock and balances, each posted once; ?part= picks one.
  const base = branchId ? `/finance/opening?branch=${branchId}` : "/finance/opening";
  const asked = sp.part === "stock" ? "STOCK" : sp.part === "balances" ? "BALANCES" : sp.part === "add" ? "ADD" : null;
  const [stockPosted, balancesPosted] = await Promise.all([getOpeningBatch(company.id, branchId, "STOCK"), getOpeningBatch(company.id, branchId, "BALANCES")]);
  // An opening posted whole, before the split, stands for both parts.
  const whole = stockPosted?.batch.part === "ALL" ? stockPosted : null;
  if (whole && asked !== "ADD") {
    return <PostedOpening title={title} choice={choice} posted={whole} part="ALL" branchId={branchId} canAdd={!me?.branchId} base={base} />;
  }
  if (asked === "STOCK" && stockPosted) {
    return <PostedOpening title={`Stock opening${chosen ? ` for ${chosen.name}` : ""}`} choice={choice} posted={stockPosted} part="STOCK" branchId={branchId} canAdd={false} base={base} />;
  }
  if (asked === "BALANCES" && balancesPosted) {
    return <PostedOpening title={`Balances opening${chosen ? ` for ${chosen.name}` : ""}`} choice={choice} posted={balancesPosted} part="BALANCES" branchId={branchId} canAdd={!me?.branchId} base={base} />;
  }
  if (asked === "ADD" && (!balancesPosted || me?.branchId)) {
    return (
      <>
        <div className="page-head"><h1>{title}</h1></div>
        {choice}
        <div className="empty">{me?.branchId ? "The owner adds balances to a posted opening." : "Balances are added once the balances opening is posted."} <Link href={base}>Back to the opening</Link></div>
      </>
    );
  }
  if (!asked) {
    const [stockDraft, balancesDraft] = branchId
      ? await Promise.all([getOpeningDraft(company.id, branchId, "STOCK"), getOpeningDraft(company.id, branchId, "BALANCES")]) : [null, null];
    const start = stockPosted?.batch.cutover_date ?? balancesPosted?.batch.cutover_date ?? null;
    const go = (p: string) => `${base}${base.includes("?") ? "&" : "?"}part=${p}`;
    return (
      <>
        <div className="page-head">
          <h1>{title}</h1>
          <HelpHint>Stock and balances are posted on their own, on the same start date. Either can go first.</HelpHint>
        </div>
        {choice}
        <div className="ob-parts">
          <PartCard part="STOCK" href={go("stock")} posted={stockPosted} draft={stockDraft} start={start} serials={serialTrackingOn(company)} />
          <PartCard part="BALANCES" href={go("balances")} posted={balancesPosted} draft={balancesDraft} start={start} />
        </div>
        <div className="ob-how">
          <strong>How the two parts work</strong>
          <span>Either part can be posted first. The second always uses the first one&rsquo;s start date, so both sit on the same day before trading.</span>
          <span>Undo stock only while nothing is sold or moved from it. Undo balances only while nothing is paid against them. One never blocks the other.</span>
          <span>After the balances opening is posted, a customer or supplier balance left out can still be added to it.</span>
        </div>
      </>
    );
  }
  const part = asked;
  // The start date the other part (or the opening being added to) already set.
  const fixedCutover = part === "ADD" ? balancesPosted!.batch.cutover_date
    : part === "STOCK" ? balancesPosted?.batch.cutover_date ?? null : stockPosted?.batch.cutover_date ?? null;
  const postedStock = part === "BALANCES" && stockPosted ? Number((stockPosted.stock as { value: string }).value) : null;

  const faOn = hasModule(company as never, "fixed_assets");
  const [finance, form, held, fa, categories, early, undone, agents, people, attributes, years, roles] = await Promise.all([getFinanceData(), getFormData(),
    // Deposits go in per customer or supplier (steps 3 and 4), so the
    // advances accounts are not offered as a nameless line in step 5. Other
    // Receivables and Payables are: a lump sum with no name (2026-12-22).
    sql`select account_id from system_account
         where company_id = ${company.id} and role in ('CUSTOMER_ADVANCE', 'SUPPLIER_ADVANCE', 'HUNDI_ADVANCE', 'HUNDI_PAYABLE')`,
    // The asset register fills the fixed assets step; its accounts are then not typed.
    faOn ? openingAssets(company.id) : null, allCategories(company.id),
    // The posting refuses a start date after any posted document (they would
    // count twice); the earliest ones let the screen say so before Post.
    // An undone opening and its reversals net to nothing and do not count.
    sql`select id, doc_no, to_char(doc_date, 'YYYY-MM-DD') as date, coalesce(memo, '') as memo from document d
         where company_id = ${company.id} and status in ('POSTED', 'REVERSED') and opening_batch_id is null
           and (${branchId}::uuid is null or fn_location_branch(d.location_id) = ${branchId}::uuid)
           and not exists (select 1 from document o where o.id = d.reverses_document_id and o.opening_batch_id is not null)
         order by doc_date, doc_no limit 50`,
    // The entries of the last undone opening, for a browser that holds no draft.
    sql`select draft from opening_batch where company_id = ${company.id} and status = 'REVERSED' and draft is not null
           and (${branchId}::uuid is null or location_id = ${branchId}::uuid) and part = ${part}
         order by reversed_at desc nulls last limit 1`,
    sql`select id, code, name, phone from business_partner where company_id = ${company.id} and is_hundi and is_active order by name`,
    // Non-trade partners (0290), for other receivables and payables.
    sql`select id, code, name, phone from business_partner where company_id = ${company.id} and is_non_trade and is_active order by name`,
    // Storage, Colour… so a pasted name finds its product by shape, spelling aside.
    getVariantAttributes(company.id),
    // What the posting needs set up, so each step can say so before Post.
    // Posting opens earlier years itself, up to ten back, unless the first is closed (0308).
    sql`select to_char(case when status = 'OPEN' and start_date = min(start_date) over () then least(start_date, (fn_shop_today() - interval '10 years')::date) else start_date end, 'YYYY-MM-DD') as start,
               to_char(end_date, 'YYYY-MM-DD') as "end" from fiscal_year where company_id = ${company.id}`,
    sql`select role from system_account where company_id = ${company.id} and account_id is not null`]);
  // A product's other barcodes (0272): a branch's own numbers for it are kept there, and its sheet is read by them.
  const moreBarcodes = new Map((await sql`select item_id, array_agg(barcode) as codes from item_barcode where company_id = ${company.id} group by 1`)
    .map((r) => [r.item_id as string, r.codes as string[]]));
  // This branch's own warehouses, money branch, assets and shared draft.
  const inBranch = branchId ? new Set((await sql`select id from location where company_id = ${company.id} and fn_location_branch(id) = ${branchId}::uuid`).map((r) => r.id as string)) : null;
  const serverDraft = branchId && part !== "ADD" ? await getOpeningDraft(company.id, branchId, part) : null;
  // Nothing posted yet: the other part's draft already holds the branch's start date, and this part keeps to it.
  const sibling = branchId && !fixedCutover && part !== "ADD" ? await getOpeningDraft(company.id, branchId, part === "STOCK" ? "BALANCES" : "STOCK") : null;
  const siblingStart = (sibling?.draft as { cutover?: unknown } | null)?.cutover;
  const sharedCutover = typeof siblingStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(siblingStart) ? siblingStart : null;
  const faHere = fa && branchId ? { ...fa, assets: fa.assets.filter((a) => a.branchId === branchId) } : fa;
  const variants = {
    attributes: attributes.map((a: { id: string; identities: string[] | null }) => ({ id: a.id, identities: a.identities })),
    options: attributes.flatMap((a: { options: { id: string; attribute_id: string; name: string; physical_value: string | null }[] }) => a.options),
  };
  const today = todayLocal();

  return (
    <>
      <div className="page-head">
        <h1>{part === "STOCK" ? "Stock opening" : part === "BALANCES" ? "Balances opening" : "Add balances"}{chosen ? ` for ${chosen.name}` : ""}</h1>
        <HelpHint>
          {part === "STOCK" ? `Stock on hand on the day before you start, at cost${serialTrackingOn(company) ? ", each phone with its IMEI" : ""}. Posted once.`
            : part === "BALANCES" ? "Customer and supplier balances, cash, bank, fixed assets and other balances on the day before you start. Posted once."
            : "Customer and supplier balances left out of the posted opening, added on its date."}
        </HelpHint>
      </div>

      {choice}
      <Link href={base} className="ob-back"><ChevronLeft size={14} aria-hidden="true" /> Both parts of the opening</Link>
      <OpeningSetup
        key={part}
        part={part}
        fixedCutover={fixedCutover}
        sharedCutover={sharedCutover}
        postedStock={postedStock}
        action={part === "ADD" ? addOpeningBalances : createOpeningBatch}
        branchId={branchId}
        canPost={!me?.branchId}
        serverDraft={serverDraft}
        items={(form.items as unknown as { id: string }[]).map((i) => ({ ...i, barcodes: moreBarcodes.get(i.id) })) as never}
        categories={categories}
        locations={(inBranch ? (form.locations as { id: string }[]).filter((l) => inBranch.has(l.id)) : form.locations) as never}
        branches={(branchId ? (finance.branches as { id: string }[]).filter((b) => b.id === branchId) : finance.branches) as never}
        customers={form.customers as never}
        suppliers={form.suppliers as never}
        accounts={(finance.accounts as unknown as { id: string }[])
          .filter((a) => !held.some((h) => h.account_id === a.id)) as never}
        today={today}
        consignmentHref={consignmentOn(company as never) ? "/inventory/consignment/receive" : null}
        fa={faHere}
        early={(part === "ADD" ? [] : early) as never}
        restore={part === "ADD" ? null : undone[0]?.draft ?? null}
        agents={agents as never}
        people={people as never}
        variants={variants}
        levels={levelsAt(form.priceLevels as never, branchId).filter((l) => l.id !== (form.priceLevels[0] as { id?: string } | undefined)?.id).map((l) => ({ id: l.id, name: l.name }))}
        fiscalYears={years as never}
        accountRoles={roles.map((r) => r.role as string)}
      />
    </>
  );
}
