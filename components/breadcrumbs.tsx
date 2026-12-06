import { TrailEnd } from "@/components/top-crumb";

/**
 * Where this page sits. Since 2026-12-06 the trail is drawn once, in the top
 * bar, from the menu (components/top-crumb.tsx): this hands over only what the
 * menu cannot know — the list this page belongs to (the last step with a
 * link) and what the page is (the last step). It draws nothing here.
 */
export function Breadcrumbs({ trail }: { trail: { label: string; href?: string }[] }) {
  const last = trail[trail.length - 1];
  const parent = [...trail.slice(0, -1)].reverse().find((c) => c.href)?.href;
  return last ? <TrailEnd parent={parent} steps={[{ label: last.label }]} /> : null;
}
