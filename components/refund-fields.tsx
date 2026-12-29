"use client";

import { Banknote, CircleEllipsis, CreditCard, Landmark, QrCode, Smartphone } from "lucide-react";
import type { Channel, ChannelKind } from "@/lib/payment-channels";
import { useTranslations } from "next-intl";
import { MoneyInput } from "./money-input";

const ICON: Record<ChannelKind, typeof Banknote> = {
  CASH: Banknote, BANK: Landmark, WALLET: Smartphone, QR: QrCode, CARD: CreditCard, OTHER: CircleEllipsis,
};

export type RefundState = { channelId: string; amount: string; reference: string;
  /** Bank only: which of the bank accounts the money leaves from. */
  accountId?: string };

/**
 * How money goes back to a customer: one chip per payment method, the
 * account it is paid out of said in words, and the wallet's transaction ID.
 * Methods with no account at this branch are shown but cannot be chosen.
 */
export function RefundFields({ channels, value, onChange, max }: {
  channels: Channel[]; value: RefundState; onChange: (v: RefundState) => void;
  /** What can be paid back, when known. */
  max?: number | null;
}) {
  const t = useTranslations("refundFields");
  const chosen = channels.find((c) => c.id === value.channelId && c.accountId);
  const banks = chosen?.kind === "BANK" ? chosen.accounts ?? [] : [];
  const bank = banks.find((b) => b.id === value.accountId) ?? banks.find((b) => b.id === chosen?.accountId) ?? banks[0];
  const from = bank ?? (chosen ? { code: chosen.accountCode, name: chosen.accountName } : null);
  return (
    <div className="pos-stack">
      <div className="field">
        <label id="refund-method">{t("payBackBy")}</label>
        <div className="refund-methods" role="radiogroup" aria-labelledby="refund-method">
          {channels.map((c) => {
            const Icon = ICON[c.kind];
            return (
              <button type="button" key={c.id} className="paymode" data-kind={c.kind} role="radio"
                aria-checked={value.channelId === c.id} aria-pressed={value.channelId === c.id}
                disabled={!c.accountId}
                title={c.accountId ? t("paidOutOf", { account: `${c.accountCode} · ${c.accountName}` }) : t("noAccount", { name: c.name })}
                onClick={() => onChange({ ...value, channelId: c.id, reference: "" })}>
                <Icon size={16} aria-hidden="true" /> {c.name}
              </button>
            );
          })}
        </div>
        {chosen && banks.length === 0 && from && (
          <span className="refund-from">
            {t.rich("paidOutOfB", { account: `${from.code} · ${from.name}`, b: (c) => <b>{c}</b> })}
            {chosen.kind !== "CASH" && t("sendFromShop")}
          </span>
        )}
      </div>
      {banks.length > 0 && (
        <div className="field">
          <label htmlFor="refund_account">{t("fromBank")}</label>
          <select id="refund_account" value={bank?.id ?? ""}
            onChange={(e) => onChange({ ...value, accountId: e.target.value })}>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </div>
      )}
      <div className="row">
        <div className="field">
          <label htmlFor="refund_amount">{t("amount")}</label>
          <MoneyInput id="refund_amount" min={0}
            value={value.amount} onChange={(e) => onChange({ ...value, amount: e.target.value })} />
          {max != null && <span className="hint">{t("upTo", { amount: Math.round(max).toLocaleString("en-US") })}</span>}
        </div>
        {chosen && chosen.kind !== "CASH" && (
          <div className="field">
            <label htmlFor="refund_reference">
              {t("txnId")}{chosen.requiresReference ? " *" : t("optional")}
            </label>
            <input id="refund_reference" value={value.reference} maxLength={80} autoComplete="off"
              placeholder={t("fromRefund", { name: chosen.name })}
              onChange={(e) => onChange({ ...value, reference: e.target.value })} />
          </div>
        )}
      </div>
      <input type="hidden" name="refund_channel_id" value={chosen?.id ?? ""} />
      <input type="hidden" name="refund_account_id" value={banks.length ? bank?.id ?? "" : ""} />
      <input type="hidden" name="refund_amount" value={value.amount} />
      <input type="hidden" name="refund_reference" value={value.reference} />
    </div>
  );
}
