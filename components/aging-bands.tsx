/**
 * The five bands, in the order a bill passes through them.
 *
 * Green through red because the sequence is a worsening one and that is the
 * one place a colour ramp says something true: 90+ is not a different kind of
 * debt from 31-60, it is the same debt later. `ink` is the darker reading of
 * each band, for a figure that has to stay legible against white.
 */
export const BUCKETS = [
  { key: "current_amt", field: "current_amt", bucket: "CURRENT", label: "Not yet due",
    band: "#7FBF9B", ink: "#2F6B4F" },
  { key: "d1_30",  field: "d1_30",  bucket: "1-30",  label: "1–30 days",
    band: "#F2D06B", ink: "#8A6A00" },
  { key: "d31_60", field: "d31_60", bucket: "31-60", label: "31–60 days",
    band: "#F0A868", ink: "#9A5316" },
  { key: "d61_90", field: "d61_90", bucket: "61-90", label: "61–90 days",
    band: "#E8879B", ink: "#A33049" },
  { key: "d90",    field: "d90",    bucket: "90+",   label: "90+ days",
    band: "#D9566B", ink: "#B4283C" },
  /* Last, and deliberately outside the ramp. Pale blue because it is not a
     position on the scale from healthy to hopeless — it is an absence of one.
     Given green it read as settled; given red it would read as overdue, and
     it is neither. Somebody simply has to find out what was agreed. */
  { key: "no_due",  field: "no_due",  bucket: "NO_DUE_DATE", label: "No due date",
    band: "#8FB8F0", ink: "#0058B8" },
] as const;

/**
 * The same ramp for goods that shipped and were never billed, which pass
 * through five bands of their own. No "not yet due" and no "no due date": a
 * delivery has a date and nothing about it is agreed, so the only question
 * is how long ago it left. The first week is its own band because inside it
 * nothing is wrong — the invoice is simply still being written.
 */
export const SHIPPED_BANDS = [
  { key: "d0_7",   bucket: "0-7",   label: "0–7 days",
    band: "#7FBF9B", ink: "#2F6B4F" },
  { key: "d8_30",  bucket: "8-30",  label: "8–30 days",
    band: "#F2D06B", ink: "#8A6A00" },
  { key: "d31_60", bucket: "31-60", label: "31–60 days",
    band: "#F0A868", ink: "#9A5316" },
  { key: "d61_90", bucket: "61-90", label: "61–90 days",
    band: "#E8879B", ink: "#A33049" },
  { key: "d90",    bucket: "90+",   label: "90+ days",
    band: "#D9566B", ink: "#B4283C" },
] as const;
