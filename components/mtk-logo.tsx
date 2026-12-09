/**
 * The MTK monogram (2026-12-09, from the owner's logo): an M whose middle
 * stroke is also the stem of a K, the K's lower arm ending in a gold
 * six-pointed flower with small stars at its tips. Drawn as plain shapes so
 * it stays sharp at any size; the strokes are clipped flat at the top and
 * bottom like the original lettering. Tones: forest green on light, black,
 * or cream on dark.
 */
const TONES = { green: "#1E4B36", black: "#141414", cream: "#F3EBD8" } as const;
const GOLD = "#D9AE45";

/** A five-pointed star centred on (x, y). */
function star(x: number, y: number, r: number) {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    pts.push(`${(x + rr * Math.cos(a)).toFixed(2)},${(y + rr * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(" ");
}

export function MtkLogo({ size = 48, tone = "green", title = "MTK" }: { size?: number; tone?: keyof typeof TONES; title?: string }) {
  const ink = TONES[tone];
  const cx = 87, cy = 80; // the flower
  const arms = Array.from({ length: 6 }, (_, i) => (i * Math.PI) / 3 - Math.PI / 2);
  return (
    <svg width={size} height={(size * 110) / 120} viewBox="0 0 120 110" role="img" aria-label={title}>
      <title>{title}</title>
      <defs><clipPath id="mtk-box"><rect x="0" y="4" width="120" height="102" /></clipPath></defs>
      <g clipPath="url(#mtk-box)" stroke={ink} strokeWidth="11" strokeLinecap="butt" fill="none">
        <path d="M12 0 V110" />
        <path d="M108 0 V110" />
        <path d="M6 -2 L56 56" />
        <path d="M114 -2 L50 58" />
        <path d="M53 48 V110" />
        <path d="M54 58 L84 78" />
      </g>
      <g fill={GOLD} stroke="none">
        {arms.map((a, i) => (
          <g key={i}>
            <path d={`M${cx} ${cy} L${(cx + 12 * Math.cos(a - 0.14)).toFixed(2)} ${(cy + 12 * Math.sin(a - 0.14)).toFixed(2)} L${(cx + 12 * Math.cos(a + 0.14)).toFixed(2)} ${(cy + 12 * Math.sin(a + 0.14)).toFixed(2)} Z`} />
            <polygon points={star(cx + 16.5 * Math.cos(a), cy + 16.5 * Math.sin(a), 5.2)} />
            <polygon points={star(cx + 9 * Math.cos(a + Math.PI / 6), cy + 9 * Math.sin(a + Math.PI / 6), 2.5)} />
          </g>
        ))}
        <circle cx={cx} cy={cy} r="6" />
      </g>
      <circle cx={cx} cy={cy} r="2.6" fill={ink} />
    </svg>
  );
}
