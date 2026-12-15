"use server";
import { str } from "./input";
import { todayLocal } from "@/lib/format";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { postOnce } from "./idempotency";
import { giveToHundi, hundiReturned } from "./hundi";

type Result = { error?: string } | null;

/** The form's fields, the same for both directions. */
function fields(fd: FormData) {
  return {
    agentId: str(fd, "agent_id"), accountId: str(fd, "account_id"), amount: Number(str(fd, "amount")),
    docDate: str(fd, "doc_date") || todayLocal(), locationId: str(fd, "location_id") || null,
    memo: str(fd, "memo") || null, reference: str(fd, "reference") || null,
    key: str(fd, "idempotency_key") || null,
  };
}

/** Kyat handed to a hundi agent, part of it perhaps the agent's fee. */
export async function giveToHundiAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("accounting.post");
  let docNo: string;
  try {
    const f = fields(fd);
    if (!f.agentId) return { error: "Choose the hundi agent." };
    await assertMyBranch(f.locationId);
    const done = await postOnce(u.companyId, f.key, (tx) => giveToHundi({
      companyId: u.companyId, agentId: f.agentId, fromAccountId: f.accountId, amount: f.amount,
      fee: Number(str(fd, "fee")) || 0, docDate: f.docDate, locationId: f.locationId, memo: f.memo, reference: f.reference,
    }, tx));
    docNo = done.docNo;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/payables/hundi", "layout");
  redirect(`/payables/hundi?toast=${encodeURIComponent(`${docNo} posted: money handed to the agent`)}`);
}

/** Kyat a hundi agent gave back. */
export async function hundiReturnedAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("accounting.post");
  let docNo: string;
  try {
    const f = fields(fd);
    if (!f.agentId) return { error: "Choose the hundi agent." };
    await assertMyBranch(f.locationId);
    const done = await postOnce(u.companyId, f.key, (tx) => hundiReturned({
      companyId: u.companyId, agentId: f.agentId, toAccountId: f.accountId, amount: f.amount,
      docDate: f.docDate, locationId: f.locationId, memo: f.memo, reference: f.reference,
    }, tx));
    docNo = done.docNo;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/payables/hundi", "layout");
  redirect(`/payables/hundi?toast=${encodeURIComponent(`${docNo} posted: money back from the agent`)}`);
}
