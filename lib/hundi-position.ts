const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** Where a hundi agent stands (0282): what it holds for the shop, less what the shop owes it. */
export function hundiPosition(a: { held: number; owed: number }) {
  const net = a.held - a.owed;
  return Math.abs(net) < 0.005 ? "Nothing held or owed" : net > 0 ? `Holds ${fmt(net)} K for you` : `You owe ${fmt(-net)} K`;
}

/** Where a Non-trade person stands (0290): what they owe the shop, less what the shop owes them. */
export const positionText = (net: number) =>
  Math.abs(net) < 0.005 ? "Nothing owed either way" : net > 0 ? `Owes you ${fmt(net)} K` : `You owe ${fmt(-net)} K`;
