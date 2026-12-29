"use client";

import Link from "next/link";
import { Check } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useForm } from "@/components/hr-forms";
import { DepartmentIcon } from "@/components/department-icon";
import { DEPARTMENT_ICONS, type DepartmentIcon as IconKey } from "@/lib/hr-org-icons";
import { MoneyInput } from "./money-input";

type Action = (p: unknown, fd: FormData) => Promise<ActionResult>;

/** A department's name and card icon. */
export function DepartmentForm({ action, value }: { action: Action; value?: { id: string; name: string; icon: IconKey } }) {
  const { onSubmit, pending, alert } = useForm(action);
  return (
    <form onSubmit={onSubmit} className="hrd-form">
      {alert}
      {value && <input type="hidden" name="id" value={value.id} />}
      <label className="hrd-f"><span>Department name</span><input name="name" defaultValue={value?.name} required maxLength={80} autoFocus={!value} placeholder="e.g. Sales" /></label>
      <fieldset className="hrd-icons">
        <legend>Icon</legend>
        {(Object.keys(DEPARTMENT_ICONS) as IconKey[]).map((k) => (
          <label key={k} title={DEPARTMENT_ICONS[k]}>
            <input type="radio" name="icon" value={k} defaultChecked={value ? value.icon === k : k === "office"} />
            <span><DepartmentIcon icon={k} size={18} /></span>
            <i className="sr-only">{DEPARTMENT_ICONS[k]}</i>
          </label>
        ))}
      </fieldset>
      <button className="hr3-btn primary" disabled={pending}>{pending ? "Saving…" : value ? "Save" : "Add department"}</button>
    </form>
  );
}

/** A position: rename it or move it to another department; a blank id adds one. */
export function PositionForm({ action, value, department, departments }: {
  action: Action; value?: { id: string; name: string }; department: string | null; departments: string[];
}) {
  const { onSubmit, pending, alert } = useForm(action);
  return (
    <form onSubmit={onSubmit} className="hrd-pos-form">
      {alert}
      {value && <input type="hidden" name="id" value={value.id} />}
      <input name="name" defaultValue={value?.name} required maxLength={80} placeholder={value ? undefined : "New position, e.g. Cashier"} aria-label="Position name" />
      <select name="department" defaultValue={department ?? ""} aria-label="Department">
        <option value="">No department</option>
        {departments.map((d) => <option key={d} value={d}>{d}</option>)}
      </select>
      <button className="hr3-btn" disabled={pending} aria-label={value ? `Save ${value.name}` : "Add position"}>{pending ? "…" : value ? <Check size={15} aria-hidden="true" /> : "Add"}</button>
    </form>
  );
}

type Emp = { id: string; code: string; name: string };

/** One bonus or fine for one person on a day; payroll for that day picks it up. */
export function BonusFineForm({ action, employees, value, today }: {
  action: Action; employees: Emp[]; today: string;
  value?: { id: string; employee_id: string; kind: "BONUS" | "FINE"; day: string; amount: string; reason: string };
}) {
  const { onSubmit, pending, alert } = useForm(action);
  return (
    <form onSubmit={onSubmit} className="hrb-form">
      {alert}
      {value && <input type="hidden" name="id" value={value.id} />}
      <div className="hrf-pills" role="radiogroup" aria-label="Bonus or fine">
        {[["BONUS", "Bonus"], ["FINE", "Fine"]].map(([k, l]) => (
          <label key={k}><input type="radio" name="kind" value={k} defaultChecked={(value?.kind ?? "BONUS") === k} /><span>{l}</span></label>
        ))}
      </div>
      <label className="hrd-f"><span>Employee</span>
        <select name="employee_id" defaultValue={value?.employee_id ?? ""} required>
          <option value="">Choose…</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.code} · {e.name}</option>)}
        </select></label>
      <label className="hrd-f"><span>Date</span><input type="date" name="day" defaultValue={value?.day ?? today} required /></label>
      <label className="hrd-f"><span>Amount (MMK)</span><MoneyInput name="amount" defaultValue={value ? String(Number(value.amount)) : ""} required placeholder="20000" /></label>
      <label className="hrd-f wide"><span>What for <small>shows on the payslip</small></span><input name="reason" defaultValue={value?.reason} required maxLength={120} placeholder="e.g. Top seller of the month · Late for stock count" /></label>
      <div className="hrb-actions">
        {value && <Link href="/hr/bonuses" className="hr3-btn">Cancel</Link>}
        <button className="hr3-btn primary" disabled={pending}>{pending ? "Saving…" : value ? "Save changes" : "Add"}</button>
      </div>
    </form>
  );
}
