import { seenLocations } from "@/lib/branch-scope";
import { getCompany, getNotes } from "@/lib/queries";
import { NotesList } from "@/components/notes-list";
import { getTranslations } from "next-intl/server";

export default async function CreditNotes() {
  const tc = await getTranslations("common");
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const notes = (await getNotes(company.id, "CREDIT_NOTE", await seenLocations())) as unknown as Parameters<typeof NotesList>[0]["notes"];
  return <NotesList kind="credit" notes={notes} />;
}
