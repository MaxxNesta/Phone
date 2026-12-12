import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requirePermission, can } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule, planIncludes } from "@/lib/plans";
import { booksHealth, type Check } from "@/lib/books-health";
import { fixAccountCashFlow } from "@/lib/actions";
import { money } from "@/lib/format";
import { compact } from "@/components/stat";

export const metadata = { title: "Books health" };

const GROUPS = ["ledger", "stock", "chart", "assets", "cash"] as const;

const Arrow = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9" /></svg>
);
const Tick = ({ ok }: { ok: boolean }) => ok
  ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M5 12.5 10 17 19 7" /></svg>
  : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.5" /></svg>;

/** The arc of the overall card: a shallow circle through (40,140) and (360,140). */
function Gauge({ passed, total, label }: { passed: number; total: number; label: string }) {
  const r = 220, cx = 200, cy = 291, a0 = 223.3, sweep = 93.4;
  const f = total ? passed / total : 1;
  const at = ((a0 + sweep * f) * Math.PI) / 180;
  const x = cx + r * Math.cos(at), y = cy + r * Math.sin(at);
  const arc = "M 40 140 A 220 220 0 0 1 360 140";
  return (
    <svg viewBox="0 0 400 170" className="hb-gauge" role="img" aria-label={label}>
      <path d={arc} className="hb-gauge-track" />
      <path d={arc} className="hb-gauge-fill" pathLength={100} strokeDasharray={`${f * 100} 100`} />
      <line x1="200" y1="52" x2="200" y2="64" className="hb-gauge-tick" />
      <circle cx="40" cy="140" r="3" className="hb-gauge-end" />
      <circle cx={x} cy={y} r="5" className={passed === total ? "hb-gauge-dot ok" : "hb-gauge-dot"} />
      <text x="40" y="162" textAnchor="middle">0</text>
      <text x="360" y="162" textAnchor="middle">{total}</text>
    </svg>
  );
}

/** One dot per active account, those to fix in amber. */
function Ring({ total, bad, label, small }: { total: number; bad: number; label: string; small: string }) {
  const n = Math.min(Math.max(total, 1), 60);
  const badDots = Math.min(bad, n);
  return (
    <svg viewBox="0 0 120 120" className="hb-ring" role="img" aria-label={label}>
      {Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2 - Math.PI / 2;
        const isBad = i < badDots;
        return <circle key={i} cx={60 + 50 * Math.cos(a)} cy={60 + 50 * Math.sin(a)} r={isBad ? 4 : 1.8}
          className={isBad ? "bad" : i % 6 === 0 ? "major" : undefined} />;
      })}
      <text x="60" y="60" textAnchor="middle" className="hb-ring-n">{total}</text>
      <text x="60" y="75" textAnchor="middle" className="hb-ring-l">{small}</text>
    </svg>
  );
}

export default async function BooksHealth({ searchParams }: { searchParams: Promise<{ g?: string }> }) {
  const user = await requirePermission("accounting.view");
  const { g } = await searchParams;
  const company = await getCompany();
  const t = await getTranslations("booksHealth");
  const h = await booksHealth(user.companyId, {
    assets: hasModule(company, "fixed_assets"),
    cashFlow: !company || planIncludes(company.plan, "financial_statements"),
  });
  const canFix = can(user, "accounting.post");
  const group = GROUPS.find((x) => x === g) ?? null;
  const groups = GROUPS.filter((x) => h.checks.some((c) => c.group === x));
  const passed = h.checks.filter((c) => c.ok).length;
  const check = (k: string) => h.checks.find((c) => c.key === k);
  const show = (c: Check | undefined) => !!c && (!group || c.group === group);

  const Head = ({ c, label }: { c: Check; label: string }) => (
    <div className="hb-head">
      <span className="hb-lbl">{label}</span>
      <Link href={c.href} className="hb-go" aria-label={t("open", { name: label })}><Arrow /></Link>
    </div>
  );
  const Figure = ({ c }: { c: Check }) => (
    <div className="hb-fig"><b className={c.ok ? undefined : "warn"}>{money(c.figure)}</b><span>{t(`unit.${c.unit}`)}</span></div>
  );
  const Pill = ({ ok }: { ok: boolean }) => (
    <span className={`hb-pill ${ok ? "ok" : "warn"}`}><Tick ok={ok} />{ok ? t("great") : t("needsAttention")}</span>
  );

  const tb = check("trialBalance"), je = check("journal"), st = check("stock"), fa = check("assets");
  const cc = check("chartClass"), gain = check("gainAccount"), cf = check("cashFlow");

  return (
    <div className="hb">
      <div className="hb-top">
        <div>
          <h1>{t("title")}</h1>
          <p className="hb-sub">{t("sub", { n: h.checks.length, from: h.from, to: h.to })}</p>
        </div>
        <nav className="hb-tabs" aria-label={t("groups")}>
          <Link href="/finance/health" className={!group ? "on" : undefined} aria-current={!group ? "page" : undefined}>{t("all")}</Link>
          {groups.map((x) => (
            <Link key={x} href={`/finance/health?g=${x}`} className={group === x ? "on" : undefined} aria-current={group === x ? "page" : undefined}>{t(`group.${x}`)}</Link>
          ))}
        </nav>
      </div>

      <div className="hb-grid">
        {!group && (
          <section className="hb-card hb-overall">
            <div className="hb-head"><span className="hb-lbl">{t("overall")}</span><Pill ok={passed === h.checks.length} /></div>
            <div className="hb-fig hb-fig-xl"><b>{passed}</b><span>{t("ofPass", { total: h.checks.length })}</span></div>
            <Gauge passed={passed} total={h.checks.length} label={t("ofPassLong", { passed, total: h.checks.length })} />
            <div className="hb-groups">
              {groups.map((x) => {
                const cs = h.checks.filter((c) => c.group === x), ok = cs.filter((c) => c.ok).length;
                return (
                  <Link key={x} href={`/finance/health?g=${x}`}>
                    <small>{t(`group.${x}`)}</small><b className={ok === cs.length ? undefined : "warn"}>{ok}/{cs.length}</b>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {show(tb) && (
          <section className="hb-card">
            <Head c={tb!} label={t("check.trialBalance")} />
            <Figure c={tb!} />
            <div className="hb-bars">
              <span><small>{t("debits")}</small><i /><em>{compact(h.tb.dr)}</em></span>
              <span><small>{t("credits")}</small><i /><em>{compact(h.tb.cr)}</em></span>
            </div>
          </section>
        )}

        {show(je) && (
          <section className="hb-card">
            <Head c={je!} label={t("check.journal")} />
            <Figure c={je!} />
            <div className="hb-ruler" aria-hidden="true" />
            <p className="hb-note">{t("ofEntries", { n: money(h.entries) })}</p>
          </section>
        )}

        {show(st) && (
          <section className="hb-card">
            <Head c={st!} label={t("check.stock")} />
            <Figure c={st!} />
            <div className="hb-pair">
              <span><small>{t("stockCount")}</small><b>{compact(h.stock.value)}</b></span>
              <span><small>{t("inventoryLedger")}</small><b>{compact(h.stock.gl)}</b></span>
            </div>
          </section>
        )}

        {show(fa) && (
          <section className="hb-card">
            <Head c={fa!} label={t("check.assets")} />
            <Figure c={fa!} />
            <div className="hb-dots">
              {h.assetCats.map((c) => <i key={c.name} title={c.name} className={c.ok ? undefined : "warn"} />)}
            </div>
            <p className="hb-note">{t("catsTie", { ok: h.assetCats.filter((c) => c.ok).length, n: h.assetCats.length })}</p>
          </section>
        )}

        {(show(cc) || show(gain)) && (
          <section className="hb-card hb-wide hb-chart">
            <div className="hb-chart-l">
              <span className="hb-lbl">{t("check.chart")}</span>
              <div className="hb-fig"><b className={cc!.ok && gain!.ok ? undefined : "warn"}>{Number(cc!.figure) + Number(gain!.figure)}</b><span>{t("unit.toFix")}</span></div>
              <Ring total={h.accounts.total} bad={h.misfits.length} label={t("accountsRing", { n: h.accounts.total, bad: h.misfits.length })} small={t("accounts")} />
            </div>
            <div className="hb-chart-r">
              <div className="hb-head"><Pill ok={cc!.ok && gain!.ok} /><Link href="/settings/accounts" className="hb-go" aria-label={t("open", { name: t("check.chart") })}><Arrow /></Link></div>
              {h.misfits.slice(0, 5).map((m) => (
                <div key={m.id} className="hb-issue">
                  <span>
                    <b>{m.code} · {m.name}</b>
                    <small>{t(m.r === "FIX" ? "misfitFix" : "misfitDep", { now: m.cash_flow_class ? `${m.cash_flow_class.toLowerCase()}${m.indirect_role ? `, ${m.indirect_role.toLowerCase().replace("_", " ")}` : ""}` : t("notSet") })}</small>
                  </span>
                  {canFix && (
                    <form action={fixAccountCashFlow}>
                      <input type="hidden" name="id" value={m.id} />
                      <button type="submit" className="hb-fix">{t("fix")}</button>
                    </form>
                  )}
                </div>
              ))}
              {h.misfits.length > 5 && <p className="hb-note">{t("more", { n: h.misfits.length - 5 })}</p>}
              <ul className="hb-list">
                <li className={cc!.ok ? undefined : "warn"}><Tick ok={cc!.ok} />{t(cc!.ok ? "ruleFa" : "ruleFaBad")}</li>
                <li className={gain!.ok ? undefined : "warn"}><Tick ok={gain!.ok} />
                  {gain!.ok
                    ? (h.gain.account ? t("ruleGainAt", { account: h.gain.account }) : t("ruleGain"))
                    : <span>{t("ruleGainBad", { account: h.gain.account ?? "", heading: h.gain.heading ?? "", target: h.gain.target ?? "" })}{" "}
                        <Link href="/fixed-assets/settings">{t("ruleGainGo")}</Link></span>}</li>
              </ul>
              {h.accounts.suggested > 0 && (
                <p className="hb-note">{t("suggested", { n: h.accounts.suggested, total: h.accounts.total })} <Link href="/settings/accounts">{t("review")}</Link> · <Link href="/fixed-assets/guide#cash">{t("why")}</Link></p>
              )}
            </div>
          </section>
        )}

        {show(cf) && h.cash && (
          <section className="hb-card hb-wide">
            <div className="hb-head"><span className="hb-lbl">{t("check.cashFlow")} <span className="hb-dim">· {t("ytd")}</span></span><Pill ok={cf!.ok} /></div>
            <div className="hb-fig"><b className={cf!.ok ? undefined : "warn"}>{money(cf!.figure)}</b><span>{t("cashGap")}</span></div>
            <div className="hb-flow">
              <span><small>{t("cashBegin")}</small><b>{compact(h.cash.begin)}</b></span>
              <i aria-hidden="true">+</i>
              <span><small>{t("cashChange")}</small><b>{compact(h.cash.change)}</b></span>
              <i aria-hidden="true">=</i>
              <span><small>{t("cashEnd")}</small><b>{compact(h.cash.end)}</b></span>
            </div>
            <Link href={cf!.href} className="hb-more">{t("openCashFlow")} <Arrow /></Link>
          </section>
        )}
      </div>
    </div>
  );
}
