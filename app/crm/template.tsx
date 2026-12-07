/**
 * Marks every follow-up page with the time its figures were made (0258), so
 * a copy shown without internet can say "copy from 10:31" (components/crm-offline.tsx).
 */
export default function CrmTemplate({ children }: { children: React.ReactNode }) {
  return <>{children}<span hidden data-crm-asof={Date.now()} /></>;
}
