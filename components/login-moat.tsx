"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import moat from "../public/login/mandalay-moat-sunset.webp";
import leaves from "../public/login/mandalay-leaves.webp";

/**
 * The sign-in page's view (owner's pick 1F, 2026-12-31): the palace moat at
 * sunset filling the screen, "Master The Key" in the open sky above the tower,
 * a branch in front that drifts a little with the mouse, and the clock. Both
 * pictures are the owner's own, cut from one 7680 px file. Styles: .moat.
 */
export function LoginMoat({ name }: { name: boolean }) {
  const scene = useRef<HTMLDivElement>(null);
  // Null until the page runs in the browser: the server's clock is not the shop's.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const tick = setInterval(() => setNow(new Date()), 10_000);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const move = (e: PointerEvent) => {
      if (still.matches || e.pointerType !== "mouse") return;
      scene.current?.style.setProperty("--mx", (e.clientX / innerWidth - 0.5).toFixed(3));
      scene.current?.style.setProperty("--my", (e.clientY / innerHeight - 0.5).toFixed(3));
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => { clearInterval(tick); window.removeEventListener("pointermove", move); };
  }, []);

  return (
    <div className="moat-scene" ref={scene}>
      {/* Wider than the screen on purpose, so the size asked for is the picture's, not the screen's. */}
      <Image className="moat-view" src={moat} alt="The Mandalay palace moat at sunset, a red corner tower reflected in the water"
        priority placeholder="blur" quality={90} sizes="max(110vw, 175vh)" />
      <div className="moat-shade" aria-hidden="true" />
      {name && <p className="moat-name"><span>Master The Key</span></p>}
      <Image className="moat-leaves" src={leaves} alt="" priority quality={90} sizes="max(64vw, 102vh)" />
      {now && (
        <p className="moat-clock">
          <time>{now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>
          <span>{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</span>
        </p>
      )}
    </div>
  );
}
