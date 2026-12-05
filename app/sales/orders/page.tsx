import { OrdersPage } from "@/components/orders-page";

export default async function SalesOrders({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  return <OrdersPage side="SALES" sp={await searchParams} />;
}
