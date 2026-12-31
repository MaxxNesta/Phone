/**
 * Reading what a form sent, on the server, with limits.
 *
 * Every server action reads its fields through these, so the rules live in
 * one place: text is trimmed, stripped of control characters and capped in
 * length; a number is a real, finite number of a sane size (commas allowed,
 * "1,000" is a thousand, not zero); a date is a real calendar date.
 *
 * A field that breaks a rule throws with the field's name, which each action
 * turns into the error message it shows. Business rules (a quantity above
 * zero, a price list's limits) stay with the action that knows them.
 */

/** Long enough for any remark or address; short enough that nobody stores a novel in a code field. */
export const TEXT_MAX = 2000;
/** Larger than any figure this business will see, small enough to stay exact as a double. */
export const NUMBER_MAX = 1e13;

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Text with the rules applied; for values that did not come through a FormData field. */
export function cleanStr(value: unknown, key = "text", max = TEXT_MAX): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new Error(`${key}: expected text`);
  }
  const s = String(value).replace(CONTROL, "").trim();
  if (s.length > max) throw new Error(`${key} is too long (${s.length} characters; the limit is ${max}).`);
  return s;
}

/**
 * Fields that carry a payload rather than a value — a JSON list, a CSV, an
 * image — and their own ceilings. Everything else gets TEXT_MAX.
 */
const MB = 1024 * 1024;
export const PAYLOAD_MAX: Record<string, number> = {
  photo_data: 12 * MB, file: 8 * MB, csv: 8 * MB, payload: 2 * MB, lines: 2 * MB,
  allocations: 2 * MB, orders: 2 * MB, suggestions: 2 * MB, prices: 2 * MB, packs: MB,
  tenders: 10_000, variant_plan: MB, settings: MB, axes: 10_000, fingerprint: 100_000,
};

/** A text field: trimmed, no control characters, within its length limit. */
export function str(fd: FormData, key: string, max = PAYLOAD_MAX[key] ?? TEXT_MAX): string {
  const v = fd.get(key);
  if (v instanceof File) throw new Error(`${key}: expected text, got a file`);
  return cleanStr(v, key, max);
}

/** A number: blank is 0; anything else must be a finite number within ±NUMBER_MAX. */
export function cleanNum(value: unknown, key = "number"): number {
  if (value === null || value === undefined) return 0;
  const s = typeof value === "number" ? value : String(value).replace(/,/g, "").trim();
  if (s === "") return 0;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`${key} must be a number.`);
  if (Math.abs(n) > NUMBER_MAX) throw new Error(`${key} is too large.`);
  return n;
}

export function num(fd: FormData, key: string): number {
  const v = fd.get(key);
  if (v instanceof File) throw new Error(`${key}: expected a number, got a file`);
  return cleanNum(v, key);
}

/** A YYYY-MM-DD date that exists on the calendar, or "" when blank. */
export function date(fd: FormData, key: string): string {
  const s = str(fd, key, 10);
  if (!s) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${key} must be a date (YYYY-MM-DD).`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new Error(`${key} is not a real date.`);
  return s;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An id field: a UUID, or "" when blank. */
export function id(fd: FormData, key: string): string {
  const s = str(fd, key, 36);
  if (s && !UUID.test(s)) throw new Error(`${key} is not a valid id.`);
  return s;
}
export const isUuid = (s: unknown) => typeof s === "string" && UUID.test(s);

/** Characters that take no space: a "name" made only of these looks blank on every screen. */
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;
/** What a missing value turns into when something sends it as text. */
const PLACEHOLDER = /^(null|undefined|nil|none|nan|n\/a|na|-+|\.+|_+)$/i;
export const PERSON_NAME_MAX = 80;

/**
 * A person's name, or the reason it is not one. Trimmed, inner spaces
 * collapsed, invisible characters removed; refused when nothing is left,
 * when it is a placeholder such as "null", when it holds no letter in any
 * script (Myanmar included), or when it is longer than a name can be.
 */
export function personName(value: unknown): { name: string } | { error: string } {
  const s = cleanStr(value, "name", TEXT_MAX).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  if (!s) return { error: "Enter a name." };
  if (PLACEHOLDER.test(s)) return { error: `"${s}" is not a name. Enter the person's name.` };
  if (!/\p{L}/u.test(s)) return { error: "A name needs at least one letter." };
  if (s.length > PERSON_NAME_MAX) return { error: `A name can be at most ${PERSON_NAME_MAX} characters.` };
  return { name: s };
}

/** "Aye Aye" -> "AA", for the round badge. */
export const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/**
 * What someone types to sign in: a plain name such as cashier1, or an email.
 * Nothing is ever sent to it. Kept in small letters, and compared that way, so
 * Cashier1 and cashier1 are the same person.
 */
export function signInName(value: unknown): { login: string } | { error: string } {
  const login = cleanStr(value, "sign-in name", 254).toLowerCase();
  if (!login) return { error: "Enter a sign-in name." };
  if (login.includes("@") ? !/^\S+@\S+$/.test(login) : !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(login)) {
    return { error: "A sign-in name is 3 to 40 English letters or numbers with no spaces, like cashier1. An email works too." };
  }
  return { login };
}
