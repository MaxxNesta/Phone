"use server";

import { cookies } from "next/headers";
import { createSession, requestFrom } from "./auth";
import { peekCrmCode, pairCrmPhone, rememberSession, PHONE_COOKIE, PHONE_DAYS } from "./crm-phone";

/**
 * The phone's side of QR sign-in (/crm/pair). Public on purpose: the code is
 * the credential, ten minutes long and one use, and wrong codes are throttled
 * like wrong passwords (lib/crm-phone.ts).
 */
export async function peekPhoneCode(code: string): Promise<{ company: string; name: string } | { error: string }> {
  try { return await peekCrmCode(String(code ?? "").slice(0, 20), (await requestFrom()).ip); }
  catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export async function connectPhone(code: string): Promise<{ ok: true } | { error: string }> {
  try {
    const where = await requestFrom();
    const { key, deviceId, userId } = await pairCrmPhone(String(code ?? "").slice(0, 20), where.device ?? "Phone", where.ip);
    (await cookies()).set(PHONE_COOKIE, key, {
      httpOnly: true, sameSite: "lax", path: "/crm", maxAge: PHONE_DAYS * 86_400,
      secure: process.env.NODE_ENV === "production",
    });
    await rememberSession(deviceId, await createSession(userId));
    return { ok: true };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}
