"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/actions";
import { RowMenu } from "./row-menu";
import { useNotice } from "@/components/toast";
import { PartnerCell } from "@/components/balance-hero";

export type FleetField = {
  name: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  /** A choice instead of free text. */
  options?: { value: string; label: string }[];
};

type Record_ = { id: string; code: string; is_active: boolean; trips: string | number }
  & Record<string, unknown>;

const WORDS = { edit: "Edit", save: "Save", saving: "Saving…", cancel: "Cancel", retire: "Retire", bringBack: "Bring back", active: "in service", retired: "retired" };

/**
 * One vehicle or one driver.
 *
 * The two are the same shape — a code that never changes, a handful of text
 * fields, and whether it is still in service — so they share a row driven by
 * a field list rather than being written twice. What differs between them is
 * vocabulary, which belongs in the caller.
 *
 * Neither is ever deleted. A truck sold or a driver who left still appears on
 * last year's trips, and removing the record would blank the answer to "who
 * drove this" on journeys that already happened. Deactivating takes it off
 * the pickers and leaves the history readable.
 */
export function FleetRow({
  record, fields, updateAction, setActiveAction, href, trips = true, canEdit = true, person, words = WORDS,
}: {
  record: Record_;
  fields: FleetField[];
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  setActiveAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** The record's own page, linked from its code (a driver: phone and trips). */
  href?: string;
  /** The count of trips: only where trips are kept. */
  trips?: boolean;
  canEdit?: boolean;
  /** Someone with a name: face, name and code in one cell, as on Receivables. */
  person?: boolean;
  words?: typeof WORDS;
}) {
  const shown = person ? fields.filter((f) => f.name !== "name") : fields;
  const [editing, setEditing] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    updateAction as never, null,
  );
  useNotice(state);
  const [activeState, activeFormAction] = useActionState<ActionResult | null, FormData>(
    setActiveAction as never, null,
  );
  useNotice(activeState);

  // The row stays on screen after saving, so revalidatePath alone would
  // leave the old values under a form that has already closed.
  const router = useRouter();
  useEffect(() => {
    for (const st of [state, activeState]) {
      if (st && "ok" in st) { router.refresh(); return; }
    }
  }, [state, activeState, router]);

  if (editing) {
    return (
      <tr>
        <td colSpan={shown.length + 2 + (trips ? 1 : 0) + (canEdit ? 1 : 0)}>
          {state && "error" in state && <div className="alert">{state.error}</div>}
          <form
            action={(fd) => { formAction(fd); setEditing(false); }}
            className="form"
          >
            <input type="hidden" name="id" value={record.id} />
            <div className="row">
              {fields.map((f) => (
                <div className="field" key={f.name}>
                  <label htmlFor={`${record.id}-${f.name}`}>{f.label}</label>
                  {f.options
                    ? <select id={`${record.id}-${f.name}`} name={f.name} defaultValue={String(record[f.name] ?? "")}>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                    : <input
                      id={`${record.id}-${f.name}`}
                      name={f.name}
                      type="text"
                      defaultValue={String(record[f.name] ?? "")}
                      placeholder={f.placeholder}
                      required={f.required}
                    />}
                </div>
              ))}
            </div>
            <div className="actions">
              <button type="submit" disabled={pending}>
                {pending ? words.saving : words.save}
              </button>
              <button type="button" className="ghost" onClick={() => setEditing(false)}>
                {words.cancel}
              </button>
            </div>
          </form>
        </td>
      </tr>
    );
  }

  return (
    <tr>
      {person
        ? <td className="wrap">{href ? <a href={href} className="pl-wholink"><PartnerCell id={record.id} name={String(record.name)} code={record.code} /></a> : <PartnerCell id={record.id} name={String(record.name)} code={record.code} />}</td>
        : <td className="code">{href ? <a href={href}>{record.code}</a> : record.code}</td>}
      {shown.map((f) => (
        <td key={f.name} className="wrap">{f.options?.find((o) => o.value === record[f.name])?.label ?? String(record[f.name] ?? "—")}</td>
      ))}
      {trips && <td className="r">{Number(record.trips) || "—"}</td>}
      <td>
        {record.is_active
          ? <span className="pill ok">{words.active}</span>
          : <span className="pill warn">{words.retired}</span>}
      </td>
      {canEdit && <td>
        <RowMenu label={`Actions for ${record.code}`}>
          <button type="button" onClick={() => setEditing(true)}>{words.edit}</button>
          <form action={activeFormAction}>
            <input type="hidden" name="id" value={record.id} />
            <input type="hidden" name="active" value={record.is_active ? "0" : "1"} />
            <button type="submit">{record.is_active ? words.retire : words.bringBack}</button>
          </form>
        </RowMenu>
      </td>}
    </tr>
  );
}
