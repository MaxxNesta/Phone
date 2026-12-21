import { NonTradeList } from "@/components/non-trade-views";

export const metadata = { title: "Other receivables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ show?: string; branch?: string }> }) {
  return <NonTradeList side="receivables" sp={await searchParams} />;
}
