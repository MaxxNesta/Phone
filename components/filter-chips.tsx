"use client";

type Chip = { key: string; label: string; n: number };

/** The list's main chips, one at a time, in the Receivables look. The first is "all". */
export function StageChips({ label, items, value, onPick }: { label: string; items: Chip[]; value: string; onPick: (key: string) => void }) {
  return (
    <nav className="bal2-chips" aria-label={label}>
      {items.map((c) => (
        <button type="button" key={c.key} className={value === c.key ? "on" : ""} aria-pressed={value === c.key} onClick={() => onPick(c.key)}>
          {c.label}<small>{c.n}</small></button>
      ))}
    </nav>
  );
}

/** What else is true of a row. Several can be on: a row must have them all. */
export function MarkChips({ label, items, value, onChange }: { label: string; items: Chip[]; value: string[]; onChange: (keys: string[]) => void }) {
  if (!items.length) return null;
  return (
    <div className="dv-marks" role="group" aria-label={label}>
      <span>{label}</span>
      {items.map((c) => {
        const on = value.includes(c.key);
        return (
          <button type="button" key={c.key} className={on ? "on" : ""} aria-pressed={on} onClick={() => onChange(on ? value.filter((k) => k !== c.key) : [...value, c.key])}>
            {c.label} <b>{c.n}</b></button>
        );
      })}
    </div>
  );
}
