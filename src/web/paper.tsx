import { type Amounts, formatDecimal } from "karobar-core/shared";
import { Money, SettingsContext, useLang, useSettings, useWhen } from "karobar-core/ui";
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type EntryKind, type Invoice, invoiceState, priceDoc, type Quote, quoteCode, type Statement } from "../shared.ts";
import { Code, Day, day, Month } from "./parts.tsx";

/** Amounts in one column all show paisa, or none do, so their digits line up. */
function evenly(amounts: number[]) {
  const whole = amounts.every((n) => n % 100 === 0);
  return (value: number) => <bdi dir="ltr" className="num">{formatDecimal(value, 2)}{!whole && value % 100 === 0 && ".00"}</bdi>;
}

/** The page on screen, and a hidden copy that is the only thing the printer sees. `name` becomes the file name of a saved PDF. */
export function Sheet({ name, children }: { name: string; children: ReactNode }) {
  useEffect(() => {
    const before = document.title;
    document.title = name;
    return () => { document.title = before; };
  }, [name]);
  return <><div className="sheet">{children}</div>{createPortal(<div className="print-only on-paper" aria-hidden="true">{children}</div>, document.body)}</>;
}

function Letterhead({ title, code }: { title: string; code?: ReactNode }) {
  const { t } = useLang();
  const { settings } = useSettings();
  return (
    <header className="letterhead">
      <div>
        <h2><bdi>{settings.shopName}</bdi></h2>
        {settings.address && <p><bdi>{settings.address}</bdi></p>}
        {settings.phone && <p><bdi dir="ltr" className="num">{settings.phone}</bdi></p>}
        {settings.taxNo && <p>{t("Tax no.")} <bdi dir="ltr" className="num">{settings.taxNo}</bdi></p>}
      </div>
      <div className="what"><p>{title}</p>{code}</div>
    </header>
  );
}
const Party = ({ label, to }: { label: string; to: { name: string; phone: string; address: string } }) => (
  <div className="party">
    <h3>{label}</h3>
    <p className="name"><bdi>{to.name}</bdi></p>
    {to.address && <p><bdi>{to.address}</bdi></p>}
    {to.phone && <p><bdi dir="ltr" className="num">{to.phone}</bdi></p>}
  </div>
);

export function DocPaper({ doc }: { doc: Quote | Invoice }) {
  const now = useSettings();
  // An issued invoice keeps the name, tax number and currency it was issued with.
  return <SettingsContext value={"seller" in doc ? { ...now, settings: { ...now.settings, ...doc.seller } } : now}><DocPage doc={doc} /></SettingsContext>;
}
function DocPage({ doc }: { doc: Quote | Invoice }) {
  const { t } = useLang();
  const { settings } = useSettings();
  const today = useWhen().today();
  const priced: Amounts & { lines: Amounts[] } = priceDoc(doc);
  const amount = evenly([...doc.lines.map((l) => l.price), ...priced.lines.map((l) => l.subtotal), priced.discount, priced.tax, ...("due" in doc ? [doc.paid, doc.credited] : [])]);
  const taxed = doc.lines.some((l) => l.taxRate > 0);
  const quote = "quotedOn" in doc ? doc : undefined;
  const invoice = "quotedOn" in doc ? undefined : doc;
  const issued = invoice?.code ? invoice : undefined;
  return (
    <article className="paper">
      <Letterhead title={t(quote ? "Quote" : taxed && settings.taxNo ? "Tax invoice" : "Invoice")}
        code={quote ? <Code>{quoteCode(quote.number)}</Code> : issued ? <Code>{issued.code!}</Code> : <span className="tag">{t("Draft, not issued")}</span>} />
      <div className="parties">
        <Party label={t(quote ? "Quote for" : "Bill to")} to={invoice?.billTo ?? doc.customer} />
        <dl>
          {quote && <><div><dt>{t("Date")}</dt><dd><Day value={quote.quotedOn} /></dd></div><div><dt>{t("Valid until")}</dt><dd><Day value={quote.validUntil} /></dd></div></>}
          {issued && <><div><dt>{t("Date")}</dt><dd><Day value={issued.issuedOn!} /></dd></div><div><dt>{t("Due date")}</dt><dd><Day value={issued.dueOn!} /></dd></div></>}
          {invoice?.repeatOn && <div><dt>{t("For")}</dt><dd><Month value={invoice.repeatOn} /></dd></div>}
          <div className="headline"><dt>{t(quote ? "Total" : "Balance due")}</dt><dd><Money value={issued ? issued.due : priced.total} /></dd></div>
        </dl>
      </div>

      <table>
        <thead><tr>
          <th className="n">#</th><th className="desc">{t("Description")}</th><th className="end wide-only">{t("Quantity")}</th><th className="end wide-only">{t("Price")}</th>
          {taxed && <th className="end wide-only">{t("Tax")}</th>}<th className="end">{t("Amount")}</th>
        </tr></thead>
        <tbody>{doc.lines.map((l, i) => (
          <tr key={i}>
            <td className="n num">{i + 1}</td>
            <td className="desc"><bdi>{l.name}</bdi>
              <small className="narrow-only"><bdi dir="ltr" className="num">{formatDecimal(l.qty, 3)} {l.unit} × {formatDecimal(l.price, 2)}</bdi></small></td>
            <td className="end wide-only"><bdi dir="ltr" className="num">{formatDecimal(l.qty, 3)} {l.unit}</bdi></td>
            <td className="end wide-only">{amount(l.price)}</td>
            {taxed && <td className="end wide-only"><bdi dir="ltr" className="num">{l.taxRate > 0 ? `${formatDecimal(l.taxRate, 3)}%` : "–"}</bdi></td>}
            <td className="end">{amount(priced.lines[i]!.subtotal)}</td>
          </tr>
        ))}</tbody>
      </table>

      <div className="closing">
        <div className="words">{doc.notes && <p className="typed"><bdi>{doc.notes}</bdi></p>}</div>
        <dl>
          {(priced.discount > 0 || (!doc.pricesIncludeTax && priced.tax > 0)) && <div><dt>{t("Subtotal")}</dt><dd>{amount(priced.subtotal)}</dd></div>}
          {priced.discount > 0 && <div><dt>{t("Discount")}</dt><dd>{amount(-priced.discount)}</dd></div>}
          {priced.tax > 0 && !doc.pricesIncludeTax && <div><dt>{t("Tax")}</dt><dd>{amount(priced.tax)}</dd></div>}
          <div className="grand"><dt>{t("Total")}</dt><dd><Money value={priced.total} /></dd></div>
          {priced.tax > 0 && doc.pricesIncludeTax && <div><dt>{t("Tax included")}</dt><dd>{amount(priced.tax)}</dd></div>}
          {issued?.credits.map((c) => (
            <div key={c.id}><dt>{t("Credited")} <small><bdi>{c.reason}</bdi></small></dt><dd>{amount(-c.total)}</dd></div>
          ))}
          {issued && issued.paid > 0 && <div><dt>{t("Paid")}</dt><dd>{amount(-issued.paid)}</dd></div>}
          {issued && (issued.paid > 0 || issued.credited > 0) && <div className="grand"><dt>{t("Balance due")}</dt><dd><Money value={issued.due} /></dd></div>}
        </dl>
      </div>
      {issued && invoiceState(issued, today) === "paid" && <p className="stamp">{t("Paid in full")}</p>}
      {doc.terms && <div className="terms"><h3>{t("Terms")}</h3><p className="typed"><bdi>{doc.terms}</bdi></p></div>}
      {quote && <div className="sign"><p>{t("Accepted by (name and signature)")}</p><p>{t("Date")}</p></div>}
      {settings.receiptFooter && <p className="foot"><bdi>{settings.receiptFooter}</bdi></p>}
    </article>
  );
}

/** What each kind of entry is called on a statement. */
const kinds: Record<EntryKind, string> = { invoice: "Invoice", credit: "Credit", payment: "Payment", adjust: "Correction", back: "Advance paid back" };

export function StatementPaper({ statement, range }: { statement: Statement; range: { from: string; to: string } }) {
  const { t } = useLang();
  const { settings } = useSettings();
  const { customer, entries, opening, closing } = statement;
  const amount = evenly([opening, ...entries.map((e) => e.amount)]);
  let running = opening;
  return (
    <article className="paper statement">
      <Letterhead title={t("Statement")} />
      <div className="parties">
        <Party label={t("Account of")} to={customer} />
        <dl>
          <div><dt>{t("From")}</dt><dd><Day value={range.from} /></dd></div>
          <div><dt>{t("To")}</dt><dd><Day value={range.to} /></dd></div>
          <div className="headline"><dt>{t(closing < 0 ? "Paid ahead" : "Balance due")}</dt><dd><Money value={Math.abs(closing)} /></dd></div>
        </dl>
      </div>
      <table>
        <thead><tr><th>{t("Date")}</th><th className="desc">{t("Details")}</th><th className="end">{t("Charged")}</th><th className="end">{t("Received")}</th><th className="end wide-only">{t("Balance")}</th></tr></thead>
        <tbody>
          <tr><td><Day value={range.from} /></td><td className="desc">{t("Balance brought forward")}</td><td /><td /><td className="end wide-only">{amount(opening)}</td></tr>
          {entries.map((e) => (
            <tr key={e.id}>
              <td><Day value={e.day} /></td>
              <td className="desc">{t(kinds[e.kind])} {e.code && <Code>{e.code}</Code>}
                {!e.mine && <small>{t("At another branch")}</small>}
                {e.since && <small>{t("Owed since")} <Day value={e.since} /></small>}
                {(e.note || (e.kind === "payment" && e.method)) && <small>{e.kind === "payment" && e.method && t(e.method)} <bdi>{e.note}</bdi></small>}</td>
              <td className="end">{e.amount > 0 && amount(e.amount)}</td>
              <td className="end">{e.amount < 0 && amount(-e.amount)}</td>
              <td className="end wide-only">{amount(running += e.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="closing"><div className="words" /><dl><div className="grand"><dt>{t(closing < 0 ? "Paid ahead" : "Balance due")}<small>{day(range.to)}</small></dt><dd><Money value={Math.abs(closing)} /></dd></div></dl></div>
      {settings.receiptFooter && <p className="foot"><bdi>{settings.receiptFooter}</bdi></p>}
    </article>
  );
}
