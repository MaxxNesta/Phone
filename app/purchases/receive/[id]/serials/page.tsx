import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { shortDate } from "@/lib/format";
import { ReceiptSerialsForm, type SerialLine } from "@/components/receipt-serials-form";

/**
 * Add serials (2026-11-29): units of a product whose serial is optional that
 * came in without one. The receipt, its bill and the stock value stay as they
 * are; each serial is attached to a unit still on the shelf from this receipt.
 */
export default async function AddReceiptSerials({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("inventory.manage");
  const { id } = await params;
  const [gr] = await sql`
    select d.id, d.doc_no, d.doc_date, bp.name as partner_name, l.name as location_name
      from document d
      left join business_partner bp on bp.id = d.partner_id
      left join location l on l.id = d.location_id
     where d.id = ${id} and d.company_id = ${user.companyId}
       and d.doc_type = 'GOODS_RECEIPT' and d.status = 'POSTED' and d.reverses_document_id is null`;
  if (!gr) notFound();

  // Per line: units of its lots still on the shelf, less the serials already standing on them.
  const rows = await sql`
    select dl.id, i.code, i.name,
           coalesce(sum(o.qty_remaining), 0)::float as remaining,
           coalesce((select count(*) from v_stock_serial_available a
                      join stock_lot lot on lot.id = a.stock_lot_id
                      join stock_movement sm2 on sm2.id = lot.stock_movement_id
                     where sm2.document_line_id = dl.id), 0)::int as serialised,
           coalesce((select array_agg(s.serial_no order by s.serial_no) from stock_serial s
                      join stock_movement sm3 on sm3.id = s.stock_movement_id
                     where sm3.document_line_id = dl.id), '{}') as existing
      from document_line dl
      join item i on i.id = dl.item_id and i.identity = 'OPTIONAL'
      left join stock_movement sm on sm.document_line_id = dl.id and sm.qty > 0
      left join stock_lot lot on lot.stock_movement_id = sm.id
      left join v_stock_lot_open o on o.lot_id = lot.id
     where dl.document_id = ${gr.id}
     group by dl.id, dl.line_no, i.code, i.name
     order by dl.line_no`;
  const lines: SerialLine[] = rows.map((r: any) => ({
    lineId: r.id, itemCode: r.code, itemName: r.name, existing: r.existing as string[],
    room: Math.max(0, Math.floor(Number(r.remaining)) - Number(r.serialised)),
  })).filter((l) => l.room > 0);

  return (
    <>
      <div className="page-head hero">
        <Link href={`/documents/${gr.id}`} className="btn ghost tiny" style={{ marginBottom: "var(--s2)" }}>
          <ArrowLeft size={13} aria-hidden="true" /> {gr.doc_no}
        </Link>
        <h1>Add serials</h1>
        <p className="page-sub">
          Units received on {gr.doc_no}{gr.partner_name ? ` from ${gr.partner_name}` : ""} on {shortDate(gr.doc_date)}
          {gr.location_name ? `, at ${gr.location_name}` : ""} without a serial. The receipt, its bill and the stock value stay
          exactly as they are — each serial is attached to a unit still on the shelf.
        </p>
      </div>
      {lines.length === 0
        ? <div className="card"><div className="card-body page-sub">Every unit from this receipt still on the shelf already has a serial, or none of its products takes one.</div></div>
        : <ReceiptSerialsForm receiptId={gr.id} lines={lines} />}
    </>
  );
}
