import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "IFRS guide · Fixed Assets" };

/**
 * Fixed assets under IFRS, written for the people who use this module
 * (owner, 2026-12-12): the entries each event makes, the paragraph that
 * requires it, and how this app does it. Paragraph numbers are from the IFRS
 * Foundation's texts linked at the end; the standard itself is the authority.
 */

type Entry = { dr: string; cr: string; amount?: string };
const S = {
  ias16: "https://www.ifrs.org/issued-standards/list-of-standards/ias-16-property-plant-and-equipment/",
  ias7: "https://www.ifrs.org/issued-standards/list-of-standards/ias-7-statement-of-cash-flows/",
  ias36: "https://www.ifrs.org/issued-standards/list-of-standards/ias-36-impairment-of-assets/",
  ias38: "https://www.ifrs.org/issued-standards/list-of-standards/ias-38-intangible-assets/",
  ias8: "https://www.ifrs.org/issued-standards/list-of-standards/ias-8-accounting-policies-changes-in-accounting-estimates-and-errors/",
  smes: "https://www.ifrs.org/issued-standards/ifrs-for-smes/",
};

function Entries({ rows }: { rows: Entry[] }) {
  return (
    <table className="ie-table fag-entries">
      <thead><tr><th>Debit</th><th>Credit</th><th className="r">Example</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.dr}</td><td>{r.cr}</td><td className="r">{r.amount ?? ""}</td></tr>)}</tbody>
    </table>
  );
}

function Topic({ id, title, cite, children, app }: { id: string; title: string; cite: React.ReactNode; children: React.ReactNode; app?: React.ReactNode }) {
  return (
    <section className="ie-card fag-topic" id={id}>
      <h3>{title}</h3>
      <p className="fag-cite">{cite}</p>
      {children}
      {app && <div className="fag-app"><strong>In this app</strong>{app}</div>}
    </section>
  );
}

const ref = (href: string, label: string) => <a href={href} target="_blank" rel="noreferrer">{label}</a>;

export default async function FaGuide() {
  await requirePermission("accounting.view");
  return (
    <div className="ie fag">
      <Breadcrumbs trail={[{ label: "Fixed Assets", href: "/fixed-assets" }, { label: "IFRS guide" }]} />
      <header className="ie-title">
        <h1>Fixed assets under IFRS</h1>
        <p>What each event does to the books, which paragraph of the standard asks for it, and how this app records it.
          The standards are the authority: paragraph numbers point you to the text, linked under Sources.</p>
      </header>

      <nav className="ie-card fag-toc" aria-label="On this page">
        {[["accounts", "The three accounts"], ["buy", "Buying an asset"], ["dep", "Depreciation"], ["dispose", "Selling or scrapping"],
          ["move", "Moving between branches"], ["opening", "Opening balances"], ["cash", "Cash flow statement"],
          ["notyet", "Impairment and revaluation"], ["smes", "IFRS for SMEs"], ["sources", "Sources"]]
          .map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
      </nav>

      <Topic id="accounts" title="The three accounts of a subcategory"
        cite={<>IAS 16.73(d): disclose the gross carrying amount and accumulated depreciation. {ref(S.ias16, "IAS 16")}</>}
        app={<p>Each subcategory in <Link href="/fixed-assets/settings">Settings</Link> has these three accounts, and saving it sets their cash flow
          classification as below. Adding a subcategory can create all three in the chart in one step.</p>}>
        <p>Cost and accumulated depreciation are kept apart, so the balance sheet can show what the asset cost and how much of it has been used up.
          Accumulated depreciation is a <em>contra-asset</em>: an asset account with a credit balance that reduces cost to the carrying amount (book value).</p>
        <table className="ie-table">
          <thead><tr><th>Account</th><th>Example</th><th>Balance</th><th>Cash flow class</th><th>Indirect method role</th></tr></thead>
          <tbody>
            <tr><td>Cost</td><td className="mono">1622 Computer &amp; Printer</td><td>Debit</td><td>Investing</td><td>Fixed asset</td></tr>
            <tr><td>Accumulated depreciation</td><td className="mono">1722 Accumulated Dep; Computer &amp; Printer</td><td>Credit (contra)</td><td>Investing</td><td>Fixed asset</td></tr>
            <tr><td>Depreciation expense</td><td className="mono">6422 Depreciation For Computer &amp; Printer</td><td>Debit (expense)</td><td>Operating</td><td>Non-cash (added back)</td></tr>
          </tbody>
        </table>
      </Topic>

      <Topic id="buy" title="Buying an asset"
        cite={<>IAS 16.7 (recognition), 16.15–17 and 16.19–20 (what cost includes), 16.23 (deferred payment). {ref(S.ias16, "IAS 16")}</>}
        app={<ul>
          <li>Paid on the spot: a cash or bank voucher to the asset account.</li>
          <li>On credit: a purchase invoice for the subcategory&apos;s &quot;Fixed asset purchases&quot; item; paid later with Pay supplier.</li>
          <li>Either way the asset is added to the <Link href="/fixed-assets/register">Asset Register</Link> and linked to that line, from the purchase or in <Link href="/fixed-assets/reconcile">Journal Reconciliation</Link>. The register itself never posts the purchase.</li>
        </ul>}>
        <Entries rows={[
          { dr: "Fixed asset cost (16xx)", cr: "Cash or bank", amount: "1,000,000 paid now" },
          { dr: "Fixed asset cost (16xx)", cr: "Accounts payable (supplier)", amount: "1,000,000 on credit" },
          { dr: "Accounts payable (supplier)", cr: "Cash or bank", amount: "1,000,000 paid later" },
          { dr: "Fixed asset cost (16xx)", cr: "Loan", amount: "bought with a loan" },
        ]} />
        <p><strong>Cost includes</strong> the purchase price after trade discounts, import duties, delivery and handling, installation and assembly,
          and any cost of getting it working (16.16–17). <strong>Cost does not include</strong> administration, training, opening costs, or running it in
          (16.19–20): those are expenses. Paying much later than normal credit terms: cost is the cash price, and the difference is interest (16.23).</p>
      </Topic>

      <Topic id="dep" title="Depreciation"
        cite={<>IAS 16.43–62; change of estimate IAS 8.36–38. {ref(S.ias16, "IAS 16")} · {ref(S.ias8, "IAS 8")}</>}
        app={<ul>
          <li>Straight line on cost less residual value, month by month, from the in-service date (<em>First month</em> rule in Settings). Posted from the <Link href="/fixed-assets/calendar">Depreciation Calendar</Link>, one journal per branch and month.</li>
          <li>A new useful life or residual value is entered as a <em>Change of estimate</em> on the asset and applies from that month on; posted months are never redone.</li>
          <li>An inactive (idle) asset keeps depreciating. Land is left in the chart and not registered, so it is never depreciated.</li>
        </ul>}>
        <Entries rows={[{ dr: "Depreciation expense (64xx)", cr: "Accumulated depreciation (17xx)", amount: "16,667 a month" }]} />
        <ul>
          <li><strong>Amount:</strong> cost less residual value, spread over the useful life (16.50). Straight line is the usual method (16.62).</li>
          <li><strong>Starts</strong> when the asset is available for use, even if not yet used (16.55).</li>
          <li><strong>Does not stop</strong> when the asset is idle; it stops when fully depreciated, classified as held for sale, or disposed of (16.55).</li>
          <li><strong>Review</strong> residual value and useful life at least at each year end (16.51). A change is a change in estimate: apply it from now on, never restate the past (16.51, IAS 8.36–38).</li>
          <li><strong>Land</strong> has an unlimited life and is not depreciated; a building on it is (16.58).</li>
          <li><strong>Significant parts</strong> with different lives are depreciated separately (16.43–44). Here: register the part as its own asset.</li>
        </ul>
      </Topic>

      <Topic id="dispose" title="Selling or scrapping an asset"
        cite={<>IAS 16.67–72: derecognition; the gain is not revenue (16.68). {ref(S.ias16, "IAS 16")}</>}
        app={<p><Link href="/fixed-assets/moves">Disposals &amp; Transfers</Link> posts depreciation up to the date first, then this entry.
          The gain account must sit under Other Income (Settings), so a gain is never shown as sales.</p>}>
        <p>Example: cost 1,000,000, accumulated depreciation 600,000, so the carrying amount is 400,000.</p>
        <Entries rows={[
          { dr: "Cash 500,000 · Accumulated depreciation 600,000", cr: "Cost 1,000,000 · Gain on disposal 100,000", amount: "sold for 500,000" },
          { dr: "Cash 300,000 · Accumulated depreciation 600,000 · Loss on disposal 100,000", cr: "Cost 1,000,000", amount: "sold for 300,000" },
          { dr: "Accumulated depreciation 600,000 · Loss on disposal 400,000", cr: "Cost 1,000,000", amount: "scrapped, nothing received" },
        ]} />
        <p>Gain or loss = what you receive, less selling costs, minus the carrying amount (16.71). It goes to profit or loss as other income or other
          expense, never as revenue (16.68).</p>
      </Topic>

      <Topic id="move" title="Moving an asset between branches"
        cite={<>Same company, so nothing is derecognised (IAS 16.67 does not apply) and there is no gain or loss.</>}
        app={<p>A transfer moves cost and accumulated depreciation, on the same accounts, from the old branch to the new one.</p>}>
        <Entries rows={[
          { dr: "Cost (new branch)", cr: "Cost (old branch)" },
          { dr: "Accumulated depreciation (old branch)", cr: "Accumulated depreciation (new branch)" },
        ]} />
      </Topic>

      <Topic id="opening" title="Opening balances"
        cite={<>Brought forward gross, so the disclosures of IAS 16.73(d) can be made.</>}
        app={<p>In <Link href="/finance/opening">Opening balances</Link>, the Fixed assets step reads the register: cost and depreciation to the month before
          the start date. Posting links each asset to those lines, so depreciation carries on from the start date and earlier months are never charged again.
          Opening balances are not cash flows: their cash counts as the beginning cash.</p>}>
        <Entries rows={[{ dr: "Fixed asset cost (16xx)", cr: "Accumulated depreciation (17xx) · Opening Balance Equity (3310)", amount: "600,000 = 66,668 + 533,332" }]} />
      </Topic>

      <Topic id="cash" title="Fixed assets in the cash flow statement"
        cite={<>IAS 7.16(a)(b) investing, 7.18(b) and 7.20(b)(c) indirect method, 7.43 non-cash transactions. {ref(S.ias7, "IAS 7")}</>}
        app={<p>Both methods in <Link href="/finance/cash-flow">Cash flow</Link> follow this table.</p>}>
        <table className="ie-table">
          <thead><tr><th>Event</th><th>Where it shows</th><th>Paragraph</th></tr></thead>
          <tbody>
            <tr><td>Asset bought for cash</td><td>Investing: purchase of fixed assets</td><td>7.16(a)</td></tr>
            <tr><td>Asset bought on credit</td><td>Nothing on the day: no cash moved</td><td>7.43</td></tr>
            <tr><td>Supplier paid for that asset</td><td>Investing: purchase of fixed assets (not &quot;paid to suppliers&quot;)</td><td>7.16(a)</td></tr>
            <tr><td>Asset bought with a loan</td><td>Nothing: no cash moved; the loan repayments are financing</td><td>7.43, 7.17</td></tr>
            <tr><td>Depreciation</td><td>Indirect: added back once, from the expense</td><td>7.18(b), 7.20(b)</td></tr>
            <tr><td>Accumulated depreciation</td><td>No line of its own. Adding back its increase <em>and</em> the expense counts the same amount twice</td><td>7.20(b)</td></tr>
            <tr><td>Asset sold</td><td>Investing: the full cash received, not the gain</td><td>7.16(b)</td></tr>
            <tr><td>Gain or loss on disposal</td><td>Indirect: gain taken out of, loss added back to, operating</td><td>7.20(c)</td></tr>
            <tr><td>Opening balances</td><td>Not a cash flow: their cash is the beginning cash</td><td>—</td></tr>
          </tbody>
        </table>
      </Topic>

      <Topic id="notyet" title="Impairment and revaluation"
        cite={<>IAS 36.59–61 impairment; IAS 16.31–42 revaluation model. {ref(S.ias36, "IAS 36")}</>}
        app={<p>Not in this app yet. The app uses the cost model (allowed by IAS 16.29). Book an impairment by journal if one is needed.</p>}>
        <Entries rows={[
          { dr: "Impairment loss (profit or loss)", cr: "Accumulated impairment", amount: "value fell below carrying amount" },
          { dr: "Accumulated impairment", cr: "Reversal of impairment (profit or loss)", amount: "value recovered, up to the original" },
          { dr: "Fixed asset cost", cr: "Revaluation surplus (other comprehensive income)", amount: "revaluation model only" },
        ]} />
        <p>An asset is impaired when its carrying amount is more than it can bring in, by use or by sale (IAS 36.59). Afterwards depreciation is
          worked out on the new, lower amount.</p>
      </Topic>

      <Topic id="smes" title="IFRS for SMEs: what differs"
        cite={<>Sections 17 (PPE), 18 (intangibles), 27 (impairment), 7 (cash flow). {ref(S.smes, "IFRS for SMEs")}</>}>
        <table className="ie-table">
          <thead><tr><th>Point</th><th>Full IFRS</th><th>IFRS for SMEs</th></tr></thead>
          <tbody>
            <tr><td>Reviewing life and residual value</td><td>At least every year end (IAS 16.51)</td><td>Only when something suggests a change (17.19)</td></tr>
            <tr><td>Idle assets</td><td>Still depreciated (IAS 16.55)</td><td>Still depreciated (17.20)</td></tr>
            <tr><td>Revaluation</td><td>Allowed (IAS 16.31)</td><td>Allowed (17.15)</td></tr>
            <tr><td>Intangibles</td><td>Can have an indefinite life, then not amortised (IAS 38.107)</td><td>Always a finite life; at most 10 years if it cannot be estimated (18.19–20)</td></tr>
            <tr><td>Gain on disposal</td><td>Not revenue (IAS 16.68)</td><td>Not revenue (17.30)</td></tr>
          </tbody>
        </table>
      </Topic>

      <section className="ie-card fag-topic" id="sources">
        <h3>Sources</h3>
        <ul className="fag-sources">
          <li>{ref(S.ias16, "IAS 16 Property, Plant and Equipment")} (IFRS Foundation)</li>
          <li>{ref(S.ias7, "IAS 7 Statement of Cash Flows")}</li>
          <li>{ref(S.ias36, "IAS 36 Impairment of Assets")}</li>
          <li>{ref(S.ias38, "IAS 38 Intangible Assets")}</li>
          <li>{ref(S.ias8, "IAS 8 Accounting Policies, Changes in Accounting Estimates and Errors")}</li>
          <li>{ref(S.smes, "IFRS for SMEs Accounting Standard")}</li>
        </ul>
        <p className="ie-note">The full text of each standard is free to read on ifrs.org after registering. This page is a summary for using this app, not a replacement for the standard or for your auditor&apos;s advice.</p>
      </section>
    </div>
  );
}
