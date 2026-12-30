"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

/**
 * A report's branch picker (?branch=): keeps the rest of the address, drops the
 * page number. Hidden with fewer than two branches to choose from, so a person
 * limited to one branch sees BranchScope's label instead.
 */
export function BranchFilter({ branches, value, allLabel, className }: {
  branches: { id: string; name: string }[]; value?: string | null; allLabel?: string; className?: string;
}) {
  const t = useTranslations("inventoryUi");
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
  // The same "Branch" segment as the customer ledger and outstanding summary: goes inside a .pl-strip-bar.
  return (
    <label className={`pl-seg bf${className ? ` ${className}` : ""}`} onClick={(e) => { if (!(e.target instanceof HTMLSelectElement)) e.currentTarget.querySelector("select")?.showPicker?.(); }}>
      <small>{t("branch")}</small>
      <select value={value ?? ""} onChange={(e) => go(e.target.value)}>
        <option value="">{allLabel ?? t("allBranches")}</option>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}
