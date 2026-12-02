import { ExecPageSkeleton } from "@/components/exec-skeleton";

/* The Executive space's skeleton: its header, headline, four figures and the
   cards that follow, so the page does not jump when the figures land. Shown at
   once on the first visit and when the period changes; switching tabs needs no
   server and never shows it. */
export default function Loading() {
  return <ExecPageSkeleton />;
}
