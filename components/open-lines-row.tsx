"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";

/** A table row that opens to more rows of the same table, as on Receivables. `lines` are those rows; `what` names them for a screen reader. */
export function OpenLinesRow({ what, lines, children }: { what: string; lines: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className={`link bal-row${open ? " open" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button")) setOpen(!open); }}>
        <td className="bal-chev">
          <button type="button" className="ax-exp" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${what}`} onClick={() => setOpen(!open)}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </td>
        {children}
      </tr>
      {open && lines}
    </>
  );
}
