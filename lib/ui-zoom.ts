/**
 * Where to draw a list fixed at the body, under a field. The page is zoomed
 * on computer screens (--ui-zoom, globals.css): a field's rect comes back in
 * zoomed pixels while a fixed element's top and left are zoomed again, so
 * the rect is divided by the zoom first or the list lands up and to the left.
 */
export function belowField(el: Element, minWidth = 0) {
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const r = el.getBoundingClientRect();
  return { top: (r.bottom + 2) / z, left: r.left / z, width: Math.max(r.width / z, minWidth) };
}
