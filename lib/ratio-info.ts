import type { RatioKey, RatioWindow } from "./financial-ratios";

export type Kind = "x" | "pct" | "times";

/** Every ratio once: what it is called, how it reads, and the two figures it divides. */
export const RATIO: Record<RatioKey, {
  label: string; kind: Kind; lowerIsBetter?: boolean; formula: string; meaning: string;
  parts: (w: RatioWindow) => [number, number];
}> = {
  current: { label: "Current ratio", kind: "x", formula: "Current assets ÷ current liabilities",
    meaning: "Compares current assets to current liabilities.", parts: (w) => [w.currentAssets, w.currentLiabilities] },
  quick: { label: "Quick ratio", kind: "x", formula: "(Current assets − inventory) ÷ current liabilities",
    meaning: "Short-term obligations met from the most liquid assets, inventory excluded.",
    parts: (w) => [w.currentAssets - w.inventory, w.currentLiabilities] },
  cash: { label: "Cash ratio", kind: "x", formula: "Cash and bank ÷ current liabilities",
    meaning: "Short-term liabilities paid off with cash and cash equivalents.", parts: (w) => [w.cash, w.currentLiabilities] },
  absolute: { label: "Absolute liquidity ratio", kind: "x", formula: "(Cash + marketable securities) ÷ current liabilities",
    meaning: "Short-term liabilities covered by cash and marketable securities. The chart holds no short-term investments, so it equals the cash ratio until one is added under 13.",
    parts: (w) => [w.cash, w.currentLiabilities] },
  receivableTurnover: { label: "Receivable turnover", kind: "times", formula: "Net sales ÷ average receivable",
    meaning: "How efficiently receivables are collected: sales made per kyat owed.", parts: (w) => [w.netSales, w.avgReceivable] },
  debtorsTurnover: { label: "Debtors turnover", kind: "times", formula: "Cash collected from customers ÷ average receivable",
    meaning: "How many times receivables were turned into cash in the period.", parts: (w) => [w.collected, w.avgReceivable] },
  creditorsTurnover: { label: "Creditors turnover", kind: "times", formula: "Supplier bills ÷ average payable",
    meaning: "How quickly suppliers are paid. Lower means longer credit is being used.", lowerIsBetter: true,
    parts: (w) => [w.creditPurchases, w.avgPayable] },
  grossMargin: { label: "Gross profit margin", kind: "pct", formula: "Gross profit ÷ net sales",
    meaning: "What is left of each sale after the cost of the goods.", parts: (w) => [w.grossProfit, w.netSales] },
  operatingMargin: { label: "Operating margin", kind: "pct", formula: "Operating profit ÷ net sales",
    meaning: "Profit from trading after running costs, before interest and other income.", parts: (w) => [w.operatingProfit, w.netSales] },
  netMargin: { label: "Earning margin", kind: "pct", formula: "Net profit ÷ net sales",
    meaning: "The share of revenue that becomes profit after all expenses.", parts: (w) => [w.netProfit, w.netSales] },
  roa: { label: "Return on assets (ROA)", kind: "pct", formula: "Net profit ÷ average total assets",
    meaning: "Profit earned on everything the business holds.", parts: (w) => [w.netProfit, w.avgAssets] },
  roe: { label: "Return on equity (ROE)", kind: "pct", formula: "Net profit ÷ average equity",
    meaning: "The return generated on the owners' equity.", parts: (w) => [w.netProfit, w.avgEquity] },
  roi: { label: "Return on investment (ROI)", kind: "pct", formula: "Net profit ÷ average (equity + debt)",
    meaning: "Profit against all the money invested, the owners' and the lenders'.", parts: (w) => [w.netProfit, w.avgCapital] },
  debtToEquity: { label: "Debt to equity", kind: "x", lowerIsBetter: true, formula: "Debt ÷ equity",
    meaning: "Total borrowing compared with the owners' equity. Debt is the loans under 23.", parts: (w) => [w.debt, w.equity] },
  debtToAssets: { label: "Debt to assets", kind: "x", lowerIsBetter: true, formula: "Debt ÷ total assets",
    meaning: "The share of the assets financed by borrowing.", parts: (w) => [w.debt, w.totalAssets] },
  liabilitiesToEquity: { label: "Liabilities to equity", kind: "x", lowerIsBetter: true, formula: "Total liabilities ÷ equity",
    meaning: "Everything owed, borrowing and suppliers alike, against equity.", parts: (w) => [w.totalLiabilities, w.equity] },
  interestCover: { label: "Interest cover", kind: "x", formula: "Operating profit ÷ interest expense",
    meaning: "How many times operating profit covers the interest due. Interest is posted to the Finance Costs group (69).",
    parts: (w) => [w.operatingProfit, w.interest] },
  financialLeverage: { label: "Financial leverage", kind: "x", lowerIsBetter: true, formula: "Average total assets ÷ average equity",
    meaning: "How far borrowed money finances the operations.", parts: (w) => [w.avgAssets, w.avgEquity] },
  operatingLeverage: { label: "Operating leverage", kind: "x", lowerIsBetter: true, formula: "Gross profit ÷ operating profit",
    meaning: "How much a change in sales moves operating profit: the weight of fixed costs. Cost of sales is taken as the variable cost, expenses as the fixed.",
    parts: (w) => [w.grossProfit, w.operatingProfit] },
};

export type Health = "ok" | "watch" | "weak";

/**
 * Rule-of-thumb ranges, not targets: where a ratio reads healthy, worth
 * watching, or weak. `good` and `watch` are the marks, on the ratio's own
 * scale; lower-is-better ratios count down to them. Returns are a year's
 * worth, so they are scaled to the period's length before comparing. The
 * turnovers and operating leverage have no fair general mark and carry none.
 */
export const MARK: Partial<Record<RatioKey, { good: number; watch: number; perYear?: true }>> = {
  current: { good: 1.5, watch: 1 },
  quick: { good: 1, watch: 0.7 },
  cash: { good: 0.5, watch: 0.2 },
  absolute: { good: 0.5, watch: 0.2 },
  grossMargin: { good: 5, watch: 2 },
  operatingMargin: { good: 3, watch: 1 },
  netMargin: { good: 3, watch: 1 },
  roa: { good: 8, watch: 4, perYear: true },
  roe: { good: 15, watch: 8, perYear: true },
  roi: { good: 10, watch: 5, perYear: true },
  debtToEquity: { good: 0.5, watch: 1 },
  debtToAssets: { good: 0.4, watch: 0.6 },
  liabilitiesToEquity: { good: 1, watch: 2 },
  interestCover: { good: 3, watch: 1.5 },
  financialLeverage: { good: 2, watch: 3 },
};

/** The marks for a window of `days` days: returns scaled from a year. */
export function markFor(k: RatioKey, days: number) {
  const m = MARK[k];
  if (!m) return null;
  const f = m.perYear ? Math.max(1, days) / 365 : 1;
  return { good: m.good * f, watch: m.watch * f };
}

export function health(k: RatioKey, v: number | null, days: number): Health | null {
  const m = markFor(k, days);
  if (!m || v === null) return null;
  const lower = !!RATIO[k].lowerIsBetter;
  if (lower ? v <= m.good : v >= m.good) return "ok";
  return (lower ? v <= m.watch : v >= m.watch) ? "watch" : "weak";
}
