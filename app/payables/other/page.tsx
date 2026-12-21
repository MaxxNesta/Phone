import { NonTradeList } from "@/components/non-trade-views";

export const metadata = { title: "Other payables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ show?: string; branch?: string }> }) {
  return <NonTradeList side="payables" sp={await searchParams} />;
}
