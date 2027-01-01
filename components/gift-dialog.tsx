"use client";

import { useEffect, useRef } from "react";
import { Gift } from "lucide-react";

/** Every line is free: not a sale, so it belongs on Give free. The person may still have a sale to add. */
export function GiftDialog({ open, canGive, transport, onGive, onStay }: { open: boolean; canGive: boolean; transport: boolean; onGive: () => void; onStay: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className="confirm" aria-labelledby="gift-title"
      onCancel={(e) => { e.preventDefault(); onStay(); }}
      onClick={(e) => { if (e.target === ref.current) onStay(); }}>
      <div className="confirm-panel">
        <div className="confirm-icon adv-dialog-icon" aria-hidden="true"><Gift size={19} strokeWidth={2.25} /></div>
        <h2 id="gift-title" className="confirm-title">This is not a sale yet</h2>
        <p className="confirm-detail">
          Everything here is free. {canGive ? "Goods given for nothing go on Give free, and what you typed comes with you."
            : "Goods given for nothing go on Give free: ask whoever looks after stock to do it."}
        </p>
        {transport && <p className="confirm-detail">Is the customer paying for transport? Stay here and type the transport charge: the invoice then bills only that.</p>}
        <div className="confirm-actions">
          <button type="button" className={canGive ? "ghost" : undefined} onClick={onStay}>No, I will add a sale</button>
          {canGive && <button type="button" onClick={onGive}>Go to Give free</button>}
        </div>
      </div>
    </dialog>
  );
}
