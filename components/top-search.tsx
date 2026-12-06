"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Clock } from "lucide-react";
import { DISPLAY_TZ } from "@/lib/format";

/**
 * The top bar's middle: the Ctrl K box everywhere (components/command-box.tsx),
 * and on the counter sale a live date and time instead. The till has its own
 * scan bar, and a cashier needs the clock (for the slip, the shift) more than
 * a second search.
 */
export function TopSearch({ children }: { children: React.ReactNode }) {
  const onTill = usePathname()?.startsWith("/pos") ?? false;
  return onTill ? <TillClock /> : <>{children}</>;
}

function TillClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  // Nothing until the browser has the time, so the server and the first paint never disagree.
  if (!now) return <div className="tillclock" aria-hidden="true" />;
  const day = now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: DISPLAY_TZ });
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: DISPLAY_TZ });
  return (
    <div className="tillclock" role="timer" aria-live="off" aria-label={`${day} ${time}`}>
      <Clock size={15} aria-hidden="true" />
      <span className="tillclock-day">{day}</span>
      <span className="tillclock-time">{time}</span>
    </div>
  );
}
