import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { ReceiptPrintHost } from "@/components/receipt-print";
import { TrailEnd } from "@/components/top-crumb";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { dateTime } from "@/lib/format";
import { isUuid } from "@/lib/input";
import { currentIdentity } from "@/lib/receipt";
import { LEFT_WITH, otherLeft } from "@/lib/repair-rules";
import { getRepair } from "@/lib/repairs";
import my from "@/messages/my.json";

export const metadata = { title: "Repair slip" };

/**
 * The slip the customer leaves with, for the 80 mm printer. In Myanmar whatever
 * language the screen is in, with every field of the shop's own paper slip: what
 * is not filled in is a dotted line to write on.
 */
export default async function RepairSlip({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ print?: string }> }) {
  const user = await requirePermission("sales.view");
  const [{ id }, { print }, t] = await Promise.all([params, searchParams, getTranslations("repairs")]);
  const r = isUuid(id) ? await getRepair(user.companyId, id, await seenLocations()) : null;
  if (!r) notFound();
  const shop = await currentIdentity(user.companyId, r.branchId), m = my.repairs;
  const n = (v: number) => v.toLocaleString("en-US");
  const box = (on: boolean, name: string) => `${on ? "☒" : "☐"} ${name}`.replace(/ /g, "\u00a0"), other = otherLeft(r.leftWith);
  const rows: [string, string][] = [
    ["Vr. No", r.no], ["လက်ခံရရှိသည့်နေ့စွဲ", dateTime(r.takenIn)], ["အမည်", r.customer.name], ["ဆက်သွယ်ရန်ဖုန်း", r.customer.phone ?? ""],
    ["Model", r.device], ["IMEI", r.imei], ["အရောင်", r.colour], ["ပြုပြင်သည့်အကြောင်းအရာ", r.problem],
    ["စစ်ဆေးရရှိမှုအခြေအနေ", ([["YES", "Warranty"], ["NO", "No Warranty"], ["OTHER", "Other"]] as const).map(([k, v]) => box(r.warranty === k, v)).join("\u2003")],
    ["Accessory", [...LEFT_WITH.map((x) => box(r.leftWith.includes(x), m.left[x])), box(!!other, "Other") + (other && `: ${other}`)].join("\u2003")], ["ပျက်စီးမှုအမျိုးအစား", r.damage.map((x) => m.damage[x as keyof typeof m.damage]).join("၊ ")],
    ["ပြုပြင်သောပစ္စည်းအမည်", r.parts.map((p) => p.name).join("၊ ")], ["အတည်ပြုချက်", ""],
    ["ငွေပမာဏ", r.total > 0 ? n(r.total) : r.notRepaired ? "0" : "စစ်ဆေးပြီးမှ ဈေးပြောပါမည်"], ...(r.paid > 0 ? [["ပေးပြီးငွေ", n(r.paid)], ...(r.total > 0 ? [["ကျန်ငွေ", r.left > 0 ? n(r.left) : "0 (အားလုံးရှင်းပြီး)"]] : [])] as [string, string][] : []),
  ];
  const slip = (
    <div className="rc rc-thermal rc-80 rc-fs-normal rc-align-center rp-paper" lang="my">
      <header className="rc-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {shop.hasLogo && <img className="rc-logo" src="/api/company-logo" alt="" />}
        <div className="rc-name">{shop.companyName}</div>
        {shop.branchName && <div>{shop.branchName}</div>}
        {shop.phone && <div>{shop.phone}</div>}
        <b className="rc-note">ပစ္စည်းလက်ခံရရှိကြောင်းပြေစာ</b>
      </header>
      <hr className="rc-rule" />
      <dl className="rc-meta">{rows.map(([k, v]) => <div key={k} className={v.includes("☐") ? "rp-boxes" : undefined} style={{ display: "contents" }}><dt>{k}</dt><dd>{v || "…………………………"}</dd></div>)}</dl>
      <hr className="rc-rule" />
      <dl className="rc-meta rp-sign">
        <dt>လက်ခံသူလက်မှတ်</dt><dd>{r.takenBy ?? ""}</dd><dt>ပြုပြင်သူလက်မှတ်</dt><dd>{r.technician}</dd><dt>စစ်ဆေးသူလက်မှတ်</dt><dd /><dt>Customer Sign</dt><dd /><dt>Sign Date</dt><dd />
      </dl>
      <hr className="rc-rule" />
      <p className="rc-policy">Remark: Customer များ Service Center သို့ ပစ္စည်းလာအပ်သည့်နေ့မှစ၍ (၁)လအတွင်း မိမိပစ္စည်းကို လာယူပါ။ (၁)လကျော်လျှင် တာဝန်မယူပါ။</p>
    </div>
  );
  return (
    <>
      <TrailEnd steps={[{ label: r.no, href: `/repairs/${r.id}` }, { label: t("slip") }]} />
      <div className="noprint rc-page-bar"><PrintButton label={t("print")} /><Link href={`/repairs/${r.id}`} className="btn ghost tiny">{t("openRepair", { no: r.no })}</Link></div>
      <div className="rc-preview rc-preview-80 rc-page-preview">{slip}</div>
      <ReceiptPrintHost paper="80">{slip}</ReceiptPrintHost>
      {print === "1" && <AutoPrint />}
    </>
  );
}
