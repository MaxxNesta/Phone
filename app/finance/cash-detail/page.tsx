import { BookPage } from "../book-page";

export default async function CashDetail({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; month?: string }>;
}) {
  const { account, month } = await searchParams;
  return <BookPage kind="cash" account={account} month={month} />;
}
