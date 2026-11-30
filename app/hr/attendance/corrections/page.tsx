import { redirect } from "next/navigation";

/** Corrections and overtime waiting are now in Waiting for you (/hr/approvals); decided ones show on each month sheet. */
export default function Corrections() {
  redirect("/hr/approvals");
}
