"use client";

import { useTranslations } from "next-intl";

/** How a category's products are told apart: by IMEI, by serial number, or only counted. */
export function TrackingSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const t = useTranslations("categories");
  return (
    <select id={id} name="identity" value={value} onChange={(e) => onChange(e.target.value)}>
      {(["IMEI", "SERIAL", "OPTIONAL", "NONE"] as const).map((v) => <option key={v} value={v}>{t(`track${v}`)}</option>)}
    </select>
  );
}
