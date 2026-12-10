"use client";

import { useTranslations } from "next-intl";

/**
 * When a page or an action fails. A production build hides the message from
 * the browser, so a refusal that matters says so through its digest: a shop
 * the provider has set to read-only (lib/auth.ts requirePermission) is told
 * that plainly, not shown a bare "Application error".
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("error");
  const readOnly = error.digest === "SHOP_READ_ONLY";
  return (
    <div className="card" role="alert" style={{ maxWidth: 640 }}>
      <div className="card-head"><h2>{readOnly ? t("readOnlyTitle") : t("title")}</h2></div>
      <div className="card-body">
        <p className="page-sub">
          {readOnly
            ? t("readOnlyText")
            : t("text")}
        </p>
        {!readOnly && error.digest && <p className="m" style={{ marginTop: "0.75rem" }}>{t("reference", { digest: error.digest })}</p>}
        <div style={{ display: "flex", gap: 8, marginTop: "1rem" }}>
          <button type="button" className="btn" onClick={() => (readOnly ? history.back() : reset())}>{readOnly ? t("goBack") : t("tryAgain")}</button>
          {!readOnly && process.env.NEXT_PUBLIC_STATUS_URL && (
            <a className="btn ghost" href={process.env.NEXT_PUBLIC_STATUS_URL} target="_blank" rel="noopener noreferrer">{t("statusPage")}</a>
          )}
        </div>
      </div>
    </div>
  );
}
