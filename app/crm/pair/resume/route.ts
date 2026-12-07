import { NextResponse, type NextRequest } from "next/server";
import { createSession } from "@/lib/auth";
import { phoneForKey, rememberSession, PHONE_COOKIE } from "@/lib/crm-phone";

/**
 * A phone signed in by QR whose session has ended (middleware sends it here):
 * its own key opens a new session and it carries on where it was going. A
 * disconnected phone loses its key and goes to the normal sign-in page.
 */
export async function GET(req: NextRequest) {
  const next = req.nextUrl.searchParams.get("next") ?? "/crm/today";
  const safe = next.startsWith("/crm") && !next.startsWith("//") ? next : "/crm/today";
  const phone = await phoneForKey(req.cookies.get(PHONE_COOKIE)?.value);
  if (!phone) {
    const res = NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(safe)}`, req.url));
    res.cookies.delete({ name: PHONE_COOKIE, path: "/crm" });
    return res;
  }
  await rememberSession(phone.deviceId, await createSession(phone.userId));
  return NextResponse.redirect(new URL(safe, req.url));
}
