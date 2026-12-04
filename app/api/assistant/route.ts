import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { runAssistant, type ChatTurn } from "@/lib/assistant";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TURNS = 12, MAX_CHARS = 2000;

/**
 * The assistant panel's one call (components/assistant.tsx): the chat so far
 * in, the answer out as one JSON event per line (lib/assistant.ts). Signed
 * in (middleware), the add-on bought, and every lookup checked again as
 * this person inside runAssistant.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Your session has ended. Sign in again." }, { status: 401 });
  const company = await getCompany();
  if (!hasModule(company, "ai_assistant")) {
    return Response.json({ error: "The AI assistant is not in this company's package (add-on ai_assistant)." }, { status: 403 });
  }
  if (!process.env.DEEPSEEK_API_KEY) {
    return Response.json({ error: "The assistant has no AI key yet. Add DEEPSEEK_API_KEY to the environment." }, { status: 503 });
  }
  const body = await req.json().catch(() => null);
  const history: ChatTurn[] = (Array.isArray(body?.messages) ? body.messages : [])
    .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  if (history.at(-1)?.role !== "user") return Response.json({ error: "Nothing was asked." }, { status: 400 });

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctl) {
      const send = (e: object) => ctl.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      try {
        for await (const e of runAssistant(user, company?.name ?? "the shop", history, req.signal)) send(e);
      } catch (e) {
        if (!req.signal.aborted) send({ t: "error", m: (e as Error).message || "The assistant could not answer." });
      }
      ctl.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
