"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Search, CornerDownLeft, FileText, Plus, Clock, Smartphone, User, Archive } from "lucide-react";
import type { NavAction, NavSection } from "@/lib/nav-tree";
import { quickFind, type QuickHit } from "@/lib/search-actions";

/**
 * The top bar's "Search or jump to…" (Ctrl K / ⌘K, 2026-12-06): records
 * (documents, IMEIs, customers and suppliers — through the same rules as
 * /search), pages from the menu in English and Myanmar, things to make, and
 * where you went last. Everything offered comes from lib/nav-tree.ts, already
 * cut to what this person's role, package and shop switches open. Enter on
 * free text goes to /search, which still jumps straight to an exact IMEI or
 * document number.
 */

type Row = { id: string; label: string; sub?: string; href: string; icon: React.ReactNode; group: string };
type Labels = { placeholder: string; records: string; pages: string; actions: string; recent: string; none: string; searchAll: string; cancel?: string };

const RECENT_KEY = "jumpRecent";
const readRecent = (): { label: string; sub?: string; href: string }[] => {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]").slice(0, 6); } catch { return []; }
};
const remember = (r: { label: string; sub?: string; href: string }) => {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([r, ...readRecent().filter((x) => x.href !== r.href)].slice(0, 6))); } catch { /* private window */ }
};
const fold = (s: string) => s.toLowerCase().normalize("NFKD");

export function CommandBox({ sections, actions, labels }: { sections: NavSection[]; actions: NavAction[]; labels: Labels }) {
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<QuickHit[]>([]);
  const [looking, setLooking] = useState(false);
  const [sel, setSel] = useState(0);
  const [recent, setRecent] = useState<ReturnType<typeof readRecent>>([]);
  const [, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // Ctrl K / ⌘K anywhere; "/" too, when not typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === "/" && !typing && !open) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => { if (open) { setRecent(readRecent()); setTimeout(() => input.current?.focus(), 0); } else { setQ(""); setHits([]); } }, [open]);
  useEffect(() => { setOpen(false); }, [path]);

  // Records wait for the typing to pause.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits([]); setLooking(false); return; }
    setLooking(true);
    const t = setTimeout(() => start(async () => { try { setHits(await quickFind(term)); } catch { setHits([]); } finally { setLooking(false); } }), 220);
    return () => clearTimeout(t);
  }, [q]);

  const pages = useMemo(() => sections.flatMap((s) => (s.href
    ? [{ label: s.label, en: s.en, sub: "", href: s.href }]
    : s.groups.flatMap((g) => g.items.map((it) => ({ label: it.label, en: it.en, sub: [s.label, g.label].filter(Boolean).join(" · "), href: it.href }))))), [sections]);

  const rows: Row[] = useMemo(() => {
    const term = fold(q.trim());
    if (!term) {
      return [
        ...recent.map((r, i) => ({ id: `r${i}`, label: r.label, sub: r.sub, href: r.href, icon: <Clock size={15} />, group: labels.recent })),
        ...actions.slice(0, 6).map((a, i) => ({ id: `a${i}`, label: a.label, href: a.href, icon: <Plus size={15} />, group: labels.actions })),
      ];
    }
    const words = term.split(/\s+/);
    const fits = (...xs: (string | undefined)[]) => { const hay = fold(xs.filter(Boolean).join(" ")); return words.every((w) => hay.includes(w)); };
    const icon = (k: QuickHit["kind"]) => (k === "unit" ? <Smartphone size={15} /> : k === "partner" ? <User size={15} /> : k === "imported" ? <Archive size={15} /> : <FileText size={15} />);
    return [
      ...hits.map((h, i) => ({ id: `h${i}`, label: h.label, sub: h.sub, href: h.href, icon: icon(h.kind), group: labels.records })),
      ...pages.filter((p) => fits(p.label, p.en, p.sub)).slice(0, 8).map((p, i) => ({ id: `p${i}`, label: p.label, sub: p.sub, href: p.href, icon: <FileText size={15} />, group: labels.pages })),
      ...actions.filter((a) => fits(a.label, a.en)).slice(0, 5).map((a, i) => ({ id: `a${i}`, label: a.label, href: a.href, icon: <Plus size={15} />, group: labels.actions })),
    ];
  }, [q, hits, pages, actions, recent, labels]);
  useEffect(() => { setSel(0); }, [q, hits.length]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [sel]);

  const go = (r: { label: string; sub?: string; href: string }) => {
    remember({ label: r.label, sub: r.sub, href: r.href });
    setOpen(false);
    router.push(r.href);
  };
  const searchAll = () => { const term = q.trim(); if (term) { setOpen(false); router.push(`/search?q=${encodeURIComponent(term)}`); } };

  return (
    <>
      <button type="button" className="jump-btn" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" aria-label={labels.placeholder}>
        <Search size={15} aria-hidden="true" />
        <span className="jump-ph">{labels.placeholder}</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div className="jump-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="jump" role="dialog" aria-modal="true" aria-label={labels.placeholder}>
            <div className="jump-in">
              <Search size={17} aria-hidden="true" />
              <input ref={input} value={q} placeholder={labels.placeholder} aria-label={labels.placeholder} enterKeyHint="search"
                role="combobox" aria-expanded="true" aria-controls="jump-list" aria-activedescendant={rows[sel] ? `jump-${rows[sel].id}` : undefined}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
                  else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(rows.length - 1, s + 1)); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
                  else if (e.key === "Enter") { e.preventDefault(); if (rows[sel] && !e.shiftKey) go(rows[sel]); else searchAll(); }
                }} />
              <kbd>Esc</kbd>
              {/* Phone only (the stylesheet shows it there): full screen has no outside to tap. */}
              <button type="button" className="jump-cancel" onClick={() => setOpen(false)}>{labels.cancel ?? "Cancel"}</button>
            </div>
            <div className="jump-list" id="jump-list" role="listbox" ref={list}>
              {rows.map((r, i) => (
                <div key={r.id}>
                  {(i === 0 || rows[i - 1].group !== r.group) && <span className="jump-g">{r.group}</span>}
                  <button type="button" id={`jump-${r.id}`} role="option" aria-selected={i === sel} className="jump-row"
                    onMouseMove={() => setSel(i)} onClick={() => go(r)}>
                    <span className="jump-ic" aria-hidden="true">{r.icon}</span>
                    <span className="jump-t"><b>{r.label}</b>{r.sub && <small>{r.sub}</small>}</span>
                    {i === sel && <CornerDownLeft size={14} aria-hidden="true" className="jump-enter" />}
                  </button>
                </div>
              ))}
              {q.trim() && (
                <button type="button" className="jump-all" onClick={searchAll}>
                  <Search size={14} aria-hidden="true" /> {labels.searchAll} “{q.trim()}” <kbd>Shift ↵</kbd>
                </button>
              )}
              {q.trim() && rows.length === 0 && !looking && <p className="jump-none">{labels.none}</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
