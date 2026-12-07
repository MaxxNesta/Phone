/** Small helpers shared by the follow-up pages (0254). */

export const money = (n: number) => Math.round(n).toLocaleString("en-US");
export const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
/** "Today", "Tomorrow", "Yesterday", "3 days ago" / "Mon 14 Dec". */
export function dayLabel(today: string, d: string) {
  const n = Math.round((Date.parse(d.slice(0, 10)) - Date.parse(today)) / 86_400_000);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  if (n < 0 && n > -14) return `${-n} days late`;
  return new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
export function ago(d: string | Date | null) {
  if (!d) return "Never";
  const n = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return n <= 0 ? "Today" : n === 1 ? "Yesterday" : n < 60 ? `${n} days ago` : `${Math.round(n / 30)} months ago`;
}
export const KIND_LABEL: Record<string, [string, string]> = {
  OVERDUE: ["Overdue", "co"], PROMISE: ["Promise due", "bl"], BROKEN: ["Broken promise", "co"],
  SLIPPING: ["Slipping", "gr"], CALLBACK: ["Call back", "gr"], OTHER: ["Follow-up", "gr"],
};
export const METHOD_LABEL: Record<string, string> = { CASH: "Cash", KBZPAY: "KBZPay", WAVEPAY: "WavePay", AYAPAY: "AYA Pay", CBPAY: "CB Pay", BANK: "Bank", OTHER: "Other" };
