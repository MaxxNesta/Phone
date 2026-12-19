"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapPin } from "lucide-react";

/** Set by signIn; read once here, so the welcome plays after a sign-in and not on every page. */
const COOKIE = "mtk_welcome";
const HOLD = 5200;
type Phase = "off" | "seed" | "open" | "close";

/**
 * The branch label in the top bar, and the welcome after sign-in (owner chose
 * option A of the preview, 2026-12-19): a small island drops in under the top
 * bar, opens to "Good afternoon, Thida / Admin · Pyin Oo Lwin only", closes,
 * and the branch label glows to show where the branch always lives. Clicking
 * the label plays it again.
 */
export function WelcomeIsland({ name, initials, branch, summary, greet, showAgain }: {
  name: string; initials: string; branch: string; summary: string;
  greet: [string, string, string]; showAgain: string;
}) {
  const [phase, setPhase] = useState<Phase>("off");
  const [pulse, setPulse] = useState(false);
  const [hour, setHour] = useState(12);
  // One box mutated in place, so a cleanup always clears the timers running now.
  const timers = useRef({ list: [] as number[] });
  // Read the cookie once: React may start an effect twice in development.
  const wanted = useRef<boolean | null>(null);

  const play = useCallback(() => {
    const box = timers.current;
    box.list.forEach(clearTimeout);
    box.list.length = 0;
    const at = (ms: number, fn: () => void) => { box.list.push(window.setTimeout(fn, ms)); };
    setHour(new Date().getHours());
    setPulse(false);
    // Reduce Motion: the note simply appears, stays a while, and goes.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPhase("open");
      at(HOLD + 1500, () => setPhase("off"));
      return;
    }
    setPhase("off");
    at(30, () => setPhase("seed"));
    at(420, () => setPhase("open"));
    at(420 + HOLD, () => setPhase("close"));
    at(420 + HOLD + 520, () => { setPhase("off"); setPulse(true); });
    at(420 + HOLD + 520 + 2900, () => setPulse(false));
  }, []);

  useEffect(() => {
    if (wanted.current === null) {
      wanted.current = document.cookie.split("; ").includes(`${COOKIE}=1`);
      if (wanted.current) document.cookie = `${COOKIE}=; path=/; max-age=0; samesite=lax`;
    }
    if (wanted.current) play();
    const box = timers.current;
    return () => box.list.forEach(clearTimeout);
  }, [play]);

  const words = `${hour < 12 ? greet[0] : hour < 17 ? greet[1] : greet[2]} ${name}`.split(" ");
  return (
    <>
      <button type="button" className={`brchip${pulse ? " on" : ""}`} onClick={play} title={showAgain} aria-label={`${branch}. ${showAgain}`}>
        <MapPin size={14} aria-hidden="true" />
        <span>{branch}</span>
        {pulse && <i className="brchip-ring" aria-hidden="true" />}
      </button>
      {phase !== "off" && createPortal(
        <div className={`wisle ${phase}`} role="status" aria-live="polite">
          <span className="wisle-av">{initials}</span>
          {phase === "open" && (
            <>
              <span className="wisle-txt">
                <b>{words.map((w, i) => <span key={i} style={{ animationDelay: `${120 + i * 75}ms` }}>{w}</span>)}</b>
                <small style={{ animationDelay: `${160 + words.length * 75}ms` }}><MapPin size={13} aria-hidden="true" />{summary}</small>
              </span>
              <svg className="wisle-timer" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
                <circle cx="11" cy="11" r="8" fill="none" stroke="#3A3A3C" strokeWidth="2.5" />
                <circle cx="11" cy="11" r="8" fill="none" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="50.3" style={{ animationDuration: `${HOLD}ms` }} />
              </svg>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
