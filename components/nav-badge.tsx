"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RollNumber } from "./roll-number";

/**
 * How many are waiting, beside a page in the menu. It pops in, rolls when the
 * number changes, and turns into a tick for a moment when the last one is done.
 */
export function NavBadge({ n, label }: { n: number; label: string }) {
  const was = useRef(n);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const cleared = was.current > 0 && n === 0;
    was.current = n;
    if (!cleared) { setDone(false); return; }
    setDone(true);
    const id = setTimeout(() => setDone(false), 1900);
    return () => clearTimeout(id);
  }, [n]);
  if (!n && !done) return null;
  return (
    <span className="navbadge" data-done={n === 0 || undefined} title={n ? label : undefined}>
      {n === 0
        ? <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.4l2.7 2.7L12 5.6" /></svg>
        : <><RollNumber value={n > 99 ? "99" : String(n)} /><span className="visually-hidden">{label}</span></>}
    </span>
  );
}

/** An office screen left open overnight asks again on the new day, which is when yesterday's cash becomes late. */
export function NewDayRefresh() {
  const router = useRouter();
  useEffect(() => {
    let day = new Date().toDateString();
    const id = setInterval(() => { const now = new Date().toDateString(); if (now !== day) { day = now; router.refresh(); } }, 60_000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
