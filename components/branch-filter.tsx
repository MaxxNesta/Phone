"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * A report's branch picker (?branch=): keeps the rest of the address, drops the
 * page number. Hidden with fewer than two branches to choose from, so a person
 * limited to one branch sees BranchScope's label instead.
 */
export function BranchFilter({ branches, value, allLabel = "All branches" }: {
  branches: { id: string; name: string }[]; value?: string | null; allLabel?: string;
}) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  if (branches.length < 2) return null;
  const go = (id: string) => {
    const p = new URLSearchParams(sp.toString());
    p.delete("page");
    if (id) p.set("branch", id); else p.delete("branch");
    const q = p.toString();
    router.push(q ? `${path}?${q}` : path, { scroll: false });
  };
  return (
    <select aria-label="Branch" value={value ?? ""} onChange={(e) => go(e.target.value)}
            className={`dt-filter${value ? " dt-filter-on" : ""}`}>
      <option value="">{allLabel}</option>
      {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}
