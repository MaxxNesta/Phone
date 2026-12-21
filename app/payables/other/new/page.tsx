import { NonTradeEntry } from "@/components/non-trade-views";

export const metadata = { title: "Other payables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ kind?: string; person?: string }> }) {
  const sp = await searchParams;
  return <NonTradeEntry side="payables" kind={sp.kind ?? ""} person={sp.person} />;
}
