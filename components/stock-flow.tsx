import { getTranslations } from "next-intl/server";
import { HelpHint } from "./help-hint";
import { money } from "@/lib/format";
import type { Reason } from "@/lib/stock-reasons";

/** Why two figures differ, as a small structured breakdown. */
export async function GapBreakdown({ gap, items, unexplained, where }: {
  gap: number; items: { label: string; value: number; detail: string }[]; unexplained: number; where: string;
}) {
  const t = await getTranslations("stockFlow");
  return (
    <table className="sf sf-gap">
      <colgroup><col /><col className="sf-amtcol" /></colgroup>
      <tbody>
        <tr className="sf-g" data-tone={unexplained === 0 ? "other" : "bad"}>
          <td><span className="sf-dot" />{t("whyDiffers")}</td><td className="sf-amt">{money(gap)}</td>
        </tr>
        {items.map((w) => (
          <tr key={w.label} className="sf-l1" data-tone="other">
            <td><span className="sf-label">{w.label}<HelpHint label={w.label}>{w.detail}</HelpHint></span></td>
            <td className="sf-amt">{money(w.value)}</td>
          </tr>
        ))}
        {unexplained !== 0 && (
          <tr className="sf-l1" data-tone="bad">
            <td><span className="sf-label">{t("notExplainedLabel")}
              <HelpHint label={t("notExplained")}>{t("notExplainedHelp", { where })}</HelpHint></span></td>
            <td className="sf-amt">{money(unexplained)}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** Plain wording for a reason, by where it sits in the statement. */
function phrase(r: Reason, place: "in" | "sold" | "other", t: Awaited<ReturnType<typeof getTranslations>>) {
  if (place === "in") {
    if (r.key.startsWith("void-")) return t("phraseReturned", { label: r.label });
    if (r.key === "landed") return t("phraseLanded");
    return r.label;
  }
  if (place === "sold") return r.key === "delivered" ? t("phraseDeliveries") : r.label;
  return t("phraseLess", { label: `${r.label.charAt(0).toLowerCase()}${r.label.slice(1)}` });
}

/**
 * Inventory movement & cost of sales, laid out the way an accountant reads it:
 * opening, what was added, less closing, the net outflow, less what left
 * without being sold, = cost of sales and deliveries; then the sales and
 * delivery breakdown, carriage inward when there is any, and the general
 * ledger lines it should agree with. Same colours and indents as StockFlow.
 */
export async function InventoryMovement({ d }: { d: {
  opening: number; closing: number; additions: Reason[]; releases: Reason[];
  landedIn: number; carriage: { code: string; name: string; net: number } | null;
  cogsGl: number; cogsCredits: number; cogsCode: string; heldCode: string;
  heldClosing: number; heldIn: number; heldOut: number;
} }) {
  const t = await getTranslations("stockFlow");
  const sum = (l: Reason[]) => l.reduce((t, x) => t + x.value, 0);
  const added = sum(d.additions);
  const sold = d.releases.filter((r) => r.isCogs), notSold = d.releases.filter((r) => !r.isCogs);
  const outflow = sum(d.releases), cos = sum(sold);
  const carriage = d.carriage?.net ?? 0;
  const showCarriage = d.landedIn !== 0 || carriage !== 0;
  // What the ledger should hold as cost of sales: what was sold, less what came
  // back to it (returns, voided sales), less what still waits to be billed.
  const expectedGl = Math.round((cos - d.cogsCredits - (d.heldIn - d.heldOut)) * 100) / 100;
  const glGap = Math.round((d.cogsGl - expectedGl) * 100) / 100;
  const pct = (v: number) => (cos > 0 ? `${((v / cos) * 100).toFixed(0)}%` : "");

  const Head = ({ title, right }: { title: string; right?: string }) => (
    <tr className="sf-h"><td colSpan={3}>{title}</td><td className="sf-amt">{right}</td></tr>
  );
  const Band = ({ label, value, tone, help }: { label: string; value: number; tone?: string; help?: string }) => (
    <tr className="sf-total" data-tone={tone}><td colSpan={3}><span className="sf-label">{tone && <span className="sf-dot" />}{label}{help && <HelpHint label={label}>{help}</HelpHint>}</span></td>
      <td className="sf-amt">{money(value)}</td></tr>
  );

  return (
    <div className="tablewrap">
      <table className="sf">
        <colgroup><col /><col className="sf-barcol" /><col className="sf-pctcol" /><col className="sf-amtcol" /></colgroup>
        <tbody>
          <Head title={t("inventoryMovement")} right={t("amountMmk")} />
          <tr className="sf-l0"><td colSpan={3}>{t("opening")}</td><td className="sf-amt">{money(d.opening)}</td></tr>
          <tr className="sf-g" data-tone="in"><td colSpan={3}><span className="sf-label"><span className="sf-dot" />{t("added")}
            <HelpHint label={t("added")}>{t("addedHelp")}</HelpHint></span></td>
            <td className="sf-amt">{money(added)}</td></tr>
          {d.additions.map((r) => (
            <tr key={`in-${r.key}`} className="sf-l1" data-tone="in"><td colSpan={3}><span className="sf-label">{phrase(r, "in", t)}
              {r.attention && <span className="sf-tag">{t("check")}</span>}<HelpHint label={r.label}>{r.detail}</HelpHint></span></td>
              <td className="sf-amt">{money(r.value)}</td></tr>
          ))}
          <tr className="sf-l0"><td colSpan={3}>{t("lessClosing")}</td><td className="sf-amt">({money(d.closing)})</td></tr>
          <Band label={t("netOut")} value={outflow}
            help={t("netOutHelp")} />
          {notSold.map((r) => (
            <tr key={`n-${r.key}`} className="sf-l0" data-tone="other"><td colSpan={3}><span className="sf-label"><span className="sf-dot" />{phrase(r, "other", t)}
              {r.attention && <span className="sf-tag">{t("check")}</span>}<HelpHint label={r.label}>{r.detail}</HelpHint></span></td>
              <td className="sf-amt">({money(r.value)})</td></tr>
          ))}
          <Band label={t("cos")} value={cos} tone="sold"
            help={t("cosHelp")} />

          <Head title={t("salesBreakdown")} />
          {sold.map((r) => (
            <tr key={`s-${r.key}`} className="sf-l1" data-tone="sold"><td><span className="sf-label">{phrase(r, "sold", t)}<HelpHint label={r.label}>{r.detail}</HelpHint></span></td>
              <td className="sf-bar"><i style={{ width: `${cos > 0 ? (r.value / cos) * 100 : 0}%` }} /></td>
              <td className="sf-pct">{pct(r.value)}</td><td className="sf-amt">{money(r.value)}</td></tr>
          ))}

          {showCarriage && <>
            <Head title={t("carriageHead")} />
            <tr className="sf-l1" data-tone="in"><td colSpan={3}><span className="sf-label">{t("allocLanded")}
              <HelpHint label={t("allocLandedLabel")}>{t("allocLandedHelp")}</HelpHint></span>
              <small className="sf-note">{t("alreadyIncluded")}</small></td>
              <td className="sf-amt">{d.landedIn ? money(d.landedIn) : "—"}</td></tr>
            <tr className="sf-l1" data-tone="other"><td colSpan={3}><span className="sf-label">{t("addCarriage")}{d.carriage ? ` · GL ${d.carriage.code}` : ""}
              <HelpHint label={t("carriageExpLabel")}>{t("carriageExpHelp")}</HelpHint></span></td>
              <td className="sf-amt">{money(carriage)}</td></tr>
            <Band label={t("cosIncl")} value={cos + carriage} tone="sold" />
          </>}

          <Head title={t("glRecon")} />
          <tr className="sf-l1" data-tone={glGap === 0 ? "sold" : "bad"}><td colSpan={3}><span className="sf-label">{t("glCos", { code: d.cogsCode })}
            <HelpHint label={t("cosLedger")}>{t("cosLedgerHelp", { amount: money(d.cogsCredits) })}</HelpHint></span>
            <small className="sf-note">{glGap === 0 ? t("agrees", { amount: money(expectedGl) }) : t("differs", { gap: money(glGap), expected: money(expectedGl) })}</small></td>
            <td className="sf-amt">{money(d.cogsGl)}</td></tr>
          {/* Only when carriage was recorded in the period: an empty line would read as a figure missing. */}
          {d.carriage && carriage !== 0 && (
            <tr className="sf-l1" data-tone="other"><td colSpan={3}><span className="sf-label">{t("glCarriage", { code: d.carriage.code })}
              <HelpHint label={t("carriageLedger")}>{t("carriageLedgerHelp")}</HelpHint></span>
              <small className="sf-note">{t("postedBalance")}</small></td>
              <td className="sf-amt">{money(carriage)}</td></tr>
          )}
        </tbody>
      </table>
      {d.heldClosing !== 0 && (
        <p className="sf-foot sf-warn">{t("heldFoot", { code: d.heldCode, amount: money(d.heldClosing) })}</p>
      )}
    </div>
  );
}
