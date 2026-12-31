/** Whether a message is a limit's refusal (lib/heavy.ts): shown as "wait", not as a failure. */
export const isBusyText = (s: string) =>
  /^(Too many .* in the last minute|Another of these is already running)/.test(s);

/** Whether a success took something away: shown in red, not as a save. shortcut: reads the words, in both languages; give the actions a tone of their own if one is ever misread. */
export const isGoneText = (s: string) =>
  /\b(deleted|removed|voided|discarded|cancelled|deactivated|reversed)\b|ဖျက်|ဖယ်ပြီး|ရပ်ထားပြီး/i.test(s);
