"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUp, SquarePen, X } from "lucide-react";
import { DENIED_EVENT } from "@/components/denied-dialog";
import type { AssistantEvent } from "@/lib/assistant";

type Msg = { role: "user" | "assistant"; content: string; steps?: { text: string; href?: string; done: boolean }[]; error?: string; stopped?: boolean };

const SAMPLES = [
  "Which iPhones are older than 90 days?",
  "Who owes us the most?",
  "Sales this month by model",
  "ဒီနေ့ ရောင်းအား ဘယ်လောက်လဲ",
];
const MY = /[က-႟]/;

/**
 * The company's letter tile (app/globals.css .amark), as on the sidebar and
 * sign-in page: a cobalt glow at rest, a light running its edge while it
 * looks things up, the letter beating while it answers.
 */
function Mark({ letter, size, mood = "idle", still }: { letter: string; size?: "sm" | "xs" | "fab"; mood?: "idle" | "think" | "talk"; still?: boolean }) {
  return (
    <div aria-hidden="true" className={`amark${size ? ` ${size}` : ""}${still ? " still" : ""}${mood === "think" ? " busy" : mood === "talk" ? " talk" : ""}`}>
      <span className="tile"><i /><b>{letter}</b></span>
    </div>
  );
}

/**
 * The AI assistant (add-on ai_assistant): the letter-tile button that opens
 * a side panel (a full sheet on a phone). The chat lives here for the visit
 * and survives moving between pages; nothing is stored.
 */
export function Assistant({ letter }: { letter: string }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [mood, setMood] = useState<"idle" | "think" | "talk">("idle");
  const busy = mood !== "idle";
  const stop = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [msgs]);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  // The till is a full screen of its own; the button would sit on its pay button.
  if (path?.startsWith("/pos")) return null;

  // The answer being written is always the last message; a new chat mid-answer leaves none.
  const patch = (f: (m: Msg) => Msg) => setMsgs((all) => all.at(-1)?.role === "assistant" ? [...all.slice(0, -1), f(all[all.length - 1])] : all);

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    const history = [...msgs.filter((m) => m.content).map(({ role, content }) => ({ role, content })), { role: "user" as const, content: q }];
    setMsgs((all) => [...all, { role: "user", content: q }, { role: "assistant", content: "", steps: [] }]);
    setDraft("");
    setMood("think");
    const ctl = new AbortController();
    stop.current = ctl;
    try {
      const res = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: history }), signal: ctl.signal });
      if (!res.ok || !res.body) {
        const why = (await res.json().catch(() => null))?.error ?? `The assistant could not answer (${res.status}).`;
        // A refusal opens the same popup as every other one; the chat keeps a short line.
        if (res.status === 403) window.dispatchEvent(new CustomEvent(DENIED_EVENT, { detail: why }));
        patch((m) => ({ ...m, error: why }));
        return;
      }
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const e = JSON.parse(line) as AssistantEvent;
          if (e.t === "step") { setMood("think"); patch((m) => ({ ...m, steps: [...(m.steps ?? []).map((s) => ({ ...s, done: true })), { text: e.text, href: e.href, done: false }] })); }
          // Text after a lookup starts a new paragraph, not the end of "I'll check…".
          else if (e.t === "text") { setMood("talk"); patch((m) => {
            const gap = m.content && m.steps?.some((s) => !s.done) && !m.content.endsWith("\n") ? "\n\n" : "";
            return { ...m, content: m.content + gap + e.d, steps: m.steps?.map((s) => ({ ...s, done: true })) };
          }); }
          else if (e.t === "error") patch((m) => ({ ...m, error: e.m }));
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) patch((m) => ({ ...m, stopped: true }));
      else patch((m) => ({ ...m, error: "The assistant could not be reached. Check the connection and try again." }));
    } finally {
      patch((m) => ({ ...m, steps: m.steps?.map((s) => ({ ...s, done: true })) }));
      stop.current = null;
      setMood("idle");
    }
  }

  const reset = () => { stop.current?.abort(); setMsgs([]); setDraft(""); box.current?.focus(); };
  const last = msgs.length - 1;

  return (
    <>
      {!open && (
        <button type="button" className="asst-fab" aria-label="Open the assistant" title="Assistant" onClick={() => setOpen(true)}>
          <Mark letter={letter} size="fab" mood={mood} />
        </button>
      )}
      {open && (
        <aside className="asst" aria-label="Assistant">
          <header className="asst-head">
            <Mark letter={letter} size="sm" mood={mood} />
            <strong>Assistant</strong><span className="asst-pill">Reads only</span><span className="asst-sp" />
            <button type="button" className="asst-ib" title="New chat" aria-label="New chat" onClick={reset}><SquarePen size={17} aria-hidden="true" /></button>
            <button type="button" className="asst-ib" title="Close" aria-label="Close the assistant" onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
          </header>
          <div className="asst-log" ref={log} aria-live="polite">
            {!msgs.length ? (
              <div className="asst-hello">
                <Mark letter={letter} mood={mood} />
                <h2>Ask about your shop</h2>
                <p>Stock, IMEIs, sales, who owes what. In English or မြန်မာ.</p>
                <div className="asst-chips">
                  {SAMPLES.map((s) => <button key={s} type="button" className="asst-chip" onClick={() => ask(s)}>{s}</button>)}
                </div>
              </div>
            ) : msgs.map((m, i) => m.role === "user" ? (
              <div key={i} className="asst-me">{m.content}</div>
            ) : (
              <div key={i} className="asst-ai">
                <Mark letter={letter} size="xs" mood={i === last ? mood : "idle"} still={i !== last} />
                <div>
                  {!!m.steps?.length && (
                    <div className="asst-steps">
                      {m.steps.map((s, j) => (
                        <span key={j} className={s.done ? "done" : undefined}><i aria-hidden="true" />
                          {s.href ? <Link href={s.href}>{s.text}</Link> : s.text}</span>
                      ))}
                    </div>
                  )}
                  {m.content && <div className="asst-txt">{m.content}</div>}
                  {i === last && busy && !m.content && !m.steps?.length && <div className="asst-note">Thinking…</div>}
                  {m.error && <div className="asst-err" role="alert">{m.error}</div>}
                  {m.stopped && <div className="asst-note">Stopped.</div>}
                </div>
              </div>
            ))}
          </div>
          <form className="asst-comp" onSubmit={(e) => { e.preventDefault(); if (busy) stop.current?.abort(); else ask(draft); }}>
            <div className="asst-box">
              <textarea ref={box} rows={1} value={draft} placeholder="Ask about stock, IMEIs, sales, who owes what…" aria-label="Your question"
                className={MY.test(draft) ? "my" : undefined}
                onChange={(e) => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
              <button type="submit" className="asst-send" aria-label={busy ? "Stop" : "Send"} disabled={!busy && !draft.trim()}>
                {busy ? <span className="asst-stop" /> : <ArrowUp size={16} strokeWidth={2.4} aria-hidden="true" />}
              </button>
            </div>
            <p className="asst-note">Reads only what you can see in the app. Answers can be wrong: check the figures before acting on them.</p>
          </form>
        </aside>
      )}
    </>
  );
}
