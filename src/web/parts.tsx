import { can, type Branch, formatDecimal, type Me } from "karobar-core/shared";
import { api, Select, useLang, useLoad, useMoney, useSettings, useToast, useWhen } from "karobar-core/ui";
import { useEffect, useState } from "react";
import { type Invoice, type InvoiceSummary, invoiceState, type Listed, quoteCode, quoteState, type QuoteSummary } from "../shared.ts";

/** A plain date has no time zone, so it is shown exactly as it was typed. */
const plain = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });
export const day = (date: string) => plain.format(new Date(date));
export const Day = ({ value }: { value: string }) => <bdi dir="ltr" className="num">{day(value)}</bdi>;
const months = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
export const Month = ({ value }: { value: string }) => <bdi dir="ltr">{months.format(new Date(value))}</bdi>;
/** The shop's day of a moment, which near midnight is not the day in London. */
export function DayOf({ at }: { at: string }) {
  const { timezone } = useSettings().settings;
  return <Day value={new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(at))} />;
}
export const Code = ({ children }: { children: string }) => <bdi dir="ltr" className="num">{children}</bdi>;

const looks: Record<string, string> = { paid: "paid", accepted: "paid", overdue: "", expired: "", declined: "", draft: "plain-tag", credited: "plain-tag" };
function State({ state }: { state: string }) {
  const { t } = useLang();
  return <span className={`tag ${looks[state] ?? "wait"}`}>{t(state)}</span>;
}
export const QuoteTag = ({ quote }: { quote: QuoteSummary }) => <State state={quoteState(quote, useWhen().today())} />;
export const InvoiceTag = ({ invoice }: { invoice: InvoiceSummary }) => <State state={invoiceState(invoice, useWhen().today())} />;

const useBranches = () => useLoad<Branch[]>("/branches").data ?? [];
/** Says which branch something belongs to, for an owner who sees more than one. */
export function Elsewhere({ me, of }: { me: Me; of: { branchId: string; branchName: string } }) {
  return of.branchId === me.branchId ? null : <span className="tag plain-tag"><bdi>{of.branchName}</bdi></span>;
}
/** A drop-down of branches for someone who may see them all, once there is more than one. */
export function BranchChoice({ me, value, onChange }: { me: Me; value: string; onChange: (id: string) => void }) {
  const { t } = useLang();
  const branches = useBranches();
  if (!can(me, "branches.all") || branches.length < 2) return null;
  return <Select label={t("Branch")} value={value} onChange={(e) => onChange(e.target.value)} options={[["", t("All branches")], ...branches.map((b) => [b.id, b.name] as const)]} />;
}

/** Opening the app writes the drafts of repeating invoices that have come due. True once that is done, or can't be. */
export function useRepeats(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => { void api("POST", "/repeats/run").catch(() => {}).then(() => setReady(true)); }, []);
  return ready;
}

/** Says so when a list was cut, instead of letting the rest go missing. */
export function Cut({ rows, count }: Listed<unknown>) {
  const { t } = useLang();
  return rows.length < count ? <p>{t("Showing {n} of {all}. Type to find the rest.", { n: rows.length, all: count })}</p> : null;
}

/** Leaves out what was loaded for other choices than the ones on screen, so new dates never stand over old figures. */
export const onlyFresh = <T,>(from: ReturnType<typeof useLoad<T>>) => (from.fresh ? from : { ...from, data: undefined });

/** Prints what is true now, not what this screen loaded a while ago. */
export function usePrint() {
  const { t } = useLang();
  const toast = useToast();
  return async (path: string, reload: () => Promise<void>) => {
    try {
      await api("GET", path); // reload() keeps an error to itself, and an old page must not be printed.
      await reload();
      setTimeout(() => window.print()); // once the new page is on the screen
    } catch (e) { toast(t((e as Error).message)); }
  };
}

/** Puts text on the clipboard. The browser's own way is missing when the app is served over plain http, so there is an older one behind it. */
async function copyText(text: Promise<string>): Promise<void> {
  // Safari allows this only straight after the tap, so it gets the promise and not the text.
  try { return await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((s) => new Blob([s], { type: "text/plain" })) })]); } catch { /* fall through to the older way */ }
  const box = Object.assign(document.createElement("textarea"), { value: await text });
  document.body.append(box);
  box.select();
  const copied = document.execCommand("copy");
  box.remove();
  if (!copied) throw new Error("This browser did not allow copying");
}

/** Copies a short message about a quote or an invoice as it is now, to paste into WhatsApp or an SMS. */
export function useMessage() {
  const { t } = useLang();
  const { shopName: shop } = useSettings().settings;
  const money = useMoney();
  const toast = useToast();
  const today = useWhen().today();
  const copy = (text: Promise<string>) => copyText(text).then(() => toast(t("Message copied. Paste it into WhatsApp or an SMS.")), (e: Error) => toast(t(e.message)));
  return {
    quote: (id: string) => copy(api<QuoteSummary>("GET", `/quotes/${id}`).then((q) => t("Assalam o alaikum {name}. Our quote {number} is for {amount} and holds until {date}. {shop}",
      { name: q.customerName, number: quoteCode(q.number), amount: money(q.total), date: day(q.validUntil), shop }))),
    invoice: (id: string) => copy(api<Invoice>("GET", `/invoices/${id}`).then((i) => {
      const { currency, shopName } = i.seller;
      const values = { name: i.customerName, number: i.code!, amount: `${currency === "PKR" ? "Rs" : currency} ${formatDecimal(i.due, 2)}`, date: day(i.dueOn!), shop: shopName };
      const state = invoiceState(i, today);
      return state === "overdue" ? t("Assalam o alaikum {name}. {amount} on invoice {number} was due on {date}. Please pay it, or tell us if you already have. {shop}", values)
        : state === "part" ? t("Assalam o alaikum {name}. Thank you for your payment. {amount} is left on invoice {number}, due on {date}. {shop}", values)
        : i.due === 0 ? t("Assalam o alaikum {name}. Nothing is left to pay on invoice {number}. Thank you. {shop}", values)
        : t("Assalam o alaikum {name}. Invoice {number} is for {amount}, due on {date}. {shop}", values);
    })),
  };
}
