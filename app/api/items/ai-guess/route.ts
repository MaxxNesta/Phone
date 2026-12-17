import { guessItemFieldsForImport } from "@/lib/actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The import screen's AI fill, as a plain request rather than a server action:
 * Next runs a page's server actions one at a time, so batches sent that way
 * queue behind each other and every re-check of the sheet waits behind them.
 * Same checks as the action it calls (sign-in, items.manage, the daily cap).
 */
export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return Response.json({ error: "Not from this site." }, { status: 403 });
  let items: unknown;
  try { ({ items } = await req.json()); } catch { return Response.json({ error: "Not a request this takes." }, { status: 400 }); }
  try {
    return Response.json({ rows: await guessItemFieldsForImport(items as never) });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
