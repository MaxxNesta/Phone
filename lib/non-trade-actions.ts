"use server";
import { str } from "./input";
import { todayLocal } from "@/lib/format";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { postOnce } from "./idempotency";
import { payNonTrade, receiveNonTrade, recordNonTrade } from "./non-trade";
import { resolveTenders } from "./payment-channels";
import { serverT } from "./i18n-server";

type Result = { error?: string } | null;

/** Pay, receive, or record without money: the one form posts all three (other receivables and payables, 0290). */
export async function nonTradeAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("accounting.post");
  const kind = str(fd, "kind");
  const back = str(fd, "back") === "payables" ? "/payables/other" : "/receivables/other";
  let docNo: string;
  try {
    const personId = str(fd, "person_id");
    if (!personId) return { error: "Choose the person." };
    const locationId = str(fd, "location_id") || null;
    await assertMyBranch(locationId);
    const common = {
      companyId: u.companyId, personId, amount: Number(str(fd, "amount")), docDate: str(fd, "doc_date") || todayLocal(),
      locationId, memo: str(fd, "memo") || null, reference: str(fd, "reference") || null,
    };
    let accountId = str(fd, "account_id");
    // Money that moves names its channel (Cash, a bank, a wallet), as on Receive payment; the server finds the account.
    if (kind === "pay" || kind === "receive") {
      const r = await resolveTenders(u.companyId, locationId, [{ channelId: str(fd, "payment_channel_id"), amount: common.amount,
        reference: str(fd, "payment_reference"), accountId: str(fd, "payment_account_id") || null }], null);
      if (!r.ok) return { error: (await serverT("pos"))(`tender.${r.problem.key}` as never, r.problem.values as never) };
      accountId = r.tenders[0].channel.accountId as string;
      common.reference ??= r.tenders[0].reference;
    }
    const done = await postOnce(u.companyId, str(fd, "idempotency_key") || null, (tx) =>
      kind === "pay" ? payNonTrade({ ...common, fromAccountId: accountId }, tx)
      : kind === "receive" ? receiveNonTrade({ ...common, toAccountId: accountId }, tx)
      : kind === "they-owe" || kind === "we-owe" ? recordNonTrade({ ...common, accountId, direction: kind === "they-owe" ? "THEY_OWE" : "WE_OWE" }, tx)
      : Promise.reject(new Error("Unknown kind of entry")));
    docNo = done.docNo;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/receivables/other", "layout");
  revalidatePath("/payables/other", "layout");
  redirect(`${back}?toast=${encodeURIComponent(`${docNo} posted`)}`);
}
