import { redirect } from "next/navigation";

/** The old profit and aging page, in no menu: Sales & margin and Stock aging answer the same questions, from the books' own figures. */
export default async function InventoryIntelligence({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  redirect((await searchParams).tab === "aging" ? "/reports/phone-stock" : "/reports/phone-sales?by=variant");
}
