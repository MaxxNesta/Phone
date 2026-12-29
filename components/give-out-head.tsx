import Link from "next/link";

/** The page's name with its views beside it, as links, so each has an address of its own. */
export function GiveOutHead({ title, views, children }: { title: string; views: { href: string; label: string; on: boolean }[]; children?: React.ReactNode }) {
  return <header className="gv-head"><h1>{title}</h1>
    <nav className="gv-seg" aria-label={title}>{views.map((v) => <Link key={v.href} href={v.href} className={v.on ? "on" : ""} aria-current={v.on ? "page" : undefined}>{v.label}</Link>)}</nav>
    {children}
  </header>;
}

export function GiveOutTabs({ label, tabs }: { label: string; tabs: { href: string; label: string; n: number; on: boolean }[] }) {
  return <nav className="gv-tabs" aria-label={label}>{tabs.map((x) => <Link key={x.href} href={x.href} scroll={false} className={x.on ? "on" : ""} aria-current={x.on ? "page" : undefined}>{x.label}<span>{x.n}</span></Link>)}</nav>;
}
