import { OrdersPage } from "@/components/orders-page";

export default async function PurchaseOrders({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  return <OrdersPage side="PURCHASE" sp={await searchParams} />;
}
