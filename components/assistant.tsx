"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowUp, History, SquarePen, X } from "lucide-react";
import { DENIED_EVENT } from "@/components/denied-dialog";
import type { AssistantEvent, Step } from "@/lib/assistant";

type Msg = {
  role: "user" | "assistant"; content: string;
  steps?: (Step & { href?: string; done: boolean })[];
  error?: string; stopped?: boolean;
};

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
 * What the page shows, as short text lines, sent with each question so the
 * assistant can say what to do next (2026-12-11). Labels and messages only:
 * the page's title, chosen options, warnings, why a button is grey and which
 * required fields are empty; never what is typed into fields.
 */
function screenText(path: string) {
  const root = document.querySelector("main") ?? document.body;
  const seen = (el: Element) => !el.closest(".asst, nav, [hidden]") && (el as HTMLElement).offsetParent !== null;
  const say = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const all = (sel: string) => [...root.querySelectorAll(sel)].filter(seen);
  const named = (el: Element) => {
    const i = el as HTMLInputElement;
    return (i.getAttribute("aria-label") || say(i.labels?.[0] ?? i.closest("label")) || i.placeholder || i.name || "").slice(0, 200);
  };
  const uniq = (xs: string[], n: number) => [...new Set(xs.filter(Boolean))].slice(0, n);
  const lines = [
    `Page: ${say(root.querySelector("h1")) || document.title} (${path})`,
    ...uniq(all('[role="radio"][aria-checked="true"], [aria-pressed="true"], [role="tab"][aria-selected="true"]').map((el) => {
      const group = el.closest('[role="radiogroup"], [role="tablist"], fieldset');
      const g = group?.getAttribute("aria-label") || say(group?.querySelector("legend"));
      return `${g ? `${g}: ` : "Chosen: "}${say(el)}`;
    }), 12),
    ...uniq(all('[role="alert"], .alert, .form-commit [role="status"], .pill.overdue').map((el) => `Message: ${say(el)}`), 10),
    ...uniq(all('button[disabled]').map((el) => say(el)).filter((t) => t.length > 2).map((t) => `Greyed out: ${t}`), 5),
    ...uniq(all("input:invalid, select:invalid, textarea:invalid").map(named).filter(Boolean).map((t) => `Required, empty or not valid: ${t}`), 8),
  ];
  return lines.join("\n").slice(0, 2500);
}

/**
 * The AI assistant (add-on ai_assistant): the letter-tile button that opens
 * a side panel (a full sheet on a phone). The chat lives here for the visit
 * and survives moving between pages; the server keeps only the questions
 * (Reports → Question log), never the answers. Text in messages/*.json
 * under "assistant", steps included, so it reads in English or Myanmar.
 */
export function Assistant({ letter, ready = true }: { letter: string; ready?: boolean }) {
  const t = useTranslations("assistant");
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
  const stepText = (s: Step) => (t.has(`step.${s.key}`) ? t(`step.${s.key}`, s.vars) : s.key);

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
      const res = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: history, screen: screenText(path ?? "") }), signal: ctl.signal });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        const why = body?.code === "limit" ? t("limit", { cap: body.cap }) : body?.code === "not_configured" ? t("notConfigured") : body?.error ?? t("failed", { status: res.status });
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
          // Anything written before a lookup is "I'll check…": the step line already says it, so it goes.
          if (e.t === "step") {
            setMood("think");
            patch((m) => ({ ...m, content: "", steps: [...(m.steps ?? []).map((s) => ({ ...s, done: true })), { key: e.key, vars: e.vars, href: e.href, done: false }] }));
          }
          else if (e.t === "text") { setMood("talk"); patch((m) => ({ ...m, content: m.content + e.d, steps: m.steps?.map((s) => ({ ...s, done: true })) })); }
          else if (e.t === "error") patch((m) => ({ ...m, error: e.m }));
        }
      }
    } catch {
      if (ctl.signal.aborted) patch((m) => ({ ...m, stopped: true }));
      else patch((m) => ({ ...m, error: t("unreachable") }));
    } finally {
      patch((m) => ({ ...m, steps: m.steps?.map((s) => ({ ...s, done: true })) }));
      stop.current = null;
      setMood("idle");
    }
  }

  const reset = () => { stop.current?.abort(); setMsgs([]); setDraft(""); box.current?.focus(); };
  const last = msgs.length - 1;
  const samples = [t("sample1"), t("sample2"), t("sample3"), t("sample4")];

  return (
    <>
      {!open && (
        <button type="button" className="asst-fab" aria-label={t("open")} title={t("title")} onClick={() => setOpen(true)}>
          <Mark letter={letter} size="fab" mood={mood} />
        </button>
      )}
      {open && (
        <aside className="asst" aria-label={t("title")}>
          <header className="asst-head">
            <Mark letter={letter} size="sm" mood={mood} />
            <strong>{t("title")}</strong><span className="asst-pill">{ready ? t("readsOnly") : t("notConfigured")}</span><span className="asst-sp" />
            <Link href="/reports/assistant" className="asst-ib" title={t("log")} aria-label={t("log")}><History size={17} aria-hidden="true" /></Link>
            <button type="button" className="asst-ib" title={t("newChat")} aria-label={t("newChat")} onClick={reset}><SquarePen size={17} aria-hidden="true" /></button>
            <button type="button" className="asst-ib" title={t("close")} aria-label={t("close")} onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
          </header>
          <div className="asst-log" ref={log} aria-live="polite">
            {!msgs.length ? (
              <div className="asst-hello">
                <Mark letter={letter} mood={mood} />
                <h2>{t("helloTitle")}</h2>
                <p>{ready ? t("helloSub") : t("notConfigured")}</p>
                {ready && <div className="asst-chips">
                  {samples.map((s) => <button key={s} type="button" className="asst-chip" onClick={() => ask(s)}>{s}</button>)}
                </div>}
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
                          {s.href ? <Link href={s.href}>{stepText(s)}</Link> : stepText(s)}</span>
                      ))}
                    </div>
                  )}
                  {m.content && <div className="asst-txt">{m.content}</div>}
                  {i === last && busy && !m.content && !m.steps?.length && <div className="asst-note">{t("thinking")}</div>}
                  {m.error && <div className="asst-err" role="alert">{m.error}</div>}
                  {m.stopped && <div className="asst-note">{t("stopped")}</div>}
                </div>
              </div>
            ))}
          </div>
          <form className="asst-comp" onSubmit={(e) => { e.preventDefault(); if (busy) stop.current?.abort(); else ask(draft); }}>
            <div className="asst-box">
              <textarea ref={box} rows={1} value={draft} placeholder={ready ? t("placeholder") : t("notConfigured")} aria-label={t("question")} disabled={!ready}
                onChange={(e) => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
              <button type="submit" className="asst-send" aria-label={busy ? t("stop") : t("send")} disabled={!busy && !draft.trim()}>
                {busy ? <span className="asst-stop" /> : <ArrowUp size={16} strokeWidth={2.4} aria-hidden="true" />}
              </button>
            </div>
            <p className="asst-note">{t("note")}</p>
          </form>
        </aside>
      )}
    </>
  );
}
