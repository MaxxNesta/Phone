"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { tillUnsent } from "@/lib/till-store";

/**
 * Sign out, unless this cashier still has till sales on this computer that
 * the server has not got: they are sent under their name, so they would wait
 * for their next sign-in here (offline till, owner 2026-12-15).
 */
export function SignOutButton({ userId }: { userId: string }) {
  const t = useTranslations("shell");
  const [unsent, setUnsent] = useState(0);
  return (
    <>
      <button type="button" className="linkish" onClick={async (e) => {
        const form = e.currentTarget.form;
        const n = await tillUnsent(userId);
        setUnsent(n);
        if (!n) form?.requestSubmit();
      }}>{t("signOut")}</button>
      {unsent > 0 && <span className="rs-warn signout-wait" role="alert">{t("signOutWaiting", { n: unsent })}</span>}
    </>
  );
}
