import type { Partner } from "@/components/partner-edit-form";
import type { PayHabit } from "./pay-rhythm";
import { creditState } from "./credit-state";

/** Below this share of invoices paid on time, a customer "pays late". */
export const LATE = 70;

/** One word for what stands out: over the limit, pays late, quiet, reliable. */
export function customerTag(p: Partner, habit: PayHabit | undefined, daysSince: number | null) {
  const cs = creditState(p);
  if (!p.is_active) return ["off", "Inactive"] as const;
  if (cs.kind === "OVER") return ["bad", "Over limit"] as const;
  if (habit && habit.sticks.length && (habit.onTimePct ?? 100) < LATE) return ["warn", "Pays late"] as const;
  if (daysSince === null || daysSince > 90) return ["quiet", "Quiet"] as const;
  if (habit && habit.sticks.length >= 5 && (habit.onTimePct ?? 0) >= 90) return ["ok", "Reliable"] as const;
  return null;
}

export function agoText(days: number | null) {
  return days === null ? "Never" : days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 30 ? `${days} days ago` : days < 365 ? `${Math.round(days / 30)} mo ago` : "Over a year ago";
}
