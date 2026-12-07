import { PairPhone } from "./pair-phone";

/** A phone signing in by QR (0254). Public: the code is the credential (lib/crm-phone.ts). */
export default function CrmPair() {
  return <div className="hrx-shell crx"><main className="hrx-main"><PairPhone /></main></div>;
}
