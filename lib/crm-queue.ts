"use client";

import { logContact, recordPayment } from "./crm-actions";

/**
 * The follow-up space's waiting list on the phone (0258). A contact or money
 * received made without internet is kept here, in this browser, with its own
 * id and the time it happened, and sent when the line is back
 * (components/crm-offline.tsx). The id makes a resend harmless on the server.
 * ponytail: localStorage, not IndexedDB; a few hundred small items at most.
 */

export type Queued = {
  id: string; kind: "contact" | "payment"; at: string; label: string; sub: string;
  fields: Record<string, string>; state: "waiting" | "sending" | "failed"; error?: string;
};

const KEY = "crm-queue-v1";
export const QUEUE_EVENT = "crm-queue";

export function readQueue(): Queued[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Queued[]; } catch { return []; }
}
function write(q: Queued[]) {
  localStorage.setItem(KEY, JSON.stringify(q));
  window.dispatchEvent(new Event(QUEUE_EVENT));
}
export const patchQueued = (id: string, p: Partial<Queued>) => write(readQueue().map((x) => (x.id === id ? { ...x, ...p } : x)));
export const dropQueued = (id: string) => write(readQueue().filter((x) => x.id !== id));

const send = (kind: Queued["kind"], fd: FormData) => (kind === "contact" ? logContact(null, fd) : recordPayment(null, fd));
const toForm = (fields: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v); return fd; };

/**
 * Sends now when there is a line; keeps it on the phone when there is none or
 * the request cannot get through. A refusal from the server (a wrong amount)
 * is not kept: it comes back as the error to show on the form.
 */
export async function sendOrKeep(kind: Queued["kind"], fd: FormData, label: string, sub: string): Promise<"sent" | "kept" | { error: string }> {
  const id = crypto.randomUUID();
  fd.set("client_id", id);
  fd.set("at", new Date().toISOString());
  const fields: Record<string, string> = {};
  fd.forEach((v, k) => { if (typeof v === "string") fields[k] = v; });
  const keep = () => { write([...readQueue(), { id, kind, at: fields.at, label, sub, fields, state: "waiting" }]); return "kept" as const; };
  if (!navigator.onLine) return keep();
  try {
    const r = await send(kind, fd);
    return "error" in r ? { error: r.error } : "sent";
  } catch {
    return keep();
  }
}

/** Sends what is waiting, oldest first. Stops at the first item the line cannot carry. Returns how many went. */
export async function flushQueue(): Promise<{ sent: number; stopped: boolean }> {
  let sent = 0;
  for (const item of readQueue().filter((x) => x.state !== "failed")) {
    patchQueued(item.id, { state: "sending" });
    try {
      const r = await send(item.kind, toForm(item.fields));
      if ("error" in r) patchQueued(item.id, { state: "failed", error: r.error });
      else { dropQueued(item.id); sent++; }
    } catch {
      patchQueued(item.id, { state: "waiting" });
      return { sent, stopped: true };
    }
  }
  return { sent, stopped: false };
}
