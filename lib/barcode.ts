/**
 * Barcodes (0272): a product's own barcode plus the others it answers to,
 * and the Code 128 pattern a label prints. Client-safe.
 */

/** Whether a scan names this product: its barcode or one of its others. */
export function scans(i: { barcode?: string | null; barcodes?: string[] | null }, t: string) {
  return t !== "" && (i.barcode === t || (i.barcodes ?? []).includes(t));
}

// Code 128 bar/space widths for values 0–105, then the stop pattern.
const P = ("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 "
  + "122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 "
  + "322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 "
  + "132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 "
  + "332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 "
  + "142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 "
  + "212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 "
  + "211214 211232 2331112").split(" ");
export const CODE128_PATTERNS = P;

/**
 * Code 128 set B (printable ASCII): the module widths, bar first, start to
 * stop. Item codes (ACC-43781) and anything a person types fit set B.
 * ponytail: set B only; set C would make long all-digit codes ~40% shorter.
 */
export function code128(text: string): number[] {
  const vals = [...text].map((ch) => {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`"${ch}" cannot be printed in a barcode.`);
    return c - 32;
  });
  const check = vals.reduce((s, v, i) => s + v * (i + 1), 104) % 103;
  return [104, ...vals, check, 106].flatMap((v) => [...P[v]].map(Number));
}
