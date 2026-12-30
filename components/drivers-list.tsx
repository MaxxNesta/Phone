import { getTranslations } from "next-intl/server";
import { getCompany, getDrivers } from "@/lib/queries";
import { sql } from "@/lib/db";
import { createCourier, createDriver, setCourierActive, setDriverActive, updateCourier, updateDriver } from "@/lib/actions";
import { FleetRow, type FleetField } from "@/components/fleet-row";
import { CourierFields } from "@/components/courier-fields";
import { SimpleForm } from "@/components/simple-form";
import { DataTable, type DataRow } from "@/components/data-table";

type Rec = Parameters<typeof FleetRow>[0]["record"];

const rowWords = async () => {
  const t = await getTranslations("drivers");
  return { edit: t("edit"), save: t("save"), saving: t("saving"), cancel: t("cancel"), retire: t("retire"), bringBack: t("bringBack"), active: t("active"), retired: t("retired") };
};

/** The drivers, added and edited in place: one list for Delivery and for Trips & map, which adds each driver's trips and phone. */
export async function DriversList({ back, trips = false, canEdit }: { back: string; trips?: boolean; canEdit: boolean }) {
  const [company, t, words] = await Promise.all([getCompany(), getTranslations("drivers"), rowWords()]);
  if (!company) return null;
  const fields: FleetField[] = [
    { name: "name", label: t("name"), required: true }, { name: "name_my", label: t("nameMy") },
    { name: "phone", label: t("phone"), placeholder: "09-…" }, { name: "licence_no", label: t("licence") },
  ];
  const drivers = (await getDrivers(company.id)) as unknown as Rec[];
  const rows: DataRow[] = drivers.map((d) => ({
    key: d.id,
    searchText: [d.code, d.name, d.name_my, d.phone].filter(Boolean).map(String).join(" "),
    sort: { code: d.code, name: String(d.name ?? ""), name_my: String(d.name_my ?? ""), phone: String(d.phone ?? ""), licence_no: String(d.licence_no ?? ""), trips: Number(d.trips), is_active: d.is_active ? 1 : 0 },
    node: <FleetRow person record={d} fields={fields} words={words} trips={trips} canEdit={canEdit} href={trips ? `/logistics/drivers/${d.id}` : undefined} updateAction={updateDriver} setActiveAction={setDriverActive} />,
  }));
  const input = (name: string, label: string, placeholder?: string, required?: boolean) => (
    <div className="field"><label htmlFor={name}>{label}</label><input id={name} name={name} type="text" placeholder={placeholder} required={required} /></div>
  );
  return (
    <>
      {canEdit && <div id="add" className="erp-addform">
        <SimpleForm action={createDriver} submitLabel={t("add")}>
          <div className="card">
            <div className="card-head"><h2>{t("new")}</h2><a href="#" className="btn ghost tiny">{t("cancel")}</a></div>
            <div className="card-body"><div className="row">
              <input type="hidden" name="back" value={back} />
              {input("code", t("code"), "DRV-01", true)}{input("name", t("name"), "U Aung", true)}{input("name_my", t("nameMy"), "မြန်မာလို အမည်")}
              {input("phone", t("phone"), "09-…")}{input("licence_no", t("licence"))}
            </div></div>
          </div>
        </SimpleForm>
      </div>}
      <section className="pl-main bal2">
        <div className="pl-head">
          <div><h2>{t("title")}</h2><p>{t("driversN", { n: drivers.length })}</p></div>
          {canEdit && <a href="#add" className="pl-export">{t("add")}</a>}
        </div>
        <DataTable tableClassName="pl-table" rows={rows} emptyLabel={t("none")} searchPlaceholder={t("search")} defaultSort={{ key: "name", dir: "asc" }}
          columns={[
            { key: "name", label: t("driver"), sortable: true }, { key: "name_my", label: t("nameMy") },
            { key: "phone", label: t("phone"), sortable: true }, { key: "licence_no", label: t("licence") },
            ...(trips ? [{ key: "trips", label: t("trips"), sortable: true, align: "r" as const }] : []),
            { key: "is_active", label: t("status"), sortable: true }, ...(canEdit ? [{ key: "actions", label: "" }] : []),
          ]} />
      </section>
    </>
  );
}

/** Courier companies. Each is a partner underneath (it bills us and holds our cash); nobody has to go there to add one. */
export async function CouriersList() {
  const [company, t, p, words] = await Promise.all([getCompany(), getTranslations("drivers"), getTranslations("partners"), rowWords()]);
  if (!company) return null;
  const fee = [{ value: "DEDUCTED", label: p("codFeeDeducted") }, { value: "BILLED", label: p("codFeeBilled") }];
  const [couriers, suppliers] = await Promise.all([
    sql`select id, code, name, phone, cod_fee_mode, is_active from business_partner where company_id = ${company.id} and is_courier order by code` as unknown as Promise<Rec[]>,
    sql`select id, code, name from business_partner where company_id = ${company.id} and is_supplier and is_active and not is_courier order by name` as unknown as Promise<{ id: string; code: string; name: string }[]>,
  ]);
  const fields: FleetField[] = [{ name: "name", label: t("name"), required: true }, { name: "phone", label: t("phone"), placeholder: "09-…" },
    { name: "cod_fee_mode", label: t("fee"), options: fee }];
  const rows: DataRow[] = couriers.map((c) => ({
    key: c.id,
    searchText: [c.code, c.name, c.phone].filter(Boolean).map(String).join(" "),
    sort: { code: c.code, name: String(c.name ?? ""), phone: String(c.phone ?? ""), cod_fee_mode: String(c.cod_fee_mode ?? ""), is_active: c.is_active ? 1 : 0 },
    node: <FleetRow person record={c} fields={fields} words={words} trips={false} href={`/partners/${c.id}`} updateAction={updateCourier} setActiveAction={setCourierActive} />,
  }));
  return (
    <>
      <div id="add-courier" className="erp-addform">
        <SimpleForm action={createCourier} submitLabel={t("addCourier")}>
          <div className="card">
            <div className="card-head"><h2>{t("newCourier")}</h2><a href="#" className="btn ghost tiny">{t("cancel")}</a></div>
            <div className="card-body"><CourierFields suppliers={suppliers} fee={fee} /></div>
          </div>
        </SimpleForm>
      </div>
      <section className="pl-main bal2">
        <div className="pl-head">
          <div><h2>{t("couriers")}</h2><p>{t("couriersN", { n: couriers.length })}</p></div>
          <a href="#add-courier" className="pl-export">{t("addCourier")}</a>
        </div>
        <DataTable tableClassName="pl-table" rows={rows} emptyLabel={t("noCouriers")} searchPlaceholder={t("searchCouriers")} defaultSort={{ key: "name", dir: "asc" }}
          columns={[
            { key: "name", label: t("courier"), sortable: true }, { key: "phone", label: t("phone"), sortable: true },
            { key: "cod_fee_mode", label: t("fee"), sortable: true }, { key: "is_active", label: t("status"), sortable: true }, { key: "actions", label: "" },
          ]} />
      </section>
    </>
  );
}
