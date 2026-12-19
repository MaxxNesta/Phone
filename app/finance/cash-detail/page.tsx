import { BookPage } from "../book-page";

export default async function CashDetail({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; month?: string; branch?: string }>;
}) {
  const { account, month, branch } = await searchParams;
  return <BookPage kind="cash" account={account} month={month} branch={branch} />;
}
