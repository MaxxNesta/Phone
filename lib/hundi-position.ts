const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** Where a hundi agent stands (0282): what it holds for the shop, less what the shop owes it. */
export function hundiPosition(a: { held: number; owed: number }) {
  const net = a.held - a.owed;
  return Math.abs(net) < 0.005 ? "Nothing held or owed" : net > 0 ? `Holds ${fmt(net)} K for you` : `You owe ${fmt(-net)} K`;
}
