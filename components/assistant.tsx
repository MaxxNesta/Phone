"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowUp, ChevronRight, FileText, History, Sparkles, SquarePen, X } from "lucide-react";
import { DENIED_EVENT } from "@/components/denied-dialog";
import type { AssistantEvent, Step } from "@/lib/assistant";

type Msg = {
  role: "user" | "assistant"; content: string;
  steps?: (Step & { href?: string; done: boolean })[];
  error?: string; stopped?: boolean;
  /** When it was asked (HH:MM), and the follow-ups the model offered on its NEXT: line. */
  at?: string; next?: string[];
};

/**
 * The answer as written so far, split into its lead (first line), the rest,
 * and the NEXT: line of follow-up questions, which is never shown as text.
 * While it streams, a last line that may still become "NEXT:" is held back.
 */
function split(raw: string) {
  const at = raw.search(/(^|\n)\s*NEXT:/i);
  let body = at < 0 ? raw : raw.slice(0, at);
  if (at < 0) { const tail = body.slice(body.lastIndexOf("\n") + 1).trim(); if (tail && "NEXT:".startsWith(tail.toUpperCase())) body = body.slice(0, body.lastIndexOf("\n") + 1); }
  const next = at < 0 ? [] : raw.slice(at).replace(/^\s*NEXT:/i, "").split("|").map((q) => q.trim()).filter(Boolean).slice(0, 3);
  body = body.trim();
  const nl = body.indexOf("\n");
  return { lead: nl < 0 ? body : body.slice(0, nl).trim(), rest: nl < 0 ? "" : body.slice(nl + 1).trim(), body, next };
}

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
 * assistant knows the screen (2026-12-11, whole screen 2026-12-31): the open
 * window first, then headings, buttons, boxes (filled or empty), columns,
 * chosen options, warnings and why a button is grey. Never what is typed into
 * a box or what a list's rows say: those hold people's details.
 */
function screenText(path: string) {
  const main = document.querySelector("main") ?? document.body;
  // Titles and headings here are people: staff names never leave, and a customer's page names only the customer.
  const people = /^\/(hr|crm|partners|logistics)(\/|$)/.test(path), staff = /^\/(hr|logistics|crm(?!\/c\/))(\/|$)/.test(path);
  const seen = (el: Element) => !el.closest(".asst, .topbar, [hidden]") && el.getClientRects().length > 0;
  const say = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const box = [...document.querySelectorAll('[role="dialog"], [role="menu"], dialog[open]')].filter(seen).at(-1);
  const roots = box && !main.contains(box) ? [box, main] : [main];
  const all = (sel: string) => roots.flatMap((r) => [...r.querySelectorAll(sel)]).filter(seen);
  // Rows, list items and the delivery page's shelf of customers name people.
  const own = (el: Element) => !el.closest('tbody, li, [role="listbox"], .dv-boxes');
  const named = (el: Element) => {
    const i = el as HTMLInputElement;
    // A label's own words only: the options of a select inside it are not its name.
    const l = (i.labels?.[0] ?? i.closest("label"))?.cloneNode(true) as Element | undefined;
    l?.querySelectorAll("select, textarea, button").forEach((x) => x.remove());
    return (i.getAttribute("aria-label") || say(l) || i.placeholder || i.name || "").slice(0, 200);
  };
  // A button that is a card (a customer with their balance) or a link to one record is a person's details, not a control.
  const card = (el: Element) => [...el.querySelectorAll("*")].filter((x) => !x.children.length && x.textContent?.trim()).length > 2 || /[0-9a-f]{8}-[0-9a-f]{4}/.test(el.getAttribute("href") ?? "");
  // Icon buttons named after each row ("Follow up Daw Mya") share their first word; one of a kind is a control.
  const first = (w: string) => w.split(" ")[0];
  const words = (els: Element[]) => {
    const icons = els.filter((el) => !say(el)).map((el) => el.getAttribute("aria-label") || el.getAttribute("title") || "");
    return els.map((el) => say(el) || el.getAttribute("aria-label") || el.getAttribute("title") || "")
      .filter((w) => w.length > 1 && w.length <= 60 && !(icons.includes(w) && new Set(icons.filter((x) => first(x) === first(w))).size > 2));
  };
  const uniq = (xs: string[], n: number) => [...new Set(xs.filter(Boolean))].slice(0, n);
  const list = (name: string, xs: string[], n: number) => { const u = uniq(xs, n); return u.length ? [`${name}: ${u.join(" | ")}`] : []; };
  const lines = [
    `Page: ${staff ? "" : say(main.querySelector("h1")) || document.title} (${path})`,
    ...(people ? [] : list("About", all(".page-sub").map(say), 1)),
    ...(box ? [`Open window in front: ${(!people && (box.getAttribute("aria-label") || say(box.querySelector("h1, h2, h3")))) || "yes"}`] : []),
    ...uniq(all('[role="radio"][aria-checked="true"], [aria-pressed="true"], [role="tab"][aria-selected="true"]').filter(own).map((el) => {
      const group = el.closest('[role="radiogroup"], [role="tablist"], fieldset');
      const g = group?.getAttribute("aria-label") || say(group?.querySelector("legend"));
      return `${g ? `${g}: ` : "Chosen: "}${say(el)}`;
    }), 12),
    ...uniq(all('[role="alert"], .alert, .form-commit [role="status"], .pill.overdue').map((el) => `Message: ${say(el)}`), 10),
    ...uniq(all("button[disabled]").map((el) => say(el)).filter((t) => t.length > 2).map((t) => `Greyed out: ${t}`), 5),
    ...uniq(all("input:invalid, select:invalid, textarea:invalid").map(named).filter(Boolean).map((t) => `Required, empty or not valid: ${t}`), 8),
    ...list("Status", all(".pill").filter(own).map(say), 6),
    ...(people ? [] : list("Headings", all("h2, h3, legend").filter(own).map(say), 20)),
    ...list("Buttons", words(all('button, a.btn, [role="menuitem"], summary').filter((el) => own(el) && !card(el))), 45),
    ...list("Links", words(all("a[href]:not(.btn, [role=menuitem], [href^=tel], [href^=mailto])").filter((el) => own(el) && !card(el))), 25),
    ...list("Boxes", all('input:not([type="hidden"], [type="radio"], [type="checkbox"]), select, textarea').filter(own)
      .map((el) => { const n = named(el); return n && `${n} (${(el as HTMLInputElement).value ? "filled" : "empty"})`; }), 35),
    ...list("Tick boxes", all('input[type="checkbox"], input[type="radio"], [role="switch"]').filter(own)
      .map((el) => { const n = named(el) || say(el); return n && `${n} (${(el as HTMLInputElement).checked || el.getAttribute("aria-checked") === "true" ? "on" : "off"})`; }), 20),
    ...uniq(all("table").map((el) => {
      const cols = [...el.querySelectorAll("thead th")].map(say).filter(Boolean);
      return cols.length ? `Table columns: ${cols.join(" | ")} (${el.querySelectorAll("tbody tr").length} rows)` : "";
    }), 4),
    ...list("Buttons on a row", all("tbody .btn").map(say).filter((t) => t.length > 1 && t.length <= 40), 8),
  ];
  return lines.join("\n").slice(0, 5000);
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
  // The same lookup named as a source once it is done: "Receivables", not "Reading Receivables".
  const srcText = (s: Step) => (t.has(`src.${s.key}`) ? t(`src.${s.key}`, s.vars) : stepText(s));

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    const history = [...msgs.filter((m) => m.content).map(({ role, content }) => ({ role, content })), { role: "user" as const, content: q }];
    const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setMsgs((all) => [...all, { role: "user", content: q }, { role: "assistant", content: "", steps: [], at }]);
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
      // The NEXT: line becomes buttons and leaves the text, so it is never sent back as history.
      patch((m) => { const p = split(m.content); return { ...m, content: p.body, next: p.next, steps: m.steps?.map((s) => ({ ...s, done: true })) }; });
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
            <span className="asst-ttl"><strong>{t("title")}</strong><small>{t("sub")}</small></span><span className="asst-sp" />
            {/* "Reads only" is the footer's first words; the pill stays for a warning. */}
            {!ready && <span className="asst-pill">{t("notConfigured")}</span>}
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
            ) : msgs.map((m, i) => {
              if (m.role === "user") return <div key={i} className="asst-me">{m.content}</div>;
              const p = split(m.content);
              const running = m.steps?.find((s) => !s.done);
              const live = i === last && busy;
              return (
                <div key={i} className="asst-ai">
                  <Mark letter={letter} size="xs" mood={i === last ? mood : "idle"} still={i !== last} />
                  <div className="asst-card">
                    <div className="asst-meta">
                      <b>{t("title")}</b>{m.at && <span>{m.at}</span>}
                      {running ? <span className="asst-run"><i aria-hidden="true" />{stepText(running)}</span>
                        : !!m.steps?.length && <span>{t("readN", { n: m.steps.length })}</span>}
                    </div>
                    {p.lead && <p className="asst-lead">{p.lead}</p>}
                    {p.rest && <div className="asst-txt">{p.rest}</div>}
                    {live && !p.lead && !running && <div className="asst-note">{t("thinking")}</div>}
                    {m.error && <div className="asst-err" role="alert">{m.error}</div>}
                    {m.stopped && <div className="asst-note">{t("stopped")}</div>}
                    {!live && !!m.steps?.length && (
                      <div className="asst-src">
                        <span className="asst-lbl">{t("sources")}</span>
                        <div>{m.steps.map((s, j) => s.href
                          ? <Link key={j} href={s.href} className="asst-sc"><FileText size={14} aria-hidden="true" />{srcText(s)}</Link>
                          : <span key={j} className="asst-sc"><FileText size={14} aria-hidden="true" />{srcText(s)}</span>)}</div>
                      </div>
                    )}
                  </div>
                  {i === last && !busy && !!m.next?.length && (
                    <div className="asst-next">
                      <span className="asst-lbl">{t("askNext")}</span>
                      {m.next.map((q) => (
                        <button key={q} type="button" onClick={() => ask(q)}>
                          <Sparkles size={15} aria-hidden="true" /><span>{q}</span><ChevronRight size={16} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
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
