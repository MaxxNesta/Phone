// The Sales report opens on 1 January: a range of one or two days has no quarter marks to label (2027-01-01).
//   npx tsx scripts/test-sales-chart-first-days.mts
import React, { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { OverviewCard, WeekHeat } from "../components/sales-report-charts";

(globalThis as { React?: unknown }).React = React; // tsx turns JSX into React.createElement
const now = { net: 0, units: 0, profit: 0, marginPct: null };
let bad = 0;
for (const n of [0, 1, 2, 3, 4, 5, 31]) for (const cmp of [false, true]) {
  const days = Array.from({ length: n }, (_, i) => ({ day: `2027-01-${String(i + 1).padStart(2, "0")}`, revenue: i * 1000, profit: i * 100, units: i, customers: i }));
  let said = "drawn";
  try { renderToString(h(OverviewCard as never, { days, prev: cmp ? days : [], unit: "day", cmp, seeCost: true, waiting: null, now, before: now, saturdayHref: null, itemHref: "/" } as never)); renderToString(h(WeekHeat as never, { days } as never)); }
  catch (e) { said = (e as Error).message; }
  if (said !== "drawn") bad++;
  console.log(`  ${said === "drawn" ? "PASS" : "FAIL"}  ${n} days${cmp ? " against the days before" : ""}${said === "drawn" ? "" : `   (${said})`}`);
}
console.log(bad ? `${bad} FAILED` : "all passed");
process.exit(bad ? 1 : 0);
