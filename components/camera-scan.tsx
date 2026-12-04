"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { imeiCheckOk, imeiFromImeisv } from "@/lib/imei";

/** One phone found on a box: its IMEI, and the second when the box carries two. */
export type FoundPhone = { imei: string; imei2?: string };

/** The IMEI in a barcode's text, or null: 15 digits that pass the check digit, or the IMEI behind an IMEISV. */
export function imeiIn(text: string): string | null {
  // Whole numbers only: a 15-digit stretch inside a 32-digit EID is not an IMEI.
  for (const d of (text.match(/\d+/g) ?? []).filter((x) => x.length === 15 || x.length === 16)) {
    if (d.length === 15 && imeiCheckOk(d)) return d;
    const fromSv = imeiFromImeisv(d);
    if (fromSv) return fromSv;
  }
  return null;
}

type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string; boundingBox: DOMRectReadOnly }[]> };

/**
 * IMEIs from the barcodes on a box, through the phone's camera (2026-12-04).
 * Only real IMEIs are kept: serial numbers, EIDs and part codes on the same
 * label fail the check digit and are skipped. Where the browser reads
 * barcodes itself (Chrome on Android) every code in the frame is read at once,
 * so a dual-SIM box's two IMEIs arrive together, top one first, as one phone;
 * elsewhere (iPhone Safari) ZXing reads one code at a time, loaded only then.
 * Nothing leaves the phone.
 */
export function CameraScan({ pairs, onAdd, onClose }: {
  /** The form takes a second IMEI: two read off one box at once are one phone. */
  pairs: boolean;
  onAdd: (found: FoundPhone[]) => void;
  onClose: () => void;
}) {
  const dlg = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [found, setFound] = useState<FoundPhone[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    dlg.current?.showModal();
    let stopped = false, stop = () => {};
    const seen = new Set<string>();
    const take = (imeis: string[]) => {
      const fresh = imeis.filter((i) => !seen.has(i));
      if (!fresh.length) return;
      fresh.forEach((i) => seen.add(i));
      navigator.vibrate?.(40);
      setFound((f) => [...f, ...(pairs && fresh.length >= 2
        ? [{ imei: fresh[0], imei2: fresh[1] }, ...fresh.slice(2).map((imei) => ({ imei }))]
        : fresh.map((imei) => ({ imei })))]);
    };
    const why = (e: unknown) => {
      const name = (e as { name?: string })?.name;
      setProblem(name === "NotAllowedError" ? "The camera is blocked. Allow camera access for this site in the browser's settings, then try again."
        : name === "NotFoundError" ? "This device has no camera."
        : "The camera could not start. Close other apps using it and try again.");
    };

    (async () => {
      const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
      if (Native) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
          if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
          const v = video.current!;
          v.srcObject = stream;
          await v.play();
          const detector = new Native({ formats: ["code_128", "code_39", "ean_13", "qr_code", "data_matrix"] });
          const timer = setInterval(async () => {
            if (v.readyState < 2) return;
            try {
              const codes = await detector.detect(v);
              // Top to bottom, as printed: IMEI 1 sits above IMEI 2 on a label.
              take(codes.sort((a, b) => a.boundingBox.y - b.boundingBox.y).map((c) => imeiIn(c.rawValue)).filter((x): x is string => !!x));
            } catch { /* a frame it could not read */ }
          }, 250);
          stop = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); };
        } catch (e) { why(e); }
        return;
      }
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (stopped) return;
        const controls = await new BrowserMultiFormatReader().decodeFromConstraints(
          { video: { facingMode: "environment" }, audio: false }, video.current!,
          (result) => { const i = result && imeiIn(result.getText()); if (i) take([i]); });
        if (stopped) controls.stop(); else stop = () => controls.stop();
      } catch (e) { why(e); }
    })();
    return () => { stopped = true; stop(); };
  }, [pairs]);

  const n = found.length;
  return (
    <dialog ref={dlg} className="camscan" aria-labelledby="camscan-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="camscan-head">
        <Camera size={17} aria-hidden="true" /><strong id="camscan-title">Scan IMEI barcodes</strong>
        <button type="button" className="camscan-x" aria-label="Close the camera" onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="camscan-view">
        <video ref={video} playsInline muted autoPlay aria-label="Camera" />
        <span className="camscan-frame" aria-hidden="true" />
        {problem && <p className="camscan-problem" role="alert">{problem}</p>}
      </div>
      <p className="camscan-hint" aria-live="polite">
        {n ? `${n} phone${n === 1 ? "" : "s"} found. Keep going, box by box.` : "Hold the barcodes on the box inside the frame. Serial numbers and other codes are skipped."}
      </p>
      {n > 0 && (
        <ul className="camscan-found">
          {found.map((f) => <li key={f.imei} className="m">{f.imei}{f.imei2 ? ` / ${f.imei2}` : ""}</li>)}
        </ul>
      )}
      <div className="camscan-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!n} onClick={() => onAdd(found)}>Add {n || ""} {n === 1 ? "phone" : "phones"}</button>
      </div>
    </dialog>
  );
}
