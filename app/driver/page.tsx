import { jakarta } from "@/components/me3-view";
import { DriverApp } from "@/components/driver-app";

export const metadata = { title: "Driver", robots: { index: false } };

/**
 * The driver app on the web (2026-12-01), served by each shop's own ERP like
 * /staff. No session: the phone signs every call with its own key from
 * pairing (lib/driver-api.ts). A native build can call the same /api/driver.
 */
export default function DriverPage() {
  return <div className={jakarta.variable}><DriverApp /></div>;
}
