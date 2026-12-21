import { NonTradeLedger } from "@/components/non-trade-views";

export const metadata = { title: "Other payables" };

export default async function Page({ searchParams }: { searchParams: Promise<{ branch?: string; partner?: string; from?: string; to?: string; voided?: string }> }) {
  return <NonTradeLedger side="payables" sp={await searchParams} />;
}
