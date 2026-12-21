"use server";
import { str } from "./input";
import { todayLocal } from "@/lib/format";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { requirePermission, requireAddon } from "./auth";
import { can } from "./auth-core";
import { assertMyBranch } from "./branch-scope";
import * as L from "./landed-cost";
import { hasModule } from "./plans";
import { getCompany } from "./queries";

type Result = { error?: string; ok?: string } | null;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Posting a landed cost changes stock costs: purchasing and cost visibility both. */
async function poster() {
  const u = await requirePermission("purchase.post");
  await requireAddon("landed_cost");
  if (!can(u, "cost.view")) throw new Error("Your account cannot see stock costs, so it cannot post landed costs.");
  return u;
}

/** Every receipt has to be at a branch this person works at. */
async function assertReceiptBranches(companyId: string, receiptIds: string[]) {
  if (receiptIds.length === 0) return;
  const rows = await sql`select location_id from document where company_id = ${companyId} and id = any(${receiptIds})`;
  await assertMyBranch(...rows.map((r) => r.location_id as string | null));
}

async function receiptsOf(id: string) {
  return (await sql`select receipt_id from landed_cost_receipt where landed_cost_id = ${id}`).map((r) => r.receipt_id as string);
}

export async function createLandedCostAction(fd: FormData) {
  const u = await poster();
  const receiptIds = fd.getAll("receipt_id").map(String).filter(Boolean);
  await assertReceiptBranches(u.companyId, receiptIds);
  const lc = await L.createLandedCost({
    companyId: u.companyId, userId: u.id,
    docDate: str(fd, "doc_date") || todayLocal(),
    receiptIds, templateId: str(fd, "template_id") || null,
    shipmentRef: str(fd, "shipment_ref"), carrierRef: str(fd, "carrier_ref"),
  });
  redirect(`/purchases/landed-costs/${lc.id}`);
}

export async function saveLandedCostAction(_prev: Result, fd: FormData): Promise<Result> {
  try {
    const u = await poster();
    const input = JSON.parse(str(fd, "payload")) as L.DraftInput & { id: string };
    await assertReceiptBranches(u.companyId, [...input.receiptIds, ...(await receiptsOf(input.id))]);
    await L.saveLandedCost({ ...input, companyId: u.companyId, userId: u.id });
    revalidatePath(`/purchases/landed-costs/${input.id}`);
    return { ok: "Saved. Calculate to see each phone's share." };
  } catch (e) { return { error: msg(e) }; }
}

/** One step on a draft or a posted document: the id, and which step. */
export async function landedCostStepAction(_prev: Result, fd: FormData): Promise<Result> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  try {
    const u = await poster();
    await assertReceiptBranches(u.companyId, await receiptsOf(id));
    const actor = { companyId: u.companyId, userId: u.id, id };
    if (step === "acknowledge") await L.acknowledgeExcluded(actor);
    else if (step === "calculate") await L.calculateLandedCost(actor);
    else if (step === "post") await L.postLandedCost(actor);
    else if (step === "reverse") {
      if (!can(u, "documents.void")) throw new Error("Your account cannot reverse posted documents. Ask a manager.");
      await L.reverseLandedCost({ ...actor, reason: str(fd, "reason"), date: str(fd, "date") || undefined });
    } else if (step === "delete") {
      await L.deleteLandedCost(actor);
      revalidatePath("/purchases/landed-costs");
      return { ok: "Draft discarded." };
    } else throw new Error("Unknown step.");
    revalidatePath(`/purchases/landed-costs/${id}`);
    revalidatePath("/purchases/landed-costs");
    return { ok: { acknowledge: "Noted.", calculate: "Calculated.", post: "Posted.", reverse: "Reversed." }[step] };
  } catch (e) { return { error: msg(e) }; }
}

// ------------------------------------------- what is left in clearing --

/** Only a company that bought Landed cost can write anything off its clearing. */
async function landedModule() {
  if (!hasModule(await getCompany(), "landed_cost")) throw new Error("Landed cost comes with the Standard and Advanced packages.");
}

/** Write off what is left of one bill line in a clearing account to Landed Cost Variance. */
export async function writeOffClearingAction(_prev: Result, fd: FormData): Promise<Result> {
  try {
    const u = await poster();
    await landedModule();
    if (!can(u, "accounting.post")) throw new Error("Your account cannot post to the ledger. Ask an accountant.");
    const [line] = await sql`select location_id from journal_line where id = ${str(fd, "line_id")} and company_id = ${u.companyId}`;
    if (!line) throw new Error("That bill line was not found.");
    await assertMyBranch(line.location_id as string | null);
    const r = await L.writeOffClearing({ companyId: u.companyId, userId: u.id, journalLineId: str(fd, "line_id"),
      reason: str(fd, "reason"), date: str(fd, "date") || undefined });
    revalidatePath("/purchases/landed-cost-clearing");
    return { ok: `Written off ${r.amount.toLocaleString("en-US")} to Landed Cost Variance.` };
  } catch (e) { return { error: msg(e) }; }
}

export async function reverseClearingWriteOffAction(_prev: Result, fd: FormData): Promise<Result> {
  try {
    const u = await poster();
    await landedModule();
    if (!can(u, "documents.void")) throw new Error("Your account cannot reverse posted entries. Ask a manager.");
    await L.reverseClearingWriteOff({ companyId: u.companyId, userId: u.id, id: str(fd, "id"), reason: str(fd, "reason") });
    revalidatePath("/purchases/landed-cost-clearing");
    return { ok: "Reversed. The bill is back in the list." };
  } catch (e) { return { error: msg(e) }; }
}

// ------------------------------------------------------------ settings --

export async function saveCostTypeAction(_prev: Result, fd: FormData): Promise<Result> {
  try {
    const u = await requirePermission("settings.manage");
    await requireAddon("landed_cost");
    const id = str(fd, "id");
    const code = str(fd, "code").toUpperCase();
    const name = str(fd, "name");
    const method = str(fd, "default_method") as L.Method;
    if (!code || !name) return { error: "A cost type needs a code and a name." };
    if (!["VALUE", "EQUAL", "MANUAL", "WEIGHT"].includes(method)) return { error: "Choose a default allocation method." };
    const vals = {
      code, name, method,
      account: str(fd, "clearing_account_id") || null,
      partner: str(fd, "default_partner_id") || null,
      currency: str(fd, "default_currency") || null,
      active: fd.get("is_active") !== null,
    };
    // Other Receivables and Other Payables name a Non-trade person on every line (0290); a supplier's charge never can.
    if (vals.account && (await sql`select 1 from system_account where account_id = ${vals.account} and role in ('NON_TRADE_RECEIVABLE', 'NON_TRADE_PAYABLE')`).length) {
      return { error: "Other Receivables and Other Payables are for Non-trade people; choose another clearing account." };
    }
    if (id) {
      await sql`
        update landed_cost_type set code = ${vals.code}, name = ${vals.name}, default_method = ${vals.method},
               clearing_account_id = ${vals.account}, default_partner_id = ${vals.partner},
               default_currency = ${vals.currency}, is_active = ${vals.active}
         where id = ${id} and company_id = ${u.companyId}`;
    } else {
      await sql`
        insert into landed_cost_type (company_id, code, name, default_method, clearing_account_id, default_partner_id, default_currency)
        values (${u.companyId}, ${vals.code}, ${vals.name}, ${vals.method}, ${vals.account}, ${vals.partner}, ${vals.currency})`;
    }
    revalidatePath("/settings/landed-cost-types");
    return { ok: id ? "Saved." : `${name} added.` };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { error: "That code is already used by another cost type." };
    return { error: msg(e) };
  }
}

export async function saveTemplateAction(_prev: Result, fd: FormData): Promise<Result> {
  try {
    const u = await requirePermission("settings.manage");
    await requireAddon("landed_cost");
    const id = str(fd, "id");
    const name = str(fd, "name");
    if (!name) return { error: "Give the template a name." };
    const lines = fd.getAll("line_type").map(String).map((t, i) => ({
      type: t, method: String(fd.getAll("line_method")[i] ?? "VALUE"),
    })).filter((l) => l.type);
    await sql.begin(async (tx) => {
      const [t] = id
        ? await tx`update landed_cost_template set name = ${name}, is_active = ${fd.get("is_active") !== null}
                    where id = ${id} and company_id = ${u.companyId} returning id`
        : await tx`insert into landed_cost_template (company_id, name) values (${u.companyId}, ${name}) returning id`;
      if (!t) throw new Error("Template not found.");
      await tx`delete from landed_cost_template_line where template_id = ${t.id}`;
      for (const [i, l] of lines.entries()) {
        await tx`
          insert into landed_cost_template_line (template_id, line_no, cost_type_id, method)
          select ${t.id}, ${i + 1}, id, ${l.method} from landed_cost_type where id = ${l.type} and company_id = ${u.companyId}
          on conflict (template_id, cost_type_id) do nothing`;
      }
    });
    revalidatePath("/settings/landed-cost-templates");
    return { ok: id ? "Saved." : `${name} added.` };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { error: "A template with that name already exists." };
    return { error: msg(e) };
  }
}
