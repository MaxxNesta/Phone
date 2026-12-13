import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth";
import { voucherToCopy } from "@/lib/queries";

/** "Copy" on a voucher: on to the form of its kind, filled from it. */
export default async function CopyVoucher({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("accounting.post");
  const { id } = await params;
  const c = await voucherToCopy(user.companyId, id);
  if (!c) notFound();
  const to = c.kind === "journal" ? "/finance/journal"
    : `/finance/${c.kind}-${c.direction === "in" ? "receipt" : "payment"}`;
  redirect(`${to}?copy=${id}`);
}
