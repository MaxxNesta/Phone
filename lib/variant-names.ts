/**
 * A product name read as model + options (2026-12-16). "iphone 17 promax blue
 * 128 gb" and "iPhone 17 Pro Max 128 GB / Blue" are the same phone: the
 * company's own options (Settings → Variants) are found in the text, whole
 * words only, the longest first, one per attribute, and a piece of the name is
 * claimed once ("128 GB" is Storage before it is Memory: attributes come in
 * their sort order). What is left is the model. Pure, so the product import
 * (server) and the opening paste (browser) read names alike.
 */

export type SplitAttribute = { id: string; code?: string; identities?: string[] | null };
export type SplitOption = { id: string; attribute_id: string; name: string; code?: string; physical_value?: string | null };

/**
 * How shops here write the seeded SIM options (0121) in a product name
 * (Artharwaddy, 2026-12-19): "18Promax 1 Sim(512gb)" is 1 physical + eSIM,
 * "Dual Sim" is 2 physical. Keyed by attribute and option code, as every shop has them.
 */
const SHOP_SPELLINGS: Record<string, string[]> = {
  "SIM:PE": ["1 sim", "single sim"],
  "SIM:PP": ["dual sim", "dualsim", "2 sim"],
};

/** One model whether written "Pro Max" or "promax"; "+" counts as "plus", so Pro+ is never Pro (2026-12-19). */
export const squash = (t: string) => t.trim().toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");

const SEP = "[\\s\\-_/+.,]";

function patternOf(v: string): RegExp | null {
  const toks = v.match(/[a-z]+|[0-9]+/gi) ?? [];
  if (!toks.length) return null;
  // 128GB and 128 GB alike; Silver/White and LL/A keep a separator, so a stray "LLA" is no region.
  const body = toks.reduce((p, t, i) => p + (/\d/.test(toks[i - 1]) !== /\d/.test(t) ? SEP + "*" : SEP + "+") + t);
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, "i");
}

/** `identity` limits the options to those offered for it (Activation is for IMEI phones); omitted, all count. */
export function nameSplitter<O extends SplitOption>(attributes: SplitAttribute[], options: O[]) {
  const rank = new Map(attributes.map((a, i) => [a.id, i]));
  const attrCode = new Map(attributes.map((a) => [a.id, a.code]));
  const patterns = options.flatMap((o) =>
    [...new Set([o.name, o.physical_value, ...(SHOP_SPELLINGS[`${attrCode.get(o.attribute_id)}:${o.code}`] ?? [])]
      .filter(Boolean) as string[])].map((v) => ({ o, re: patternOf(v) })),
  ).filter((p): p is { o: O; re: RegExp } => p.re !== null && rank.has(p.o.attribute_id));

  return (text: string, identity?: string): { model: string; options: O[] } | null => {
    const allowed = new Set(attributes.filter((a) => !identity || !a.identities || a.identities.includes(identity)).map((a) => a.id));
    const found = patterns.filter((p) => allowed.has(p.o.attribute_id))
      .map((p) => ({ o: p.o, m: p.re.exec(text) }))
      .filter((f): f is { o: O; m: RegExpExecArray } => f.m !== null)
      .sort((x, y) => y.m[0].length - x.m[0].length || rank.get(x.o.attribute_id)! - rank.get(y.o.attribute_id)!);
    const taken: [number, number][] = []; const picked: O[] = [];
    for (const { o, m } of found) {
      const [a, b] = [m.index, m.index + m[0].length];
      if (picked.some((p) => p.attribute_id === o.attribute_id) || taken.some(([x, y]) => a < y && x < b)) continue;
      taken.push([a, b]); picked.push(o);
    }
    if (!picked.length) return null;
    let rest = text;
    for (const [a, b] of [...taken].sort((x, y) => y[0] - x[0])) rest = rest.slice(0, a) + " " + rest.slice(b);
    rest = rest.replace(/\(\s*\)|\[\s*\]/g, " ").replace(/\s[-–,/|]+(?=\s|$)/g, " ")
      .replace(/^[\s\-–,/|]+|[\s\-–,/|]+$/g, "").replace(/\s+/g, " ");
    return rest ? { model: rest, options: picked } : null;
  };
}

/**
 * Finds catalogue items by the shape of a name: same model (spelling aside)
 * and the same options, or, with no options in it, the same letters and
 * digits. More than one match is returned as choices, never guessed.
 */
export function shapeFinder<T extends { id: string; name: string }>(items: T[], attributes: SplitAttribute[], options: SplitOption[]) {
  const split = nameSplitter(attributes, options);
  const shape = (name: string) => {
    const p = split(name);
    return p ? `${squash(p.model)}|${p.options.map((o) => o.id).sort().join("+")}` : `|${squash(name)}`;
  };
  const by = new Map<string, T[]>();
  for (const i of items) { const k = shape(i.name); by.set(k, [...(by.get(k) ?? []), i]); }
  return (name: string): { hit?: T; choices?: T[] } => {
    if (!squash(name)) return {};
    const n = by.get(shape(name)) ?? [];
    return n.length === 1 ? { hit: n[0] } : n.length ? { choices: n } : {};
  };
}
