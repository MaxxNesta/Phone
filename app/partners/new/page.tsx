import { getCompany } from "@/lib/queries";
import { CreditFields } from "@/components/credit-fields";
import { createPartner } from "@/lib/actions";
import { SimpleForm } from "@/components/simple-form";
import { HelpHint } from "@/components/help-hint";
import { PlacePicker } from "@/components/place-picker";
import { sql } from "@/lib/db";
import { getTranslations } from "next-intl/server";
import { hundiOn } from "@/lib/features";
import { hasModule } from "@/lib/plans";
import { can, requireUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";

export default async function NewPartner({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  // From the Hundi agents page: the new partner is an agent, not a customer.
  const role = (await searchParams).role;
  const hundi = role === "hundi";
  const supplier = role === "supplier";
  const courier = role === "courier";
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  const t = await getTranslations("partners");
  const c = await getTranslations("common");
  const it = await getTranslations("items");
  const f = await getTranslations("itemForm");
  if (!co) return <div className="empty">{c("noCompany")}</div>;
  const user = await requireUser();
  const books = can(user, "accounting.view") && hasModule(co, "accounting");

  if (role === "non-trade") {
    /* Someone owed money either way outside buying and selling (0290): who
       they are and how to reach them. No credit, prices, groups or place. */
    if (!can(user, "accounting.view")) redirect("/partners?role=customer&denied=accounting.view");
    return (
      <>
        <div className="page-head">
          <h1>{t("newNonTrade")}</h1>
          <HelpHint>{t("nonTradeHelp")}</HelpHint>
        </div>
        <SimpleForm action={createPartner} submitLabel={t("save")}>
          <input type="hidden" name="role" value="non-trade" />
          <input type="hidden" name="is_non_trade" value="on" />
          <div className="card">
            <div className="card-head"><h2>{t("identity")}</h2></div>
            <div className="card-body">
              <div className="row">
                <div className="field">
                  <label htmlFor="code">{c("code")}</label>
                  <input id="code" name="code" type="text" placeholder="N-001" required />
                  <span className="hint">{t("codeHint")}</span>
                </div>
                <div className="field">
                  <label htmlFor="name">{c("name")}</label>
                  <input id="name" name="name" type="text" placeholder={t("nonTradeNameExample")} required />
                </div>
                <div className="field">
                  <label htmlFor="name_my">{f("nameBurmese")}</label>
                  <input id="name_my" name="name_my" type="text" placeholder="မြန်မာလို အမည်" />
                </div>
                <div className="field">
                  <label htmlFor="phone">{t("phone")}</label>
                  <input id="phone" name="phone" type="text" placeholder="09-..." />
                </div>
                <div className="field">
                  <label htmlFor="address">{t("address")}</label>
                  <input id="address" name="address" type="text" />
                </div>
                <div className="field">
                  <label htmlFor="notes">{t("notes")}</label>
                  <input id="notes" name="notes" type="text" />
                </div>
              </div>
            </div>
          </div>
        </SimpleForm>
      </>
    );
  }

  const currencies = await sql`select code, name from currency order by code`;
  const levels = (await sql`
    select id, name from price_level where company_id = ${co.id} and branch_id is null order by id = fn_default_price_level(${co.id}) desc, sort_order`
  ) as unknown as { id: string; name: string }[];
  const allCats = (await sql`
    select id, name, kind from partner_category
     where company_id = ${co.id} and is_active order by sort_order, name`
  ) as unknown as { id: string; name: string; kind: string }[];
  const cats = allCats.filter((c) => c.kind === "CUSTOMER");
  const supplierCats = allCats.filter((c) => c.kind === "SUPPLIER");

  return (
    <>
      <div className="page-head">
        <h1>{supplier ? t("newSupplier") : role === "customer" ? t("newCustomer") : t("newTitle")}</h1>
        <HelpHint>{t("newHelp")}</HelpHint>
      </div>

      <SimpleForm action={createPartner} submitLabel={t("save")}>
        {/* Saving returns to the list this was opened from. */}
        {role && <input type="hidden" name="role" value={role} />}
        <div className="card">
          <div className="card-head"><h2>{t("identity")}</h2></div>
          <div className="card-body">
            <div className="row">
              <div className="field">
                <label htmlFor="code">{c("code")}</label>
                <input id="code" name="code" type="text" placeholder={supplier ? "S-005" : "C-005"} required />
                <span className="hint">{t("codeHint")}</span>
              </div>
              <div className="field">
                <label htmlFor="name">{c("name")}</label>
                <input id="name" name="name" type="text" placeholder="Golden Land Superstore" required />
              </div>
              <div className="field">
                <label htmlFor="name_my">{f("nameBurmese")}</label>
                <input id="name_my" name="name_my" type="text" placeholder="မြန်မာလို အမည်" />
                <span className="hint">{t("unicodeOnly")}</span>
              </div>
              <div className="field">
                <label htmlFor="company_name">{t("registeredCompany")}</label>
                <input id="company_name" name="company_name" type="text" />
              </div>
              <div className="field">
                <label htmlFor="member_card_id">{t("memberCard")}</label>
                <input id="member_card_id" name="member_card_id" type="text" />
              </div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h2>{t("role")}</h2></div>
          <div className="card-body">
            <div className="row">
              <label className="check" htmlFor="is_customer">
                <input id="is_customer" name="is_customer" type="checkbox" defaultChecked={!hundi && !supplier && !courier} />
                {t("isCustomer")}
              </label>
              <label className="check" htmlFor="is_supplier">
                <input id="is_supplier" name="is_supplier" type="checkbox" defaultChecked={supplier} />
                {t("isSupplier")}
              </label>
              <label className="check" htmlFor="is_courier">
                <input id="is_courier" name="is_courier" type="checkbox" defaultChecked={courier} />
                {t("isCourier")}
              </label>
              {hundiOn(co) && (
                <label className="check" htmlFor="is_hundi">
                  <input id="is_hundi" name="is_hundi" type="checkbox" defaultChecked={hundi} />
                  {t("isHundi")}
                </label>
              )}
        <div className="field cod-fee">
          <label htmlFor="cod_fee_mode">{t("codFeeMode")}</label>
          <select id="cod_fee_mode" name="cod_fee_mode" defaultValue={"DEDUCTED"}>
            <option value="DEDUCTED">{t("codFeeDeducted")}</option>
            <option value="BILLED">{t("codFeeBilled")}</option>
          </select>
        </div>
            </div>
            {/* Never ticked beside a trade role (0291), so it has a form of its own. */}
            {books && <p className="hint">{t("nonTradeInstead")} <Link href="/partners/new?role=non-trade" style={{ color: "var(--link)" }}>{t("newNonTrade")}</Link></p>}
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h2>{t("termsContact")}</h2></div>
          <div className="card-body">
            <div className="row">
              <div className="field">
                <label htmlFor="currency">{t("currency")}</label>
                <input id="currency" name="currency" list="currency-codes" maxLength={3}
                  placeholder="MMK" style={{ textTransform: "uppercase" }} />
                <datalist id="currency-codes">
                  {currencies.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </datalist>
                <span className="hint">{t("currencyHint")}</span>
              </div>
              <div className="field">
                <label htmlFor="price_level_id">{t("priceLevel")}</label>
                <select id="price_level_id" name="price_level_id" defaultValue={levels[0]?.id ?? ""}>
                  {levels.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
                <span className="hint">{t("priceLevelHint")}</span>
              </div>
              {can(user, "discount.unlimited") && !supplier && !courier && !hundi && (
                <div className="field">
                  <input type="hidden" name="at_cost_asked" value="1" />
                  <label className="check" htmlFor="at_cost">
                    <input id="at_cost" name="at_cost" type="checkbox" />
                    {t("atCost")}
                  </label>
                  <span className="hint">{t("atCostHint")}</span>
                </div>
              )}
              {/* What kind of shop, for reporting. Deliberately next to the
                  price level and deliberately not doing its job: the level
                  decides what they pay, the category only says what they
                  are. */}
              <div className="field">
                <label htmlFor="category_id">{t("customerCategory")}</label>
                <select id="category_id" name="category_id" defaultValue="">
                  <option value="">Not categorised</option>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <span className="hint">
                  {cats.length === 0
                    ? t("noCustomerCats")
                    : t("customerCatHint")}
                </span>
              </div>
              {/* The other axis. A company we both sell to and buy from is
                  two different things to us, so it is filed twice. */}
              <div className="field">
                <label htmlFor="supplier_category_id">{t("supplierCategory")}</label>
                <select id="supplier_category_id" name="supplier_category_id" defaultValue="">
                  <option value="">Not categorised</option>
                  {supplierCats.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <span className="hint">
                  {supplierCats.length === 0
                    ? t("noSupplierCats")
                    : t("supplierCatHint")}
                </span>
              </div>
              <CreditFields defaultLimit={null} defaultTerms={30} limitHint={t("creditLimitHint")} />
              {/* Where the customer is, from MIMU's township list (2026-11-27):
                  the region and city follow from the township. A customer
                  must answer, "Not sure yet" included. */}
              <div className="field">
                <label>{t("township")}</label>
                <PlacePicker value={null} label={t("township")} />
              </div>
              <div className="field">
                <label htmlFor="phone">{t("phone")}</label>
                <input id="phone" name="phone" type="text" placeholder="09-..." />
              </div>
            </div>
            <div className="field" style={{ marginTop: "1rem" }}>
              <label htmlFor="address">{t("address")}</label>
              <input id="address" name="address" type="text" />
            </div>
          </div>
        </div>
      </SimpleForm>
    </>
  );
}
