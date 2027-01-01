import Link from "next/link";
import { redirect } from "next/navigation";
import { branchFilterOn, getCompany, getPartners } from "@/lib/queries";
import { sql } from "@/lib/db";
import { updatePartner, deactivatePartner, activatePartner, deletePartner, saveSupplierItem, deleteSupplierItem } from "@/lib/actions";
import { PartnerRow } from "@/components/partner-row";
import { CustomerDirectory } from "@/components/customer-directory";
import { opensPath } from "@/lib/nav-tree";
import { requireUser, can } from "@/lib/auth";
import { SupplierRow } from "@/components/supplier-row";
import { NonTradeRow } from "@/components/non-trade-row";
import { nonTradeAccounts } from "@/lib/posting";
import { scopedBranch } from "@/lib/branch-scope";
import { SupplierPanelProvider } from "@/components/supplier-panel";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";
import { payHabits, lastBought } from "@/lib/pay-rhythm";
import { todayLocal } from "@/lib/format";

export default async function Partners({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; category?: string }>;
}) {
  const company = await getCompany();
  const t = await getTranslations("partners");
  const c = await getTranslations("common");
  const it = await getTranslations("items");
  if (!company) return <div className="empty">{c("noCompany")}</div>;

  const { role, category } = await searchParams;
  const all = (await getPartners(company.id)) as any[];
  const currencies = await sql`select code, name from currency order by code`;
  // The price columns this company keeps, so a customer can be put on one.
  const priceLevels = (await sql`
    select id, name from price_level where company_id = ${company.id} and branch_id is null order by id = fn_default_price_level(${company.id}) desc, sort_order`
  ) as unknown as { id: string; name: string }[];
  const allCategories = (await sql`
    select id, name, kind from partner_category
     where company_id = ${company.id} and is_active order by sort_order, name`
  ) as unknown as { id: string; name: string; kind: string }[];
  const categories = allCategories.filter((c) => c.kind === "CUSTOMER");
  const supplierCategories = allCategories.filter((c) => c.kind === "SUPPLIER");

  // Customers and Suppliers in the nav are filtered views of this same
  // table, not separate lists — the same company is routinely both, and
  // splitting the data would mean reconciling one partner against itself.
  const byRole =
    role === "customer" ? all.filter((p) => p.is_customer)
    : role === "supplier" ? all.filter((p) => p.is_supplier)
    : role === "non-trade" ? all.filter((p) => p.is_non_trade)
    // Everyone we trade with; people outside trade have their own list.
    : all.filter((p) => !p.is_non_trade);

  /* ?category=<id> narrows to one kind of trade, and ?category=none to the
     ones nobody has classified — the second is the useful one while the
     field is still being filled in. */
  const partners =
    category === "none"
      ? byRole.filter((p) => (role === "supplier" ? !p.supplier_category_id : !p.category_id))
    : category
      ? byRole.filter((p) => p.category_id === category || p.supplier_category_id === category)
    : byRole;
  const uncategorised = byRole.filter((p) =>
    role === "supplier" ? !p.supplier_category_id : !p.category_id).length;
  // The filter bar offers the side being looked at.
  const filterCats = role === "supplier" ? supplierCategories : categories;

  if (role === "customer") {
    /* Customers as master data (2026-12-06, owner-approved preview): rows or
       cards, saved views, a side panel; the full record is /partners/[id].
       How each pays and what each bought: one grouped query each. */
    const user = await requireUser();
    const [habitMap, boughtMap] = await Promise.all([payHabits(company.id), lastBought(company.id)]);
    return (
      <CustomerDirectory
        customers={byRole}
        habits={Object.fromEntries(habitMap)}
        bought={Object.fromEntries([...boughtMap].map(([k, v]) => [k, { last: v.last, total: v.total }]))}
        groups={categories}
        levels={priceLevels}
        today={todayLocal()}
        can={{
          receive: opensPath("/receivables/receive", user, company),
          sale: opensPath("/sales/new", user, company),
          create: can(user, "partners.manage"),
        }}
        initialGroup={category}
      />
    );
  }

  if (role === "non-trade") {
    /* Outside buying and selling (0290; owner, 2026-12-22): a plain list with
       what stands between us, and nothing of sales, purchases or credit. */
    const user = await requireUser();
    if (!can(user, "accounting.view")) redirect("/partners?role=customer&denied=accounting.view");
    const accounts = Object.values(await nonTradeAccounts(sql, company.id)).filter(Boolean) as string[];
    const branch = await scopedBranch(undefined);
    // Both accounts together, as Other receivables and Other payables show a person.
    const balances = new Map((accounts.length ? await sql`
      select jl.partner_id, sum(jl.base_amount)::float as v from journal_line jl
       where jl.company_id = ${company.id} and jl.account_id = any(${accounts}) and jl.partner_id is not null
         ${branchFilterOn(sql`jl`, branch)}
       group by 1` : []).map((r) => [r.partner_id as string, Number(r.v)]));
    const manage = can(user, "partners.manage");
    return (
      <>
        <div className="page-head">
          <h1>{t("nonTrade")}</h1>
          <HelpHint>{t("nonTradeHelp")}</HelpHint>
        </div>
        <section>
          <div className="card">
            <div className="card-head">
              <span className="page-sub">{t("records", { n: byRole.length })}</span>
              {manage && <span className="actions"><Link href="/partners/new?role=non-trade" className="btn">{t("newNonTrade")}</Link></span>}
            </div>
            <DataTable
              rows={byRole.map((p): DataRow => {
                const v = balances.get(p.id) ?? 0;
                return {
                  key: p.id,
                  searchText: [p.code, p.name, p.name_my, p.phone].filter(Boolean).join(" "),
                  facet: { status: p.is_active ? "active" : "inactive", balance: v > 0.005 ? "owes" : v < -0.005 ? "owed" : "none" },
                  sort: { code: p.code, name: p.name, phone: p.phone ?? "", owes: Math.max(v, 0), owed: Math.max(-v, 0), status: p.is_active ? 1 : 0 },
                  node: <NonTradeRow partner={p} balance={v} canManage={manage} updateAction={updatePartner}
                    deactivateAction={deactivatePartner} activateAction={activatePartner} deleteAction={deletePartner} />,
                };
              })}
              emptyLabel={t("noNonTrade")}
              searchPlaceholder={t("searchPartners")}
              defaultSort={{ key: "code", dir: "asc" }}
              tableClassName="dt-compact"
              storageKey="partners:non-trade"
              filters={[
                { key: "status", label: c("status"), allLabel: t("allStatuses"),
                  options: [{ value: "active", label: t("activeLower") }, { value: "inactive", label: t("inactiveLower") }] },
                { key: "balance", label: t("balance"), allLabel: t("allBalances"),
                  options: [{ value: "owes", label: t("owesUs") }, { value: "owed", label: t("weOwe") }, { value: "none", label: t("noBalance") }] },
              ]}
              columns={[
                { key: "code", label: c("code"), sortable: true },
                { key: "name", label: c("name"), sortable: true },
                { key: "phone", label: t("phone"), sortable: true },
                { key: "owes", label: t("owesUs"), sortable: true, align: "r" },
                { key: "owed", label: t("weOwe"), sortable: true, align: "r" },
                { key: "status", label: c("status"), sortable: true },
                { key: "actions", label: "" },
              ]}
            />
          </div>
        </section>
      </>
    );
  }

  if (role === "supplier") {
    const cp = await getTranslations("customerPanel");
    const sp = await getTranslations("supplierPanel");
    const suppliers = byRole;
    const srows: DataRow[] = suppliers.map((p) => ({
      key: p.id,
      searchText: [p.code, p.name, p.name_my, p.company_name, p.contact_person, p.phone, p.township, p.region].filter(Boolean).join(" "),
      facet: {
        status: p.is_active ? "active" : "inactive",
        category: p.supplier_category_id ?? "none",
        currency: p.currency ?? "home",
        delivery: p.lead_time_days === null ? "unset" : "set",
        owed: Number(p.outstanding) > 0.005 ? "yes" : "no",
      },
      sort: {
        supplier: p.code,
        contact: p.contact_person ?? p.company_name ?? "",
        currency: p.currency ?? "",
        delivery: p.lead_time_days === null ? Number.MAX_SAFE_INTEGER : Number(p.lead_time_days),
        owed: Number(p.outstanding),
        status: p.is_active ? 1 : 0,
      },
      node: (
        <SupplierRow partner={p} deactivateAction={deactivatePartner}
          activateAction={activatePartner} deleteAction={deletePartner} />
      ),
    }));
    const currencyCodes = [...new Set(suppliers.map((p) => p.currency).filter(Boolean))].sort() as string[];
    return (
      <>
        <datalist id="currency-codes">
          {currencies.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </datalist>
        <SupplierPanelProvider suppliers={suppliers} supplierCategories={supplierCategories}
          updateAction={updatePartner} saveTermAction={saveSupplierItem} deleteTermAction={deleteSupplierItem}>
          <div className="page-head">
            <h1>{t("suppliers")}</h1>
            <HelpHint>{t("filteredHelp")}</HelpHint>
          </div>
          <section>
            <div className="card">
              <div className="card-head">
                <span className="page-sub">{t("records", { n: suppliers.length })}</span>
                <span className="actions">
                  <Link href="/partners/new?role=supplier" className="btn">{t("newSupplier")}</Link>
                </span>
              </div>
              <DataTable
                rows={srows}
                emptyLabel={t("noPartners")}
                searchPlaceholder={sp("searchSuppliers")}
                defaultSort={{ key: "supplier", dir: "asc" }}
                tableClassName="dt-compact ctable stable"
                storageKey="partners:suppliers:v1"
                initialFilters={category ? { category } : {}}
                filters={[
                  { key: "status", label: c("status"), allLabel: cp("allStatuses"),
                    options: [{ value: "active", label: t("activeLower") }, { value: "inactive", label: t("inactiveLower") }] },
                  { key: "category", label: sp("group"), allLabel: t("allGroups"),
                    options: [...supplierCategories.map((x) => ({ value: x.id, label: x.name })),
                              { value: "none", label: t("notCategorised") }] },
                  { key: "owed", label: sp("owed"), allLabel: sp("allOwed"),
                    options: [{ value: "yes", label: sp("owedYes") }, { value: "no", label: sp("owedNo") }] },
                  { key: "currency", label: sp("currency"), allLabel: sp("allCurrencies"), more: true,
                    options: [{ value: "home", label: sp("homeCurrency") }, ...currencyCodes.map((v) => ({ value: v, label: v }))] },
                  { key: "delivery", label: sp("usualDelivery"), allLabel: sp("allDelivery"), more: true,
                    options: [{ value: "set", label: sp("deliverySet") }, { value: "unset", label: sp("notSet") }] },
                ]}
                columns={[
                  { key: "supplier", label: sp("supplier"), sortable: true },
                  { key: "contact", label: sp("contact"), sortable: true },
                  { key: "currency", label: sp("currency"), sortable: true },
                  { key: "delivery", label: sp("usualDelivery"), sortable: true },
                  { key: "owed", label: sp("owed"), sortable: true, align: "r" },
                  { key: "status", label: c("status"), sortable: true },
                  { key: "actions", label: "" },
                ]}
              />
            </div>
          </section>
        </SupplierPanelProvider>
      </>
    );
  }

  const rows: DataRow[] = partners.map((p) => ({
    key: p.id,
    searchText: [p.code, p.name, p.name_my, p.company_name, p.member_card_id, p.region, p.township].filter(Boolean).join(" "),
    sort: {
      code: p.code,
      name: p.name,
      company_name: p.company_name ?? "",
      member: p.member_card_id ?? "",
      role: `${p.is_customer ? t("customer") : ""} ${p.is_supplier ? t("supplier") : ""}`.trim(),
      region: p.region ?? "",
      township: p.township ?? "",
      price_level: p.price_level_name ?? "",
      category: (role === "supplier" ? p.supplier_category_name : p.category_name) ?? "",
      payment_terms_days: Number(p.payment_terms_days),
      outstanding: Number(p.outstanding),
      // Sorting by what is left of a limit puts whoever is closest to it at
      // the top. Customers with no limit sort last rather than first, since
      // "not set" is not the same as "nothing left".
      credit_limit: p.credit_limit === null ? -1 : Number(p.credit_limit),
      available: p.credit_limit === null
        ? Number.MAX_SAFE_INTEGER
        : Number(p.available ?? p.credit_limit),
      is_active: p.is_active ? 1 : 0,
    },
    node: (
      <PartnerRow
        partner={p}
        priceLevels={priceLevels}
        categories={categories}
        supplierCategories={supplierCategories}
        updateAction={updatePartner}
        deactivateAction={deactivatePartner}
        activateAction={activatePartner}
        deleteAction={deletePartner}
      />
    ),
  }));

  return (
    <>
      {/* One list of codes for every row's currency field. */}
      <datalist id="currency-codes">
        {currencies.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}
      </datalist>
      <div className="page-head">
        <h1>{role === "customer" ? t("customers") : role === "supplier" ? t("suppliers") : t("businessPartners")}</h1>
        <HelpHint>
          {role
            ? t("filteredHelp")
            : t("allHelp")}
        </HelpHint>
      </div>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{role === "customer" ? t("customers") : role === "supplier" ? t("suppliers") : t("partners")}</h2>
            <span className="actions">
              {/* Only offered once categories exist, and the uncategorised
                  count is shown because a classification half filled in is
                  worse than none — it looks complete on a report. */}
              {filterCats.length > 0 && (
                <span className="page-sub">
                  <Link href={role ? `/partners?role=${role}` : "/partners"}
                        style={{ color: !category ? "var(--brand)" : "inherit" }}>
                    {c("all")}
                  </Link>
                  {filterCats.map((c) => (
                    <span key={c.id}>
                      {" · "}
                      <Link href={`/partners?${role ? `role=${role}&` : ""}category=${c.id}`}
                            style={{ color: category === c.id ? "var(--brand)" : "inherit" }}>
                        {c.name}
                      </Link>
                    </span>
                  ))}
                  {uncategorised > 0 && (
                    <>
                      {" · "}
                      <Link href={`/partners?${role ? `role=${role}&` : ""}category=none`}
                            style={{ color: category === "none" ? "var(--brand)" : "inherit" }}>
                        {t("notCategorisedN", { n: uncategorised })}
                      </Link>
                    </>
                  )}
                </span>
              )}
              <span className="page-sub">{t("records", { n: partners.length })}</span>
              <Link href="/partners/new" className="btn">{t("newPartner")}</Link>
            </span>
          </div>
          <DataTable
            rows={rows}
            emptyLabel={t("noPartners")}
            searchPlaceholder={t("searchPartners")}
            defaultSort={{ key: "code", dir: "asc" }}
            tableClassName="dt-compact"
            storageKey={`partners:${role ?? "all"}`}
            defaultHidden={role === "customer" ? ["price_level", "outstanding"] : []}
            columns={[
              { key: "code", label: c("code"), sortable: true },
              { key: "name", label: c("name"), sortable: true },
              { key: "company_name", label: t("companyName"), sortable: true },
              ...(role !== "supplier" ? [{ key: "member", label: t("memberCard"), sortable: true }] : []),
              ...(!role ? [{ key: "role", label: t("role"), sortable: true }] : []),
              { key: "region", label: t("region"), sortable: true },
              { key: "township", label: t("township"), sortable: true },
              { key: "price_level", label: t("priceLevel"), sortable: true },
              { key: "category", label: role === "supplier" ? t("supplierCategory") : t("customerCategory"), sortable: true },
              { key: "payment_terms_days", label: t("terms"), sortable: true, align: "r" },
              { key: "outstanding", label: t("outstanding"), sortable: true, align: "r" },
              { key: "credit_limit", label: t("creditLimit"), sortable: true, align: "r" },
              { key: "available", label: t("leftToSpend"), sortable: true, align: "r" },
              { key: "is_active", label: c("status"), sortable: true },
              { key: "actions", label: "" },
            ]}
          />
        </div>
      </section>
    </>
  );
}
