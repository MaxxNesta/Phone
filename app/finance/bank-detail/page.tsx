import { BookPage } from "../book-page";

export default async function BankDetail({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; month?: string; branch?: string }>;
}) {
  const { account, month, branch } = await searchParams;
  return <BookPage kind="bank" account={account} month={month} branch={branch} />;
}
