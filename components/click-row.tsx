"use client";

import { useRouter } from "next/navigation";

/**
 * A table row that opens `href` when clicked anywhere on it. The row keeps a
 * real link inside (for the keyboard and a new tab); a click on that link, or
 * on any other link in the row, is left to it. Rows cannot hold a stretched
 * link reliably (Safari ignores position on <tr>), so this listens instead.
 */
export function ClickRow({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <tr className={className} onClick={(e) => {
      if ((e.target as HTMLElement).closest("a, button, input, select, label")) return;
      if (window.getSelection()?.toString()) return;
      router.push(href, { scroll: false });
    }}>{children}</tr>
  );
}
