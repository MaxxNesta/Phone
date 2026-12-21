import { switchRefusal } from "@/lib/features";
import { NextResponse, type NextRequest } from "next/server";
import { userForToken, permissionForPath, can, SESSION_COOKIE, authRequired, ROLES } from "@/lib/auth-core";
import { begin, heavyKindFor, TooBusy } from "@/lib/heavy";
import { sql } from "@/lib/db";
import { pathRefusal, type Plan } from "@/lib/plans";

// Every request is signed in or sent to /login, and every page is checked
// against the role's permissions here, on the server, before it renders.
// Server actions post to the page they came from, so they pass this gate too
// — and each one checks its own permission again (lib/actions.ts).

// /api/staff is the staff phone app's: it signs each request with the phone's
// own key (lib/staff-api.ts) and carries no session cookie.
// /driver and /api/driver are the driver phone's, signed the same way (lib/driver-api.ts).
// /api/health answers an outside uptime monitor: up or down, nothing else.
// /crm/pair signs a phone in by QR (lib/crm-phone.ts): the code, or the phone's own key, is its credential.
// /api/cron is Vercel's scheduler, which proves itself with CRON_SECRET (the route checks it).
const PUBLIC = ["/login", "/setup", "/api/staff", "/driver", "/api/driver", "/api/health", "/crm/pair", "/api/cron"];

/**
 * The page may run only the scripts this response vouches for: Next's own,
 * carrying the nonce, and what they load ('strict-dynamic'). An injected
 * <script> — the payload of any XSS — has no nonce and does not run.
 *
 * Styles allow inline: React writes style attributes, which a nonce cannot
 * cover. Images may come from the photo bucket. Nothing may frame the app,
 * and forms post only to it.
 */
function contentSecurityPolicy(nonce: string) {
  const dev = process.env.NODE_ENV !== "production";
  let photos = "";
  try { photos = process.env.R2_PUBLIC_BASE_URL ? new URL(process.env.R2_PUBLIC_BASE_URL).origin : ""; } catch {}
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Street map tiles for Logistics (components/tile-map.tsx): OpenStreetMap's tile server.
    `img-src 'self' data: blob: https://tile.openstreetmap.org${photos ? " " + photos : ""}`,
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    // The follow-up space's offline worker (/crm/sw) is this site's own script;
    // 'strict-dynamic' above would otherwise ignore 'self' for workers.
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * A big report or a download, counted against its limit before it runs a
 * single query (lib/heavy.ts). Prefetches are not loads, and only reading
 * counts: a report's own form posts are actions with limits of their own.
 * Refused, a page or a download shows why in place, with a way back.
 */
async function overLimit(req: NextRequest, user: { id: string; companyId: string } | null, headers: Headers) {
  const kind = req.method === "GET" && !req.headers.get("next-router-prefetch") ? heavyKindFor(req.nextUrl.pathname) : null;
  if (!kind) return null;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    await begin(kind, { companyId: user?.companyId ?? null, who: user?.id ?? `ip:${ip}` });
    return null;
  } catch (e) {
    if (!(e instanceof TooBusy)) throw e;
    const to = new URL("/busy", req.url);
    to.searchParams.set("m", e.message);
    return NextResponse.rewrite(to, { request: { headers } });
  }
}

/**
 * Web cache deception: /account/check.css must never render /account. The
 * app has no files of its own outside /_next/static (excluded below), so a
 * path ending in an extension is never a real page; refused before anything
 * renders, and never stored by a cache in front.
 */
const LOOKS_LIKE_A_FILE = /\.[A-Za-z0-9]{1,10}$/;

/**
 * The company's package and add-ons, for the package door below. One shop per
 * database, so one row.
 * ponytail: kept 30 s per server instance; a package change shows within that.
 */
let pkg: { at: number; plan: Plan; modules: string[] | null; retail_mode: boolean | null; features: Record<string, unknown> | null } | null = null;
async function companyPackage() {
  if (!pkg || Date.now() - pkg.at > 30_000) {
    const [c] = await sql`select plan, modules, retail_mode, features from company order by created_at limit 1`;
    pkg = { at: Date.now(), plan: (c?.plan ?? "ENTERPRISE") as Plan, modules: (c?.modules as string[] | null) ?? null,
            retail_mode: (c?.retail_mode as boolean | null) ?? null, features: (c?.features as Record<string, unknown> | null) ?? null };
  }
  return pkg;
}

/**
 * Refuses an address outside the package (lib/plans.ts pathRefusal): a page
 * goes home with the "Not in your package" popup; an API call or an action
 * gets a plain 403 carrying the same tag.
 */
async function packageDoor(req: NextRequest, path: string, seatPlan: string | null) {
  const why = pathRefusal(path, await companyPackage(), seatPlan);
  if (!why) return null;
  if (path.startsWith("/api/") || req.method !== "GET") {
    const [kind, key] = why.split(":");
    return NextResponse.json({ error: `This is not in this company's package (${kind === "addon" ? "add-on" : "package"} ${key}).` }, { status: 403 });
  }
  const to = req.nextUrl.clone();
  to.pathname = "/";
  to.search = `?denied=${encodeURIComponent(why)}`;
  return NextResponse.redirect(to);
}

/**
 * A page behind a shop switch that is off (orders & deliveries, consignment;
 * lib/features.ts switchRefusal): a page goes to its section's home, an API
 * call or an action gets a plain 403. Refused, not just hidden (2026-12-05).
 */
async function switchDoor(req: NextRequest, path: string) {
  const home = switchRefusal(path, await companyPackage());
  if (!home) return null;
  if (path.startsWith("/api/") || req.method !== "GET") return NextResponse.json({ error: "This is switched off for this shop." }, { status: 403 });
  const to = req.nextUrl.clone();
  to.pathname = home; to.search = "";
  return NextResponse.redirect(to);
}

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (LOOKS_LIKE_A_FILE.test(path)) {
    return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  // The layout needs the path to know which shell to draw; headers are the
  // only channel from here to a server component.
  const headers = new Headers(req.headers);
  headers.set("x-pathname", path);
  // Next reads the policy from the request to put the nonce on its scripts;
  // the root layout reads x-nonce for its one inline script.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  // Every page is somebody's data: no shared cache (a CDN, a proxy) may keep it.
  const withCsp = (res: NextResponse) => {
    res.headers.set("Content-Security-Policy", csp);
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };
  // Sign-in switched off: no login page, everyone acts as the owner.
  if (!authRequired()) {
    if (path === "/login") return withCsp(NextResponse.redirect(new URL("/", req.url)));
    // Test sites: the owner previewing a role meets that role's doors.
    const as = process.env.VERCEL_ENV !== "production" ? req.cookies.get("preview_role")?.value : undefined;
    if (as && (ROLES as readonly string[]).includes(as)) {
      const need = permissionForPath(path);
      if (need && !can({ role: as } as never, need)) {
        const to = req.nextUrl.clone();
        to.pathname = "/";
        to.search = `?denied=${encodeURIComponent(need)}`;
        return withCsp(NextResponse.redirect(to));
      }
    }
    // The owner, or on a test site the role and package being previewed (as lib/auth.ts reads them).
    const shut = await packageDoor(req, path, as && (ROLES as readonly string[]).includes(as) ? req.cookies.get("preview_plan")?.value ?? null : null);
    if (shut) return withCsp(shut);
    const off = await switchDoor(req, path);
    if (off) return withCsp(off);
    const busy = await overLimit(req, null, headers);
    if (busy) return withCsp(busy);
    return withCsp(NextResponse.next({ request: { headers } }));
  }
  if (PUBLIC.some((p) => path === p || path.startsWith(p + "/"))) {
    return withCsp(NextResponse.next({ request: { headers } }));
  }

  const user = await userForToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) {
    const to = req.nextUrl.clone();
    // A phone signed in by QR signs itself in again with its own key.
    if (path.startsWith("/crm") && req.cookies.get("crm_phone")?.value) {
      to.pathname = "/crm/pair/resume";
      to.search = `?next=${encodeURIComponent(path)}`;
      return withCsp(NextResponse.redirect(to));
    }
    to.pathname = "/login";
    to.search = path === "/" ? "" : `?next=${encodeURIComponent(path)}`;
    return withCsp(NextResponse.redirect(to));
  }

  const need = permissionForPath(path);
  if (need && !can(user, need)) {
    const to = req.nextUrl.clone();
    to.pathname = "/";
    to.search = `?denied=${encodeURIComponent(need)}`;
    return withCsp(NextResponse.redirect(to));
  }
  const shut = await packageDoor(req, path, user.seatPlan ?? null);
  if (shut) return withCsp(shut);
  const off = await switchDoor(req, path);
  if (off) return withCsp(off);

  const busy = await overLimit(req, user, headers);
  if (busy) return withCsp(busy);
  return withCsp(NextResponse.next({ request: { headers } }));
}

export const config = {
  runtime: "nodejs",
  // Everything but Next's own built assets, which live only under /_next.
  // A path is not skipped for ending in .css or .png: that is what cache
  // deception relies on (/account/check.css), and it skipped the sign-in check.
  // /staff is the staff web app: public static files with their own policy
  // (next.config.ts); it signs in to /api/staff with the phone's key, as the app does.
  // /login-moat.svg is the sign-in page's picture: one exact public file, so
  // it is shown before sign-in and cached rather than marked no-store.
  // The five /ocr files are the camera's text reader (Tesseract, open source,
  // scripts/copy-ocr.mjs): named exactly, with their own policy in next.config.ts.
  matcher: ["/((?!_next/static/|_next/image|favicon.ico|staff$|staff/|login-moat\\.svg$|ocr/worker\\.min\\.js$|ocr/tesseract-core-lstm\\.wasm\\.js$|ocr/tesseract-core-simd-lstm\\.wasm\\.js$|ocr/tesseract-core-relaxedsimd-lstm\\.wasm\\.js$|ocr/eng\\.traineddata\\.gz$).*)"],
};
