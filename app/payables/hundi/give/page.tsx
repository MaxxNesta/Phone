import { HundiFormPage } from "../hundi-form-page";

export const metadata = { title: "Hand money to a hundi agent" };

export default async function HundiGive({ searchParams }: { searchParams: Promise<{ agent?: string }> }) {
  return <HundiFormPage mode="give" agent={(await searchParams).agent} />;
}
