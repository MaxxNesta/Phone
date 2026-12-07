import Link from "next/link";
import { CustomerTile } from "./customer-directory";

/**
 * The strip a report shows when it was opened for one customer (2026-12-07):
 * whose data this is and what of it, a way back to the customer, and a way
 * out to everyone. One look on every report the customer page links to.
 */
export function CustomerScope({ id, name, what, clearHref }: {
  id: string; name: string;
  /** What the page shows for them: "Phones sold to them", "What they bought"… */
  what: string;
  /** The same page without the customer. */
  clearHref: string;
}) {
  return (
    <section className="cscope" aria-label={`Showing ${name} only`}>
      <CustomerTile id={id} name={name} size={40} />
      <div className="cscope-who"><small>{what}</small><b>{name}</b></div>
      <Link href={`/partners/${id}`} className="cscope-back">← Back to customer</Link>
      <Link href={clearHref} className="cscope-clear" aria-label={`Show everyone, not only ${name}`}>Show everyone <span aria-hidden="true">×</span></Link>
    </section>
  );
}
