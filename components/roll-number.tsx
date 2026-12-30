/**
 * An amount whose digits roll to the new figure when it changes, like a
 * counter. The digits are drawn by CSS from --d; the text itself is there for
 * screen readers and for copying. Drawn right on the server: nothing moves on
 * first load.
 */
export function RollNumber({ value }: { value: string }) {
  const chars = [...value];
  return (
    <span className="roll">
      <span className="visually-hidden">{value}</span>
      <span className="roll-face" aria-hidden="true">
        {chars.map((c, i) => {
          // Counted from the right, so units stay units when a digit is added or lost.
          const key = chars.length - i;
          return /\d/.test(c) ? <i key={key} className="roll-d" style={{ "--d": c } as React.CSSProperties} /> : <i key={`s${key}`} data-c={c} className="roll-s" />;
        })}
      </span>
    </span>
  );
}
