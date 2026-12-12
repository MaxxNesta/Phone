"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { FileSpreadsheet } from "lucide-react";
import { salesExportIds, salesExportBatch, type ExportInvoice } from "@/lib/sales-invoice-export";
import { purchaseExportIds, purchaseExportBatch } from "@/lib/purchase-invoice-export";
import { notify } from "@/components/toast";
import { todayLocal } from "@/lib/format";
import { invoiceWorkbook } from "@/lib/invoice-export-workbook";
import { useTranslations } from "next-intl";

const BATCH = 50;

type Kind = "sales" | "purchase";
const SOURCE = {
  sales: { ids: salesExportIds, batch: salesExportBatch },
  purchase: { ids: purchaseExportIds, batch: purchaseExportBatch },
};

/**
 * Sales Report [Each Invoice]: every invoice the list is showing (its search,
 * channel, dates, status and customer), each as a block with its lines, its
 * IMEIs or serials under each line, and its money below. Progress shows while
 * the details come in; a popup says when the file is ready.
 */
export function SalesInvoiceExport() { return <InvoiceExport kind="sales" />; }

/** Purchase Report [Each Invoice]: the same, for the bills the purchase list is showing (2026-11-25). */
export function PurchaseInvoiceExport() { return <InvoiceExport kind="purchase" />; }

function InvoiceExport({ kind }: { kind: Kind }) {
  const t = useTranslations("salesInvoiceExport");
  const sp = useSearchParams();
  const [progress, setProgress] = useState<{ done: number; total: number; stage: string } | null>(null);

  async function run() {
    try {
      setProgress({ done: 0, total: 0, stage: t("finding") });
      const params = Object.fromEntries([...sp.entries()].filter(([k]) => !["page", "size", "sort", "dir"].includes(k)));
      const ids = await SOURCE[kind].ids(params);
      if (ids.length === 0) { notify("info", t("none")); return; }
      const all: ExportInvoice[] = [];
      for (let i = 0; i < ids.length; i += BATCH) {
        setProgress({ done: i, total: ids.length, stage: t("reading") });
        all.push(...await SOURCE[kind].batch(ids.slice(i, i + BATCH)));
      }
      setProgress({ done: ids.length, total: ids.length, stage: t("building") });
      await buildWorkbook(all, params, kind);
      notify("success", t("exported", { n: all.length }), t("ready"));
    } catch (e) {
      notify("error", e instanceof Error ? e.message : String(e), t("failed"));
    } finally {
      setProgress(null);
    }
  }

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <>
      <button type="button" className="dt-tool" onClick={run} disabled={!!progress}>
        <FileSpreadsheet size={15} aria-hidden="true" /> {progress ? t("exporting") : t("exportDetails")}
      </button>
      {progress && (
        <div className="sie-progress" role="status" aria-live="polite">
          <div className="pimp-progress">
            <div className="pimp-progress-t">
              <strong>{progress.stage}{progress.total ? t("progress", { done: Math.min(progress.done + BATCH, progress.total), total: progress.total }) : ""}</strong>
              <span className="pimp-progress-n">{progress.total ? `${pct}%` : ""}</span>
            </div>
            <div className={`pimp-progress-track${progress.total ? "" : " indeterminate"}`}><span style={{ width: `${pct}%` }} /></div>
          </div>
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------- workbook -- */

async function buildWorkbook(invoices: ExportInvoice[], params: Record<string, string>, kind: Kind) {
  const buf = await invoiceWorkbook(invoices, params, kind);
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${kind}-each-invoice-${todayLocal()}.xlsx`; a.click();
  URL.revokeObjectURL(url);
}
