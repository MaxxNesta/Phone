import { NonTradePerson } from "@/components/non-trade-views";

export const metadata = { title: "Statement" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <NonTradePerson side="payables" id={(await params).id} />;
}
