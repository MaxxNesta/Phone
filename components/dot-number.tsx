/**
 * A figure drawn in dots, 5×7 a character, for a headline number on a dark
 * card (the ledgers' "Owed to us", 2026-12-04). Digits, a point, a minus,
 * and the K / M / B of a short amount; anything else is left out. Read by
 * screen readers as its text.
 */
const GLYPH: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"], "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"], "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"], "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"], "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"], "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ".": ["000", "000", "000", "000", "000", "110", "110"], "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"], M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
};

export function DotNumber({ text, className }: { text: string; className?: string }) {
  const chars = text.split("").filter((c) => GLYPH[c]);
  const cell = 7, gap = 6;
  const w = Math.max(1, chars.reduce((t, c) => t + GLYPH[c][0].length * cell + gap, 0) - gap);
  let x = 0;
  return (
    <svg className={className} viewBox={`0 0 ${w} ${7 * cell}`} role="img" aria-label={text}>
      {chars.map((c, ci) => {
        const ox = x;
        x += GLYPH[c][0].length * cell + gap;
        return GLYPH[c].flatMap((row, ry) => row.split("").map((b, rx) => b === "1"
          ? <circle key={`${ci}-${ry}-${rx}`} cx={ox + rx * cell + cell / 2} cy={ry * cell + cell / 2} r={2.7} />
          : null));
      })}
    </svg>
  );
}
