"use client";

/**
 * The aging strip: one bar, cut by band, and a tile per band under it.
 *
 * Every piece is a button. Picking a band narrows whatever list the page
 * hangs under it; picking it again lets go. Shared by AR/AP aging and
 * inventory aging so the two read the same way.
 */
export type StripBand = {
  key: string;
  label: string;
  /** "31–60 days", beside the label, where the label alone is a name. */
  range?: string;
  /** The band colour, and the darker reading for text on white. */
  band: string;
  ink: string;
  amount: number;
  /** The figure the tile leads with, already formatted. */
  value: string;
  /** The small line under it: share, count. */
  note: string;
};

export function AgingStrip({ bands, pick, onPick, label }: {
  bands: StripBand[];
  pick: string | null;
  onPick: (key: string | null) => void;
  label: string;
}) {
  const total = bands.reduce((t, b) => t + b.amount, 0);
  const toggle = (k: string) => onPick(pick === k ? null : k);
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);
  return (
    <>
      <div className="ax-strip" role="group" aria-label={label}>
        {total > 0 ? bands.filter((b) => b.amount > 0).map((b) => (
          <button key={b.key} type="button" className="ax-seg" aria-pressed={pick === b.key}
            data-dim={(pick !== null && pick !== b.key) || undefined}
            style={{ background: b.band, flexGrow: b.amount }} onClick={() => toggle(b.key)}
            title={`${b.label}${b.range ? ` (${b.range})` : ""}: ${b.value}, ${pct(b.amount)}%`}
            aria-label={`${b.label}, ${b.value}, ${pct(b.amount)} percent`} />
        )) : <span className="ax-seg ax-seg-empty" aria-hidden="true" />}
      </div>
      <div className="ax-tiles" style={{ ["--n" as string]: bands.length }}>
        {bands.map((b) => (
          <button key={b.key} type="button" className="ax-tile" aria-pressed={pick === b.key} disabled={!b.amount}
            data-dim={(pick !== null && pick !== b.key) || undefined}
            style={{ ["--b" as string]: b.band, ["--t" as string]: b.ink }} onClick={() => toggle(b.key)}>
            <span className="ax-tile-k"><i aria-hidden="true" />{b.label}{b.range && <small>{b.range}</small>}</span>
            <span className="ax-tile-v">{b.amount ? b.value : "—"}</span>
            <span className="ax-tile-s">{b.amount ? b.note : "Nothing here"}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** A row's own mix: a thin strip under its name, in the same colours. */
export function AgingMix({ parts }: { parts: { band: string; amount: number }[] }) {
  const sum = parts.reduce((t, p) => t + p.amount, 0);
  if (sum <= 0) return null;
  return (
    <span className="ax-mix" aria-hidden="true">
      {parts.map((p, i) => p.amount > 0 && <i key={i} style={{ background: p.band, flexGrow: p.amount / sum }} />)}
    </span>
  );
}

/** Downloads rows as a CSV file, from the browser. */
export function downloadCsv(filename: string, header: string[], rows: (string | number)[][]) {
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const text = [header, ...rows].map((r) => r.map(cell).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
