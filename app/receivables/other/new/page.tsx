import { NonTradeEntry } from "@/components/non-trade-views";

export const metadata = { title: "Other receivables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ kind?: string; person?: string }> }) {
  const sp = await searchParams;
  return <NonTradeEntry side="receivables" kind={sp.kind ?? ""} person={sp.person} />;
}
