/** Letter tiles, as the customer ledger draws them: two initials on a soft pastel. */
export const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];

export const initials = (name: string) =>
  name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";

/** The same pastel for the same customer everywhere. */
export const hueFor = (seed: string) => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return HUE[Math.abs(h) % HUE.length];
};
