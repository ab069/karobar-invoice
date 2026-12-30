import { can, formatDecimal, type Me, parseDecimal } from "karobar-core/shared";
import { api, ApiError, Dialog, Field, Form, Loaded, Money, newId, PaidBy, readMoney, useLang, useLoad, useMoney, useToast, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import { type Account, type InvoiceSummary, settle } from "../shared.ts";
import { Code } from "./parts.tsx";

const ways = ["bank", "cash", "card", "wallet"];

/** Takes money for one invoice, or for a whole account, and shows beforehand which invoices it will pay. */
export function PayDialog({ customerId, invoice, onClose }: { customerId: string; invoice?: Pick<InvoiceSummary, "id" | "code"> | undefined; onClose: () => void }) {
  const { t } = useLang();
  const money = useMoney();
  const toast = useToast();
  const account = useLoad<Account>(`/accounts/${customerId}`);
  const id = useRef(newId());
  const [edited, setTyped] = useState<string>();
  return (
    <Dialog title={t("Take payment")} onClose={onClose}>
      <Loaded from={account}>{({ customer, charges, receipts }) => {
        const before = settle(charges, receipts);
        // What the invoice owes now, which may be less than on the screen this was opened from.
        const owed = invoice ? before.charges.find((c) => c.id === invoice.id)?.due ?? 0 : customer.balance;
        const typed = edited ?? (invoice && owed > 0 ? formatDecimal(owed, 2) : "");
        const amount = parseDecimal(typed, 2) ?? 0;
        const after = settle(charges, [...receipts, { amount, invoiceId: invoice?.id ?? null }]);
        const paying = after.charges.map((c, i) => ({ ...c, by: c.paid - before.charges[i]!.paid })).filter((c) => c.by > 0);
        return <>
          <p className="due"><span>{invoice ? <Code>{invoice.code!}</Code> : <bdi>{customer.name}</bdi>}</span> <Money value={Math.max(0, owed)} /></p>
          <Form submit={t("Save")} onSubmit={async (data) => {
            const paid = readMoney(data, "amount");
            if (paid === 0) throw new Error("Enter an amount like 1250 or 1250.50");
            try {
              await api("POST", invoice ? `/invoices/${invoice.id}/payments` : `/accounts/${customerId}/payments`, { id: id.current, method: data.get("method"), amount: paid, note: data.get("note"), expected: owed });
            } catch (e) {
              if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
              await account.reload();
              throw e;
            }
            toast(t("Saved {amount}", { amount: money(paid) }));
            onClose();
          }}>
            <Field label={t("Amount received")} name="amount" inputMode="decimal" required autoFocus dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} />
            {amount > 0 && <div aria-live="polite"><h3 className="label">{t("This pays")}</h3><dl className="ledger facts">
              {paying.map((c) => (
                <div key={c.id}><dt>{c.code ? <Code>{c.code}</Code> : t(c.kind === "other" ? "Earlier balance" : "An invoice of another branch")}
                  <small>{c.due === 0 ? t("Paid in full") : t("{amount} still to pay", { amount: money(c.due) })}</small></dt><dd><Money value={c.by} /></dd></div>
              ))}
              {after.advance > before.advance && <div><dt>{t("Kept as an advance")}<small>{t("Pays their next invoice by itself.")}</small></dt><dd><Money value={after.advance - before.advance} /></dd></div>}
            </dl></div>}
            <PaidBy methods={ways} />
            <Field label={t("Slip or cheque number (optional)")} name="note" maxLength={200} />
          </Form>
        </>;
      }}</Loaded>
    </Dialog>
  );
}

/** Puts a balance right, or hands an advance back. Managers only. */
export function CorrectDialog({ customerId, balance, me, onClose }: { customerId: string; balance: number; me: Me; onClose: () => void }) {
  const { t } = useLang();
  const money = useMoney();
  const toast = useToast();
  const id = useRef(newId());
  const today = useWhen().today();
  const [way, setWay] = useState("less");
  const choices = [["less", t("They owe less")], ["more", t("They owe more")], ...(balance < 0 ? [["back", t("Pay back their advance")]] : [])] as const;
  if (!can(me, "customers.manage")) return null;
  return (
    <Dialog title={t("Correct balance")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const amount = readMoney(data, "amount");
        if (amount === 0) throw new Error("Enter an amount like 1250 or 1250.50");
        try {
          if (way === "more") await api("POST", `/accounts/${customerId}/owed`, { id: id.current, amount, note: data.get("note"), since: data.get("since") });
          else await api("POST", `/customers/${customerId}/payments`, { id: id.current, method: way === "back" ? data.get("method") : "adjust", amount: way === "less" ? amount : -amount, note: data.get("note") });
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          throw e;
        }
        toast(t("Saved {amount}", { amount: money(amount) }));
        onClose();
      }}>
        <fieldset className="choices">{choices.map(([v, label]) => <label key={v}><input type="radio" name="way" checked={way === v} onChange={() => setWay(v!)} />{label}</label>)}</fieldset>
        <Field label={t("Amount")} name="amount" inputMode="decimal" required autoFocus dir="ltr" />
        {way === "more" && <Field label={t("Owed since")} name="since" type="date" max={today} required hint={t("This decides how late it is, and what a payment pays first.")} />}
        {way === "back" && <PaidBy methods={ways} />}
        <Field label={t("Reason")} name="note" required maxLength={200} hint={way === "more" ? t("Use this for what they owed before you started here.") : undefined} />
      </Form>
    </Dialog>
  );
}
