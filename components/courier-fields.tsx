"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

/** A new courier company, or one we already buy from: then only the fee is asked, never its name twice. */
export function CourierFields({ suppliers, fee }: { suppliers: { id: string; code: string; name: string }[]; fee: { value: string; label: string }[] }) {
  const t = useTranslations("drivers");
  const [who, setWho] = useState("");
  return (
    <div className="row">
      {suppliers.length > 0 && <div className="field"><label htmlFor="partner_id">{t("company")}</label>
        <select id="partner_id" name="partner_id" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">{t("newCompany")}</option>
          <optgroup label={t("ourSuppliers")}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.code}</option>)}</optgroup>
        </select></div>}
      {!who && <>
        <div className="field"><label htmlFor="c_code">{t("code")}</label><input id="c_code" name="code" type="text" placeholder="CR-01" required /></div>
        <div className="field"><label htmlFor="c_name">{t("name")}</label><input id="c_name" name="name" type="text" placeholder="Royal Express" required /></div>
        <div className="field"><label htmlFor="c_phone">{t("phone")}</label><input id="c_phone" name="phone" type="text" placeholder="09-…" /></div>
      </>}
      <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="c_fee">{t("fee")}</label>
        <select id="c_fee" name="cod_fee_mode">{fee.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</select></div>
    </div>
  );
}
