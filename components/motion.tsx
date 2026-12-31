"use client";

import { useEffect } from "react";

/**
 * Three small movements for the whole app (owner, 2026-12-31), added from
 * outside so no screen has to ask for them and none looks different at rest:
 *
 *  - a button that is working turns, then ticks when the app says it worked;
 *  - the highlight of a tab strip slides to the choice just clicked;
 *  - a window or menu grows out of the button that opened it.
 *
 * Only a mouse or finger moves things: typing, scanning and keyboard shortcuts
 * stay instant, and so does everything under reduced motion. Looks are in
 * app/motion.css; the marks are data attributes React knows nothing about.
 */
const EASE = "cubic-bezier(.2,.9,.25,1)";
const ON = '.on, .active, .sel, [aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], [aria-current]:not([aria-current="false"]), [data-active="true"]';
const WINDOWS = '[role="menu"], [role="dialog"], [role="listbox"]';
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const isOn = (el: Element) => el.matches(ON) || !!el.querySelector(":scope > input:checked");
const drawn = (el: Element, pseudo: string) => !["none", "normal"].includes(getComputedStyle(el, pseudo).content);
const rgba = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
const clear = (c: string) => c === "transparent" || rgba(c)[3] === 0;

/** Slides the highlight from the old choice to the new one, under the words. */
function glide(from: HTMLElement, to: HTMLElement) {
  const row = to.parentElement!, kids = [...row.children] as HTMLElement[];
  if (to.dataset.glide || drawn(to, "::before") || kids.some((k) => !["static", "relative"].includes(getComputedStyle(k).position))) return;
  // Settled colours, not the first frame of the button's own colour fade.
  from.style.transition = to.style.transition = "none";
  const a = getComputedStyle(from), b = getComputedStyle(to), was = b.color, off = a.color;
  const pill = !clear(b.backgroundColor) && b.backgroundColor !== a.backgroundColor && b.backgroundImage === "none";
  const line = !pill && parseFloat(b.borderBottomWidth) > 0 && !parseFloat(b.borderTopWidth) && b.borderBottomColor !== a.borderBottomColor;
  const f = from.getBoundingClientRect(), t = to.getBoundingClientRect();
  const done = () => {
    delete to.dataset.glide; delete row.dataset.glideRow;
    for (const v of ["--gl", "--gl-r", "--gl-s", "--gl-h"]) to.style.removeProperty(v);
    from.style.transition = to.style.transition = "";
  };
  if ((!pill && !line) || !t.width) return done();
  to.style.setProperty("--gl", pill ? b.backgroundColor : b.borderBottomColor);
  to.style.setProperty("--gl-r", b.borderRadius);
  to.style.setProperty("--gl-s", b.boxShadow);
  to.style.setProperty("--gl-h", b.borderBottomWidth);
  row.dataset.glideRow = "";
  to.dataset.glide = pill ? "pill" : "line";
  // Shares of the button's own width, so the page zoom does not matter.
  const pc = (n: number) => `${(n / t.width) * 100}%`;
  if (pill) to.animate([{ color: off }, { color: was }], { duration: 200, easing: "ease-out" });
  const run = to.animate([{ left: pc(f.left - t.left), right: pc(t.right - f.right) }, { left: "0%", right: "0%" }], { duration: 280, easing: EASE, pseudoElement: "::before" });
  run.onfinish = run.oncancel = done;
}

/** Waits for the click to take (a state change now, or a page a moment later), then slides. */
function slide(item: HTMLElement) {
  const kids = [...(item.parentElement?.children ?? [])] as HTMLElement[], on = kids.filter(isOn), old = on[0];
  if (on.length !== 1 || old === item || Math.abs(old.getBoundingClientRect().top - item.getBoundingClientRect().top) > 4) return;
  const until = performance.now() + 4000;
  const look = () => {
    if (!item.isConnected || !old.isConnected || performance.now() > until) return;
    if (isOn(item) && !isOn(old)) glide(old, item); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** Grows a window from where the press was. One with its own entrance keeps it, only starting from the press. */
function grow(el: Element, press: { x: number; y: number }) {
  let box = el.getBoundingClientRect();
  // A full-screen backdrop with the window inside it: the window grows, not the backdrop.
  if (el.localName !== "dialog" && box.width >= innerWidth * 0.95 && box.height >= innerHeight * 0.95 && el.firstElementChild) {
    el = el.firstElementChild; box = el.getBoundingClientRect();
  }
  if (!box.width || !box.height) return;
  const at = (p: number, start: number, size: number) => `${Math.max(-50, Math.min(150, ((p - start) / size) * 100))}%`;
  const transformOrigin = `${at(press.x, box.left, box.width)} ${at(press.y, box.top, box.height)}`;
  const own = el.getAnimations().length > 0;
  el.animate(own ? [{ transformOrigin }, { transformOrigin }] : [{ scale: 0.94, opacity: 0, transformOrigin }, { opacity: 1, offset: 0.6 }, { scale: 1, opacity: 1, transformOrigin }], { duration: 230, easing: EASE });
}

const plain = (el: Element | null): number[] => {
  for (let p = el; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (!clear(c)) return rgba(c); }
  return [255, 255, 255];
};

/** The button pressed last, while it works and until its tick has shown. */
type Pressed = { el: HTMLButtonElement; words: string; worked: boolean };
let last: Pressed | null = null;

/** Server actions on their way, by when they left. */
const calls = new Set<{ at: number }>();
function hearCalls() {
  const real = window.fetch;
  const heard: typeof fetch = async (input, init) => {
    if (!new Headers(init?.headers).has("next-action")) return real(input, init);
    const call = { at: performance.now() };
    calls.add(call);
    try { return await real(input, init); } finally { calls.delete(call); }
  };
  window.fetch = heard;
  return () => { if (window.fetch === heard) window.fetch = real; };
}

function rest(el: HTMLElement) {
  delete el.dataset.busy; delete el.dataset.done; el.removeAttribute("aria-busy"); el.style.minWidth = "";
}

/**
 * Turns while the button works. Working means it locked after the press and
 * either sends a form, says so ("Saving…") or has asked the server; or it sends
 * a plain form and the server has not answered. A − button that reached its
 * limit is locked too, and is not working.
 */
function work(el: HTMLButtonElement) {
  if (el.disabled || !el.textContent?.trim()) return;
  if (last && last.el !== el) rest(last.el);
  const mine: Pressed = { el, words: el.textContent, worked: false };
  last = mine;
  const style = getComputedStyle(el), wide = style.boxSizing === "border-box" ? style.width : "", sends = el.type === "submit" && !!el.form;
  const start = performance.now();
  let spoke = false;
  const look = () => {
    if (last !== mine || !el.isConnected) return;
    const now = performance.now(), says = /(…|\.\.\.)\s*$/.test(el.textContent ?? "") && el.textContent !== mine.words;
    spoke ||= says;
    // Disabled but its own words are back: finished, with nothing left to send.
    const asked = [...calls].some((c) => c.at >= start);
    const busy = now - start < 15000 && (el.disabled ? says || asked || (sends && !spoke) : sends && asked);
    if (busy && !mine.worked) {
      mine.worked = true;
      if (!drawn(el, "::before")) { el.style.minWidth = wide; el.dataset.busy = ""; el.setAttribute("aria-busy", "true"); }
    }
    if (mine.worked && !busy) { if (!("done" in el.dataset)) rest(el); return; }
    if (mine.worked || now - start < (el.disabled ? 15000 : 400)) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** The app said it worked (components/toast.tsx): the button that asked for it ticks, in red when something is gone. */
function tick(gone: boolean) {
  const mine = last;
  if (!mine?.worked || !mine.el.isConnected || !mine.el.getClientRects().length || calm()) return;
  const { el } = mine, style = getComputedStyle(el);
  if (drawn(el, "::after")) return;
  const mean = (c: number[]) => (c[0] + c[1] + c[2]) / 3;
  const solid = !clear(style.backgroundColor) && Math.abs(mean(rgba(style.backgroundColor)) - mean(plain(el.parentElement))) > 90;
  const width = style.boxSizing === "border-box" ? style.width : "";
  last = null;
  rest(el);
  el.style.minWidth = width;
  if (style.position === "static") el.style.position = "relative";
  el.dataset.done = `${solid ? "solid" : "plain"}${gone ? " gone" : ""}`;
  setTimeout(() => { rest(el); el.style.position = ""; }, 1300);
}

export function Motion() {
  useEffect(() => {
    let press: { x: number; y: number; at: number } | null = null;
    const click = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>('button, a, label, summary, [role="button"], [role="tab"]');
      if (!el) return;
      if (el instanceof HTMLButtonElement) work(el);
      // detail 0: pressed from the keyboard, which stays instant.
      if (!e.detail || calm()) { press = null; return; }
      const box = el.getBoundingClientRect();
      press = { x: box.left + box.width / 2, y: box.top + box.height / 2, at: performance.now() };
      slide(el);
      const before = new Set([...document.querySelectorAll(WINDOWS)].filter((w) => w.getClientRects().length));
      const here = press;
      requestAnimationFrame(() => document.querySelectorAll(WINDOWS).forEach((w) => { if (!before.has(w) && w.localName !== "dialog" && w.getClientRects().length) grow(w, here); }));
    };
    // <dialog> and <details> say they opened by their `open` attribute; heard before the next paint.
    const opened = new MutationObserver((list) => {
      if (!press || performance.now() - press.at > 700 || calm()) return;
      for (const { target } of list) {
        const el = target as Element;
        if (!el.hasAttribute("open")) continue;
        if (el.localName === "dialog") grow(el, press);
        // Only a <details> that floats is a window; one that unfolds in the page is not.
        else for (const kid of el.children) if (kid.localName !== "summary" && ["absolute", "fixed"].includes(getComputedStyle(kid).position)) grow(kid, press);
      }
    });
    const said = (e: Event) => { const tone = (e as CustomEvent).detail?.tone; if (tone === "success" || tone === "gone") tick(tone === "gone"); };
    const unhear = hearCalls();
    document.addEventListener("click", click, true);
    window.addEventListener("app:notice", said);
    opened.observe(document.documentElement, { subtree: true, attributeFilter: ["open"] });
    return () => { unhear(); document.removeEventListener("click", click, true); window.removeEventListener("app:notice", said); opened.disconnect(); };
  }, []);
  return null;
}
