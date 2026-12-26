import type { Goods } from "@/lib/pack-split";

/** What a parcel or an invoice holds: each product once, with its units as sold, "2 PKT · 1 BOX · 5 PCS". */
export function GoodsCell({ goods }: { goods: Goods[] }) {
  const by = new Map<string, string[]>();
  for (const g of goods) by.set(g.item, [...(by.get(g.item) ?? []), g.counted]);
  const all = [...by];
  if (!all.length) return <>—</>;
  return (
    <span title={all.map(([item, n]) => `${item}: ${n.join(" · ")}`).join("\n")}>
      {all.slice(0, 2).map(([item, n]) => <span key={item} className="goods-line">{item}<span className="subline">{n.join(" · ")}</span></span>)}
      {all.length > 2 && <span className="subline">+{all.length - 2}</span>}
    </span>
  );
}
