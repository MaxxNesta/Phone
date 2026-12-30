import { redirect } from "next/navigation";

/** The old dashboard, in no menu: a saved link still lands on today's. */
export default function Overview() {
  redirect("/");
}
