import type { GuideSection } from "./assistant-guide";

/**
 * How-to sections the Myanmar manual does not cover yet, in English, written
 * from the screens as they are (2026-12-13): setup, the daily screens, month
 * end, bank reconciliation, fixed assets after purchase, HR, labels, prices
 * per variant and not-for-sale categories. Menu paths and button names are
 * the app's own; keep them in step when a screen changes.
 */
const sec = (id: string, title: string, en: string, lines: string[]): GuideSection =>
  ({ id, chapter: "How-to", title, en, text: lines.join("\n") });

export const HOWTO: GuideSection[] = [
  sec("h1", "Set up a new shop", "First-day setup: create the administrator, branches, payment methods, receipt, users and roles", [
    "1. On a new shop the sign-in page shows Create the administrator: type the setup code from the provider, then name, email and a strong password. The page closes for good once the administrator exists.",
    "2. Settings > Branches & warehouses: check the main branch, add other branches and their stock rooms.",
    "3. Settings > Payment methods: Cash, Bank and MMQR are there already. Wallets added here (KBZPay, WavePay) show on the till.",
    "4. Settings > Receipt Templates: shop name, address, phone and footer on receipts.",
    "5. Settings > Users > Add a person: name, email, role, branch and a first password. Tell each person their password in person; never share a login.",
    "6. Roles, smallest that fits: Cashier sells at the till; Salesperson sells and takes payments; Inventory clerk and Purchaser handle stock and buying; Accountant posts money and the books; Manager runs the shop; Admin also manages users and settings.",
    "7. Then products (manual chapter 1), customers and suppliers (Partners > Customers / Suppliers, each with a code), then Opening balances.",
  ]),
  sec("h2", "Opening balances", "Opening balances at the start date: stock, customers, suppliers, fixed assets, cash and bank; paste from Excel; names shared by two records; document dated before the start date; fixed assets order; correct or undo a posted opening", [
    "Accounting > Opening Balances. Work down the steps on the left; each can be typed row by row or pasted from Excel.",
    "1. Start date: the first day the app runs, usually the 1st of a month. Figures are as at the day before.",
    "2. Stock: everything on the shelf with quantity and unit cost; every phone with its IMEI.",
    "3. Customers: each unpaid invoice (Invoice no. = the number in your old books, date, amount). A deposit a customer paid goes in as Paid you in advance.",
    "4. Suppliers: each unpaid bill, and any advance the shop paid them.",
    "5. Fixed assets: taken from Fixed Assets > Asset Register, nothing typed twice. Order: register the assets owned before the start date first (Add asset or Import, with cost, month in use, life and depreciation already taken), then post them here. Never type fixed asset accounts under Cash, bank & others: that is refused. Do not post depreciation for those assets in Fixed Assets before the opening is posted: the app refuses it, because their cost is not on the books yet.",
    "6. Cash, bank & others: cash in each till, each bank balance, capital, loans, this year's profit so far.",
    "7. Review & post: fix every red line under Before you post, then post. This is done once.",
    "Pasting by name: when two customers, suppliers or products share a name, the row comes in red with Choose which ...: pick the right one by its code. Post stays blocked until every such row is chosen. A branch or warehouse name shared by two is refused: paste its code instead.",
    "Phones counted at the opening show on their IMEI 360 page as Opening stock, with Before the app for supplier and purchase invoice.",
    "Undo the whole opening: Accounting > Opening balances > Undo opening, with a reason. Every opening document is voided together (kept in the history), the fixed assets' opening links go with it (the assets stay in the register), and the opening screen comes back with the entries filled in, to correct and post again on the same start date. Refused while anything is built on it: a paid opening invoice, a used deposit, opening stock sold or moved, depreciation posted since, or the opening's month closed; the refusal lists what to clear. Depreciation once posted is not undone, so after a depreciation run correct by parts instead.",
    "Wrong figure after the opening is posted: it is never edited or posted a second time; each part is corrected on its own, dated on or after the start date. Customer or supplier invoice: Void this document on its page (refused once a payment is against it) or a credit / debit note. Stock: a stock adjustment (stock opening cannot be voided). Cash, bank, capital and other lines: a journal voucher for the difference against Opening Balance Equity. The opening document that carries fixed assets cannot be voided: post a journal voucher for the difference and link the asset's part in Fixed Assets > Journal Reconciliation.",
    "Red line \"N posted documents are dated before <start date>\" (shown on Start date, Review & post and Before you post, with links to the documents): opening figures sit on the day before the start, so anything already posted earlier would be counted twice. Post stays blocked. Choose a start date on or before the first of those documents. Reversing them does not help: a reversed document still counts.",
  ]),
  sec("h3", "Sell at the till", "Counter sale at the till: scan, customer, payment method, split payment, complete sale", [
    "1. Open Counter Sale.",
    "2. Scan the IMEI or barcode, or type in Scan IMEI or barcode, or search product. A phone needs its IMEI; an accessory only the product.",
    "3. Leave the customer as walk-in, or choose one (needed for member points or credit). A walk-in customer pays in full.",
    "4. Choose the Payment method: Cash, Bank, MMQR or a wallet. Use Split payment when one sale is paid two ways.",
    "5. Press Complete sale and print the receipt.",
    "Office supplies and fixed assets (not-for-sale categories) never show on the till.",
  ]),
  sec("h4", "Customer deposits and payments", "Receive a customer's payment, customer deposits and advances, who owes what", [
    "1. When a customer pays an invoice: Receive payment. Choose the customer, tick the invoices being paid, choose cash or bank, post.",
    "2. A deposit before the sale is a customer advance. When they later pay, the app uses the advance first. See Sales History > Customer advances.",
    "3. Who owes what: Sales History > Receivables.",
    "Paying a supplier works the same way: Pay supplier, tick the bills, choose cash or bank, post. What the shop owes: Purchases > Payables.",
  ]),
  sec("h5", "Cash and bank vouchers, transfers", "Cash payment, cash receipt, bank payment, bank receipt, transfer between tills, banks and branches; voucher lines", [
    "Use vouchers for money not tied to an invoice: expenses and other income. Choose the account the money is for (electricity, rent, a fee earned).",
    "- Cash paid out: Cash payment. Cash received: Cash receipt.",
    "- Paid from the bank: Bank payment. Received into the bank: Bank receipt.",
    "- Till to bank, branch to branch, changing Yuan / THB / USD: Accounting > Interbranch transfer. Moving money between your own accounts is never income or expense.",
    "Accounting > Cash book and Bank book show each account's money in and out; Bank book also has Transfer, + Bank payment and + Bank receipt buttons.",
    "Voucher lines: the x at the end of a line removes it. A journal voucher keeps at least two lines and a payment or receipt at least one, so on those last lines the x clears the line instead (it is greyed out only when the line is already empty). Add line adds another.",
  ]),
  sec("h6", "Stock work and IMEI 360", "Check stock, find a phone by IMEI, stock transfers, stock counts, adjustments, negative stock, IMEI 360 page", [
    "- Inventory > Stock: what is on hand, per branch.",
    "- IMEI / Serial Tracking finds any phone by IMEI; its IMEI 360 page shows supplier, purchase invoice, receipt, where it is kept, the sale and the customer. A phone from the opening balance shows Opening stock and Before the app instead of a supplier and purchase invoice.",
    "- Inventory > Stock transfers: move goods between branches or warehouses.",
    "- Inventory > Stock counts: count the shelf; the app shows the difference.",
    "- Inventory > Stock adjustments: write off damaged or lost stock, with a reason.",
    "- Inventory > Negative stock should be empty. If not, a sale went out before its purchase was entered.",
  ]),
  sec("h7", "Returns and corrections", "Customer return, return to supplier, credit and debit notes, trade-in, buy secondhand, fixing a posted mistake", [
    "A posted document is never edited or deleted; a mistake is fixed with a return, a credit or debit note, or a reversal.",
    "- Customer brings goods back: New customer return. Choose the original invoice and the items; phones by IMEI.",
    "- Goods back to the supplier: Return to supplier.",
    "- Price corrections without goods: Credit notes (to a customer), Debit notes (to a supplier).",
    "- Trade-ins and buying secondhand phones: Trade-in and Buy secondhand.",
  ]),
  sec("h8", "End of day: shift close", "End of day: count the drawer, shift close, Z report, cash to the bank", [
    "1. Sales History > Shift close: count the drawer note by note under Count the drawer.",
    "2. Read Counted against expected. Any gap, over or short, is reported to the manager the same day.",
    "3. Close the shift and Print Z report.",
    "4. Cash taken to the bank: Accounting > Interbranch transfer, from the till to the bank account.",
    "5. Manager checks Accounting > Cash book for the day: opening cash, money in, money out, closing cash.",
  ]),
  sec("h9", "End of month checklist", "Month end: stock count, depreciation, payroll, bank reconciliation, books health, trial balance, reports", [
    "1. Count stock (Inventory > Stock counts) and post the differences.",
    "2. Fixed Assets: post the month's depreciation when the Overview offers it.",
    "3. HR & Payroll: run and post the month's payroll, then pay salaries.",
    "4. Accounting > Bank reconciliation for each bank account (see the bank reconciliation steps).",
    "5. Accounting > Books health: every check should be green.",
    "6. Accounting > Trial Balance: debits equal credits.",
    "7. Read Income Statement (profit), Balance Sheet (owns and owes), Cash Flow, and Reports (sales and margin, stock aging, A/R and A/P aging).",
  ]),
  sec("h10", "Bank reconciliation: monthly steps", "Bank reconciliation: import the bank statement (Excel or CSV), match lines, raise vouchers for bank charges and interest, mark reconciled, print", [
    "Once a month per bank account, after the month's vouchers are posted. Accounting > Bank reconciliation. Nothing here posts by itself.",
    "1. Download the month's statement from internet banking as Excel (.xlsx) or CSV. Do not edit it.",
    "2. Import statement: choose the bank account and the file. Check What was understood (date, description, money in, money out, balance): a deposit must show as money in. Rows not imported lists totals or brought-forward lines it skipped. Press Import N lines.",
    "   Opening and closing balances come from the file's Balance column; with no balance column, type them from the statement. A period overlapping a statement already imported for that account is refused unless Import anyway is ticked.",
    "3. Match the obvious ones: ticks every bank line with exactly one entry in our books of the same amount within 7 days.",
    "4. The rest by hand: click a bank line under On the statement; In our books lists same-amount entries first; press Match.",
    "5. A bank charge, SMS fee or interest the books never had: click the line, then Raise a bank payment for this line (money out) or Raise a bank receipt for this line (money in). The voucher opens with date, bank and amount filled; choose the branch and the account (bank charges or bank interest) and post. It comes back matched.",
    "6. Set aside a line that should never match (a duplicate the bank printed and reversed). Bring back undoes it.",
    "7. Read the proof at the top: The bank's closing balance, Our books say it should be, Difference, Statement adds up.",
    "8. Mark reconciled once every line is matched or set aside and the difference is 0. Print gives a one-page reconciliation statement. Reopen to change it later.",
    "Timing items stay unticked and do not block: a cheque written but not cashed yet, a deposit made after bank hours. They match on next month's statement.",
  ]),
  sec("h11", "Bank reconciliation: difference is not 0", "Bank reconciliation difference not zero, Mark reconciled greyed out, statement does not add up, a line will not match", [
    "Mark reconciled stays greyed out while any line is unexplained, the statement does not add up, or the difference is not 0.",
    "- Statement adds up: no: lines missing from the file or a wrong opening/closing balance. Type the balances from the printed statement and Save balances, or download the file again.",
    "- Deposits show as minus on import: the money columns were read the wrong way round. Do not import; download the file again with its normal column names.",
    "- A bank line will not match and the amount is close: a voucher typed with the wrong amount. Reverse it, post the right amount, then Match.",
    "- A bank line has no candidate at all: posted to another bank account, or never posted. Reverse and repost to the right account, or raise the voucher from the line.",
    "- The difference equals one of our entries: that entry is dated after the statement's last day or dated wrongly.",
    "- First statement only: entries before its first date are taken as agreed with the bank, so our balance then must equal the bank's opening balance; the difference is that gap.",
    "- Match the obvious ones left a line: two of our entries have the same amount within 7 days. Match by hand using date and cheque or reference number.",
  ]),
  sec("h12", "Fixed assets after purchase", "Fixed assets: import existing assets, register a purchase, monthly depreciation, depreciation calendar, depreciation refused or not offered (not on the books yet), transfer or dispose of an asset", [
    "- Assets the shop already owns: Fixed Assets > Asset Register > Import (paste from Excel) or Add asset. Give cost, month it went into use, life in months and depreciation already taken. Opening balances take them from the register.",
    "- A new asset: post the payment or purchase invoice, open it and press Register as fixed asset; cost and date come with it. Depreciation starts in the month it goes into use, for the whole month.",
    "- Every month: Fixed Assets > Overview. When a month is ready a popup offers it: check the amounts and press Post depreciation. Depreciation Calendar shows each month, posted and coming.",
    "- Depreciation posts only for an asset whose cost is on the books: a linked purchase or its opening balance. An asset only in the register is left out of the popup, shows Not on the books yet in the Depreciation Calendar, and posting it alone is refused. Fix: post its opening balance (Accounting > Opening balances > Fixed assets) if the shop owned it before the start date, or link its purchase in Fixed Assets > Journal Reconciliation.",
    "- Moving an asset to another branch, selling or scrapping it: Fixed Assets > Disposals & Transfers (part of a group can move alone).",
    "- Journal Reconciliation checks the register against the books; Reports lists cost, depreciation and book value.",
  ]),
  sec("h13", "HR setup", "HR & Payroll setup: settings, SSB, attendance branches and shifts, holidays, leave types, employees, staff app QR", [
    "HR & Payroll has its own space in the menu.",
    "1. HR > Settings: the accounts salaries post to, payroll options, SSB (employee and employer %), the late-arrival rule, perfect-attendance bonus.",
    "2. Attendance setup: pin each branch on the map with a radius; add shifts (start, end, grace minutes, work days) and public holidays.",
    "3. Leave types: days per year, paid or unpaid, half days allowed.",
    "4. Employees: add each person (or paste from Excel) with department, position, branch, shift, basic salary, allowances and payment method.",
    "5. Staff app: on the employee page show the QR code; the person scans it on their phone to connect.",
  ]),
  sec("h14", "HR daily work and payroll", "Clock in and out, attendance corrections, leave requests, approvals, bonuses and fines, salary advances, monthly payroll run, payslips", [
    "Daily: staff clock in and out on the staff app (outside the branch radius is flagged, not blocked). Attendance shows who is in; a forgotten punch is fixed by a correction a manager approves. Leave: staff ask on the app; the line manager, then HR, approves. Approvals lists what waits for you; nobody approves their own request.",
    "Monthly:",
    "1. Bonuses & fines: one-off bonus or fine with a reason, before payroll.",
    "2. Salary advances: money paid ahead, taken back from the payslip.",
    "3. Payroll > new run for the month: draft payslips with absences, unpaid leave, overtime, lates, SSB and advances worked out.",
    "4. Open a payslip to check How it's worked out; edit a line if needed.",
    "5. Post the run (salary costs go to the books per branch), then pay salaries from cash or bank. Staff see their Payslips.",
    "6. A mistake after posting: void the run, or add a supplementary run.",
  ]),
  sec("h15", "Barcodes and printing labels", "Product barcodes (more than one per product), print barcode labels and stickers, labels from a goods receipt", [
    "- Open the product, Barcodes section. The item code is the shop's own label barcode; add supplier box barcodes underneath. One barcode belongs to one product only.",
    "- Products > Print labels prints barcode stickers (30x20 to 60x40 mm, or an A4 sheet). Only stocked products for sale are listed: office supplies and fixed assets are left out.",
    "- From a posted goods receipt: More > Print labels prints labels for what arrived.",
  ]),
  sec("h16", "Not-for-sale categories", "Not-for-sale categories (office supplies, cleaning, fixed assets): For sale / Not for sale tabs, where these items are hidden", [
    "- Settings > Categories and Settings > Sub categories have two tabs: For sale and Not for sale. Office, cleaning and fixed-asset categories sit under Not for sale.",
    "- Add category on the Not for sale tab makes the new category not for sale; its sub-categories inherit it. A category's Edit also has the Not for sale tick and the account its purchases post to.",
    "- Products in these categories are bought, never sold: they do not show on the till, sales forms, volume discounts, offers or Print labels, and a sales document refuses them.",
  ]),
  sec("h17", "Price for each variant", "Set a different price for each variant (storage, colour) of a model, from the Products panel or Price levels", [
    "Every variant has its own price at every price level.",
    "1. Products > All products, click the model. The panel shows Prices today, one row per variant: code, model name, then storage and colour.",
    "2. Click a variant's row: Price levels opens on that variant alone. Click its price cell, type the price and the Effective from date, save.",
    "3. All variants in Price levels opens every variant of the model. When setting one, tick Same price for all N variants of the model to give them all that price.",
    "Prices change only in Price levels, so every price keeps its date and history.",
  ]),
];
