/** A date outside the calendar: years ahead open at sign-in (0308), so this is a wrong date or one from before the first year. */
export const noFiscalYear = (date: string) => new Error(
  `No fiscal year covers ${date}. Check the date first. If it is right and older than your first year, an administrator can open that year in Accounting > Year end.`);
