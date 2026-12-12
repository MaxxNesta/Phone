/**
 * Where the account sits in the cash flow statement (0128), as one choice in
 * plain words, offered only where it fits the account's type (2026-12-12: an
 * accumulated-depreciation account was set to "non-cash add-back", which is
 * for the depreciation expense, and the statement showed it twice). Each
 * choice sets the class and the indirect-method role together.
 */
export const CASH_FLOW_CHOICES: Record<string, [string, string][]> = {
  ASSET: [
    ["OPERATING|WORKING_CAPITAL", "Working capital: stock, receivables, prepayments (operating)"],
    ["INVESTING|FIXED_ASSET", "Fixed asset: cost or accumulated depreciation, 16xx–18xx (investing)"],
    ["INVESTING|OTHER", "Other investment, e.g. a long-term deposit (investing)"],
    ["CASH|", "Cash or bank: what the statement explains"],
  ],
  LIABILITY: [
    ["OPERATING|WORKING_CAPITAL", "Working capital: payables, accruals, deposits taken (operating)"],
    ["OPERATING|INCOME_TAX", "Income tax payable (operating)"],
    ["FINANCING|BORROWING", "Loan or borrowing (financing)"],
    ["FINANCING|OTHER", "Other financing"],
  ],
  EQUITY: [
    ["FINANCING|CAPITAL", "Owner's capital paid in (financing)"],
    ["FINANCING|DISTRIBUTION", "Drawings or dividends (financing)"],
    ["FINANCING|RETAINED_EARNINGS", "Retained earnings: from profit, not a cash flow"],
    ["FINANCING|OPENING_BALANCE", "Opening balance equity: not a cash flow"],
  ],
  PL: [
    ["OPERATING|", "Part of profit: most income and expenses"],
    ["OPERATING|NON_CASH", "Non-cash expense, added back: depreciation or amortisation expense (64xx)"],
  ],
};
