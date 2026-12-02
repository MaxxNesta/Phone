"use client";

import { useEffect, useRef, useState } from "react";

/** Three significant figures, as the big numbers read: 3.21B, 56.6M, 368M. */
const short = (n: number) => { const a = Math.abs(n), u = a >= 1e9 ? [1e9, "B"] as const : a >= 1e6 ? [1e6, "M"] as const : a >= 1e4 ? [1e3, "K"] as const : null;
  const v = u ? n / u[0] : 0; return u ? `${Math.abs(v) >= 999.5 ? v.toFixed(0) : v.toPrecision(3)}${u[1]}` : Math.round(n).toLocaleString("en-US"); };

/**
 * Where the money went (2026-12-02): revenue into cost of sales and gross
 * profit, then gross profit drawn magnified into expenses and net profit (or,
 * at a loss, gross profit and the loss together paying the expenses). The
 * magnification is printed ("shown ×44"), because in a phone shop cost of sales
 * is most of revenue and the profit bands would otherwise be hairlines.
 * Drawn to the card's real width so text stays 12-14px at any size.
 */
export function ExecSankey({ rev, cogs, exp }: { rev: number; cogs: number; exp: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const gp = rev - cogs, net = gp - exp;
  const H = 330, top = 42, bot = 30, ch = H - top - bot, nw = 10;
  const pct = (v: number) => (rev ? `${((v / rev) * 100).toFixed(1)}%` : "");
  const narrow = w < 560, labelW = narrow ? 104 : 150, plot = Math.max(0, w - labelW);
  const x0 = 0, x1 = plot * (narrow ? 0.42 : 0.36), x2 = plot * (narrow ? 0.62 : 0.6), x3 = plot - nw;
  const band = (xa: number, a0: number, a1: number, xb: number, b0: number, b1: number) => {
    const m = (xa + xb) / 2;
    return `M${xa},${a0} C${m},${a0} ${m},${b0} ${xb},${b0} L${xb},${b1} C${m},${b1} ${m},${a1} ${xa},${a1} Z`;
  };
  const node = (x: number, y: [number, number], cls: string) =>
    <rect x={x} y={y[0]} width={nw} height={Math.max(2, y[1] - y[0])} rx={2} className={cls} />;

  let body: React.ReactNode = null;
  if (w > 0 && rev > 0) {
    const k1 = ch / rev;
    const costH = Math.min(ch, Math.max(0, cogs) * k1);
    const yRev: [number, number] = [top, top + ch];
    const yCost: [number, number] = [top, top + costH];
    const yGp: [number, number] = [top + costH, top + ch];
    const midCost = (x0 + nw + x1) / 2;
    const left = (
      <>
        <path d={band(x0 + nw, yCost[0], yCost[1], x1, yCost[0], yCost[1])} className="out faint" />
        {gp > 0 && <path d={band(x0 + nw, yGp[0], yGp[1], x1, yGp[0], yGp[1])} className="keep strong" />}
        {node(x0, yRev, "n-rev")}{node(x1, yCost, "n-out")}{gp > 0 && node(x1, yGp, "n-keep")}
        <text x={x0} y={top - 24}>Revenue</text><text className="v" x={x0} y={top - 7}>{short(rev)}</text>
        <text x={midCost} y={(yCost[0] + yCost[1]) / 2 - 10} textAnchor="middle">Cost of sales</text>
        <text className="v" x={midCost} y={(yCost[0] + yCost[1]) / 2 + 8} textAnchor="middle">{short(cogs)}</text>
        <text className="s" x={midCost} y={(yCost[0] + yCost[1]) / 2 + 24} textAnchor="middle">{narrow ? pct(cogs) : `${pct(cogs)} of revenue`}</text>
        {gp > 0 && <text className="s" x={midCost} y={yGp[1] + 18} textAnchor="middle">Gross profit {pct(gp)}</text>}
      </>
    );
    if (gp <= 0) {
      body = left;
    } else {
      // Stage 2: gross profit magnified. At a loss the expenses exceed it, and the loss makes up the rest.
      const base = Math.max(gp, exp), Z = Math.min(ch * 0.78, 210), k2 = Z / base, gap = 14;
      const zoom = Math.round(k2 / k1);
      const yZ: [number, number] = [top + ch - gp * k2, top + ch];
      if (net >= 0) {
        const hNet = net * k2, hExp = exp * k2;
        const yNet: [number, number] = [yZ[0] - gap / 2, yZ[0] - gap / 2 + hNet];
        const yExp: [number, number] = [yNet[1] + gap, yNet[1] + gap + hExp];
        const mid = (y: [number, number]) => (y[0] + y[1]) / 2;
        body = (
          <>
            {left}
            <path d={band(x1 + nw, yGp[0], yGp[1], x2, yZ[0], yZ[1])} className="keep zoom" />
            <path d={band(x2 + nw, yZ[0], yZ[0] + hNet, x3, yNet[0], yNet[1])} className="keep" />
            {hExp > 0 && <path d={band(x2 + nw, yZ[0] + hNet, yZ[1], x3, yExp[0], yExp[1])} className="out" />}
            {node(x2, yZ, "n-keep")}{node(x3, yNet, "n-keep")}{hExp > 0 && node(x3, yExp, "n-out")}
            <text x={x2} y={yZ[0] - 24}>Gross profit</text><text className="v" x={x2} y={yZ[0] - 7}>{short(gp)}</text>
            <text className="s" x={narrow ? x2 : x2 + 92} y={narrow ? yZ[0] - 42 : yZ[0] - 7}>shown ×{zoom}</text>
            <text x={x3 + nw + 10} y={mid(yNet) - 6}>Net profit</text><text className="v" x={x3 + nw + 10} y={mid(yNet) + 12}>{short(net)}</text>
            <text className="s" x={x3 + nw + 10} y={mid(yNet) + 28}>{pct(net)}</text>
            {hExp > 0 && <><text x={x3 + nw + 10} y={mid(yExp) - 2}>Expenses</text><text className="v" x={x3 + nw + 10} y={mid(yExp) + 15}>{short(exp)}</text></>}
          </>
        );
      } else {
        const hGp = gp * k2, hLoss = -net * k2;
        const yExp: [number, number] = [top + ch - exp * k2, top + ch];
        const yLoss: [number, number] = [top + ch - hLoss, top + ch];
        const yZt: [number, number] = [yExp[0] - gap, yExp[0] - gap + hGp];
        body = (
          <>
            {left}
            <path d={band(x1 + nw, yGp[0], yGp[1], x2, yZt[0], yZt[1])} className="keep zoom" />
            <path d={band(x2 + nw, yZt[0], yZt[1], x3, yExp[0], yExp[0] + hGp)} className="keep" />
            <path d={band(x2 + nw, yLoss[0], yLoss[1], x3, yExp[0] + hGp, yExp[1])} className="out" />
            {node(x2, yZt, "n-keep")}{node(x2, yLoss, "n-out")}{node(x3, yExp, "n-out")}
            <text x={x2} y={yZt[0] - 24}>Gross profit</text><text className="v" x={x2} y={yZt[0] - 7}>{short(gp)}</text>
            <text className="s" x={narrow ? x2 : x2 + 92} y={narrow ? yZt[0] - 42 : yZt[0] - 7}>shown ×{zoom}</text>
            <text className="s" x={x2 - 6} y={yLoss[1] + 18} textAnchor="end">Net loss {short(-net)}</text>
            <text x={x3 + nw + 10} y={(yExp[0] + yExp[1]) / 2 - 2}>Expenses</text>
            <text className="v" x={x3 + nw + 10} y={(yExp[0] + yExp[1]) / 2 + 15}>{short(exp)}</text>
          </>
        );
      }
    }
  }
  return (
    <div className="ex-sk" ref={box} role="img"
      aria-label={`Revenue ${short(rev)}: cost of sales ${short(cogs)}, gross profit ${short(gp)}; expenses ${short(exp)}, net ${net >= 0 ? "profit" : "loss"} ${short(Math.abs(net))}`}>
      {rev > 0 ? <svg width={w} height={H}>{body}</svg> : <p className="hrx-sub">No revenue was posted in this period.</p>}
    </div>
  );
}
