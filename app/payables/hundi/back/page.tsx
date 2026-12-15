import { HundiFormPage } from "../hundi-form-page";

export const metadata = { title: "Money back from a hundi agent" };

export default async function HundiBack({ searchParams }: { searchParams: Promise<{ agent?: string }> }) {
  return <HundiFormPage mode="back" agent={(await searchParams).agent} />;
}
