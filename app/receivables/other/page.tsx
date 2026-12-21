import { NonTradeLedger } from "@/components/non-trade-views";

export const metadata = { title: "Other receivables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ branch?: string; partner?: string; from?: string; to?: string; voided?: string }> }) {
  return <NonTradeLedger side="receivables" sp={await searchParams} />;
}
