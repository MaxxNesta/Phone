import { BookPage } from "../book-page";

export default async function BankDetail({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; month?: string }>;
}) {
  const { account, month } = await searchParams;
  return <BookPage kind="bank" account={account} month={month} />;
}
