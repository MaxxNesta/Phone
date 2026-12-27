import type { useTranslations } from "next-intl";
import type { BoardGoods } from "@/lib/delivery-board";

type T = ReturnType<typeof useTranslations>;

/** "35 min", "2 hr 20 min", "3 days". */
export function tookWords(t: T, min: number) {
  if (min < 60) return t("min", { n: Math.max(1, min) });
  if (min < 48 * 60) { const h = Math.floor(min / 60), m = min % 60; return m ? t("hourMin", { h, m }) : t("hour", { n: h }); }
  return t("days", { n: Math.round(min / 1440) });
}

/** What a parcel holds: the product, and a chip for each unit, the biggest unit darkest. */
export function GoodsChips({ goods, t }: { goods: BoardGoods[]; t: T }) {
  if (!goods.length) return <>—</>;
  const shown = goods.slice(0, goods.length > 3 ? 2 : 3);
  return (
    <div className="dv-goods" title={goods.map((g) => `${g.item}: ${g.chips.map((c) => c.text).join(", ")}`).join("\n")}>
      {shown.map((g) => (
        <div key={g.item}><span>{g.item}</span>
          <span className="dv-chips">{g.chips.map((c) => <i key={c.text} data-size={c.size}>{c.text}</i>)}</span></div>
      ))}
      {goods.length > shown.length && <small>{t("moreProducts", { n: goods.length - shown.length })}</small>}
    </div>
  );
}

/** Four steps: waiting, on the road, at the customer, money in. */
export function Steps({ n, tone }: { n: number; tone: "go" | "bad" | "done" }) {
  return <span className={`dv-steps ${tone}`} aria-hidden="true">{[1, 2, 3, 4].map((i) => <i key={i} className={i <= n ? "on" : ""} />)}</span>;
}

/** Who carries it: two letters, dark for the shop's driver, pale for a courier. */
export function Face({ name, courier }: { name: string; courier?: boolean }) {
  const letters = name.replace(/\(.*?\)/g, "").trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return <span className={`dv-face${courier ? " courier" : ""}`} aria-hidden="true">{letters}</span>;
}
export const plainName = (name: string) => name.replace(/\s*\((driver|courier)\)\s*$/i, "");

/** A taped box, drawn. */
export function ParcelBox({ size = 72 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 80 80" aria-hidden="true" className="dv-box">
      <ellipse cx="40" cy="74" rx="32" ry="3.6" fill="#1D1D1F" opacity=".14" />
      <path d="M40 6 74 21 40 37 6 21Z" fill="#EBC08B" />
      <path d="M6 21 40 37V73L6 56Z" fill="#D39A58" />
      <path d="M74 21 40 37V73L74 56Z" fill="#B47839" />
      <path d="M20.5 14.6 54.5 30.2 61 27.1 27 11.700Z" fill="#F8E3C4" />
      <path d="M54.5 30.2 61 27.100V38L54.5 41Z" fill="#E6C393" />
      <path d="M11 34 25 40.700V54L11 47.100Z" fill="#fff" />
      <path d="M13.5 38 22.5 42.300M13.5 41.5 22.5 45.8" stroke="#1D1D1F" strokeWidth="1.5" />
      <path d="M13.5 45.2 19 47.9" stroke="#1F5FBF" strokeWidth="1.8" />
    </svg>
  );
}

/** A strip of till paper on its rail. */
export function Paper({ children, foot, label }: { children: React.ReactNode; foot?: React.ReactNode; label: string }) {
  return (
    <section className="dv-slot" aria-label={label}>
      <div className="dv-rail" aria-hidden="true" />
      <div className="dv-paper">{children}</div>
      {foot && <div className="dv-slot-foot">{foot}</div>}
    </section>
  );
}
