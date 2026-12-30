import { can, type Customer, formatDecimal, type Item, type Me, parseDecimal, refundShare } from "karobar-core/shared";
import {
  api, ApiError, Dialog, Field, Form, Loaded, Money, newId, useLang, useLoad, useMoney, useSettled, useToast, useWhen,
} from "karobar-core/ui";
import { type ReactNode, useRef, useState } from "react";
import {
  addDays, belowCost, type Invoice, type InvoiceSummary, type InvoicingSettings, isExpired, type Listed, type Quote, quoteCode, quoteMoves, type QuoteSummary,
} from "../shared.ts";
import { Editor, type Kind } from "./editor.tsx";
import { PayDialog } from "./money.tsx";
import { DocPaper, Sheet } from "./paper.tsx";
import { Code, Cut, Day, Elsewhere, InvoiceTag, Month, QuoteTag, useMessage, usePrint, useRepeats } from "./parts.tsx";

/** What is open on top of a list: a quote or an invoice, or a new one being written. */
export type Open = { show: "quote" | "invoice"; id: string } | { write: Kind; doc?: Quote | Invoice; copy?: Quote; customer?: Customer };
type Go = (open: Open) => void;

/** The document that is open. Every screen that lists documents opens them with this. */
export function Desk({ me, open, go, onBack }: { me: Me; open: Open; go: Go; onBack: () => void }) {
  if ("show" in open) return open.show === "quote" ? <QuoteView key={open.id} id={open.id} me={me} go={go} onBack={onBack} /> : <InvoiceView key={open.id} id={open.id} me={me} go={go} onBack={onBack} />;
  const { write, doc } = open;
  return <Editor me={me} kind={write} doc={doc} copy={open.copy} customer={open.customer}
    onSaved={(id) => go({ show: write === "quote" ? "quote" : "invoice", id })}
    onBack={() => (doc && write !== "repeat" ? go({ show: write, id: doc.id }) : onBack())} />;
}

const shows = [["open", "Open"], ["drafts", "Drafts"], ["all", "All"]] as const;
function useList<T>(path: string) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const [show, setShow] = useState<(typeof shows)[number][0]>("open");
  const q = useSettled(typed.trim());
  const list = useLoad<Listed<T>>(`${path}?show=${show}&q=${encodeURIComponent(q)}`);
  const filters = (
    <div className="filters">
      <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Customer or number")} placeholder={t("Customer or number")} />
      <div className="chips" role="group" aria-label={t("Show")}>{shows.map(([id, label]) => (
        <button key={id} type="button" aria-pressed={id === show} onClick={() => setShow(id)}>{t(label)}</button>
      ))}</div>
    </div>
  );
  return { list, filters, narrowed: q !== "" || show === "drafts" };
}

export function QuotesScreen({ me }: { me: Me }) {
  const [open, go] = useState<Open>();
  return open ? <Desk me={me} open={open} go={go} onBack={() => go(undefined)} /> : <QuoteList me={me} go={go} />;
}
function QuoteList({ me, go }: { me: Me; go: Go }) {
  const { t } = useLang();
  const { list, filters, narrowed } = useList<QuoteSummary>("/quotes");
  return (
    <section>
      <div className="title"><h1>{t("Quotes")}</h1><button type="button" className="primary" onClick={() => go({ write: "quote" })}>{t("New quote")}</button></div>
      {filters}
      <Loaded from={list}>{({ rows, count }) => rows.length === 0 ? <p className="quiet">{t(narrowed ? "Nothing matches." : "No open quotes. Write one, send it, and turn it into an invoice when the customer agrees.")}</p> : (
        <><Cut rows={rows} count={count} /><div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Quote")}</th><th>{t("Customer")}</th><th>{t("Status")}</th><th>{t("Valid until")}</th><th className="end">{t("Total")}</th></tr></thead>
          <tbody>{rows.map((q) => (
            <tr key={q.id}>
              <td><button type="button" className="link" onClick={() => go({ show: "quote", id: q.id })}><Code>{quoteCode(q.number)}</Code></button></td>
              <td><bdi>{q.customerName}</bdi> <Elsewhere me={me} of={q} /></td>
              <td><QuoteTag quote={q} /></td><td><Day value={q.validUntil} /></td><td className="end"><Money value={q.total} /></td>
            </tr>
          ))}</tbody>
        </table></div></>
      )}</Loaded>
    </section>
  );
}

export function InvoicesScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const [open, go] = useState<Open>();
  if (!useRepeats()) return <p className="quiet" role="status">{t("Loading")}</p>;
  return open ? <Desk me={me} open={open} go={go} onBack={() => go(undefined)} /> : <InvoiceList me={me} go={go} />;
}
function InvoiceList({ me, go }: { me: Me; go: Go }) {
  const { t } = useLang();
  const { list, filters, narrowed } = useList<InvoiceSummary>("/invoices");
  return (
    <section>
      <div className="title"><h1>{t("Invoices")}</h1><button type="button" className="primary" onClick={() => go({ write: "invoice" })}>{t("New invoice")}</button></div>
      {filters}
      <Loaded from={list}>{({ rows, count }) => rows.length === 0 ? <p className="quiet">{t(narrowed ? "Nothing matches." : "Nobody owes anything on an invoice. Paid ones are under All.")}</p> : (
        <><Cut rows={rows} count={count} /><div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Invoice")}</th><th>{t("Customer")}</th><th>{t("Status")}</th><th>{t("Due date")}</th><th className="end">{t("Total")}</th><th className="end">{t("Still to pay")}</th></tr></thead>
          <tbody>{rows.map((i) => (
            <tr key={i.id}>
              <td><button type="button" className="link" onClick={() => go({ show: "invoice", id: i.id })}>{i.code ? <Code>{i.code}</Code> : t("Draft")}</button></td>
              <td><bdi>{i.customerName}</bdi> <Elsewhere me={me} of={i} /></td>
              <td><InvoiceTag invoice={i} /></td><td>{i.dueOn ? <Day value={i.dueOn} /> : "–"}</td>
              <td className="end"><Money value={i.total} /></td><td className="end">{i.dueOn ? <Money value={i.due} /> : "–"}</td>
            </tr>
          ))}</tbody>
        </table></div></>
      )}</Loaded>
    </section>
  );
}

/** Runs one step on the server, then shows what it really has, whether the step worked or not. */
function useStep(reload: () => Promise<void>) {
  const { t } = useLang();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const step = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast(t((e as Error).message)); }
    await reload();
    setBusy(false);
  };
  return { busy, step };
}

function View({ title, tag, me, doc, onBack, actions, more, paper }: {
  title: ReactNode; tag: ReactNode; me: Me; doc: Quote | Invoice; onBack: () => void; actions: ReactNode; more?: ReactNode; paper: ReactNode;
}) {
  const { t } = useLang();
  const when = useWhen();
  return (
    <section>
      <div className="title"><h1>{title} {tag}</h1><button type="button" onClick={onBack}>{t("Back")}</button></div>
      <div className="desk">
        <aside>
          {doc.branchId === me.branchId ? null : <p className="hint">{t("This belongs to another branch. You can look at it here.")} <Elsewhere me={me} of={doc} /></p>}
          <div className="steps">{actions}</div>
          {more}
          <p className="hint">{t("Written by {name}", { name: doc.madeBy })}, {when.full(doc.madeAt)}</p>
        </aside>
        {paper}
      </div>
    </section>
  );
}

function DeleteDraft({ path, onDone }: { path: string; onDone: () => void }) {
  const { t } = useLang();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="plain" onClick={() => setAsking(true)}>{t("Delete draft")}</button>
      {asking && <Dialog title={t("Delete this draft?")} onClose={() => setAsking(false)}>
        <p>{t("It can't be brought back.")}</p>
        <Form submit={t("Delete draft")} onSubmit={async () => { await api("DELETE", path); onDone(); }}>{null}</Form>
      </Dialog>}
    </>
  );
}

function QuoteView({ id, me, go, onBack }: { id: string; me: Me; go: Go; onBack: () => void }) {
  const { t } = useLang();
  const today = useWhen().today();
  const message = useMessage();
  const print = usePrint();
  const quote = useLoad<Quote>(`/quotes/${id}`);
  const { busy, step } = useStep(quote.reload);
  const invoiceId = useRef(newId());
  return <Loaded from={quote}>{(q) => {
    const mine = q.branchId === me.branchId;
    const expired = isExpired(q, today);
    const mark = (status: string) => step(() => api("POST", `/quotes/${id}/status`, { status, version: q.version }));
    const accept = <button type="button" className={q.status === "sent" ? "primary" : ""} disabled={busy} onClick={() => void mark("accepted")}>{t("Customer accepted")}</button>;
    return <View me={me} doc={q} onBack={onBack} title={<>{t("Quote")} <Code>{quoteCode(q.number)}</Code></>} tag={<QuoteTag quote={q} />}
      paper={<Sheet name={`${quoteCode(q.number)} ${q.customerName}`}><DocPaper doc={q} /></Sheet>}
      more={<>{expired && <p className="short">{t("This quote has expired. Edit it and choose a later date first.")}</p>}</>}
      actions={<>
        {q.invoiceId && <button type="button" className="primary" onClick={() => go({ show: "invoice", id: q.invoiceId! })}>{t("Open the invoice")} {q.invoiceCode && <Code>{q.invoiceCode}</Code>}</button>}
        {mine && !expired && q.status === "draft" && <button type="button" className="primary" disabled={busy} onClick={() => void mark("sent")}>{t("Mark as sent")}</button>}
        {mine && !expired && quoteMoves[q.status].includes("accepted") && accept}
        {mine && q.status === "sent" && <button type="button" disabled={busy} onClick={() => void mark("declined")}>{t("Customer declined")}</button>}
        {mine && q.status === "accepted" && !q.invoiceId && <>
          <button type="button" className="primary" disabled={busy} onClick={() => void step(async () => {
            const made = await api<Invoice>("POST", `/quotes/${id}/invoice`, { id: invoiceId.current });
            go({ show: "invoice", id: made.id });
          })}>{t("Make the invoice")}</button>
          <button type="button" disabled={busy} onClick={() => void mark("declined")}>{t("Customer changed their mind")}</button>
        </>}
        <button type="button" onClick={() => void print(`/quotes/${id}`, quote.reload)}>{t("Print or save as PDF")}</button>
        <button type="button" onClick={() => void message.quote(id)}>{t("Copy message")}</button>
        {mine && q.status !== "accepted" && <button type="button" onClick={() => go({ write: "quote", doc: q })}>{t("Edit")}</button>}
        <button type="button" onClick={() => go({ write: "quote", copy: q })}>{t("Copy to a new quote")}</button>
        {mine && q.status === "draft" && <DeleteDraft path={`/quotes/${id}?version=${q.version}`} onDone={onBack} />}
      </>} />;
  }}</Loaded>;
}

function InvoiceView({ id, me, go, onBack }: { id: string; me: Me; go: Go; onBack: () => void }) {
  const { t } = useLang();
  const when = useWhen();
  const message = useMessage();
  const print = usePrint();
  const invoice = useLoad<Invoice>(`/invoices/${id}`);
  const [doing, setDoing] = useState<"issue" | "pay" | "credit">();
  const done = () => { setDoing(undefined); void invoice.reload(); };
  return <Loaded from={invoice}>{(i) => {
    const mine = i.branchId === me.branchId;
    const draft = i.code === null;
    return <View me={me} doc={i} onBack={onBack} title={<>{t("Invoice")} {i.code && <Code>{i.code}</Code>}</>} tag={<InvoiceTag invoice={i} />}
      paper={<Sheet name={`${i.code ?? t("Draft")} ${i.billTo.name}`}><DocPaper doc={i} /></Sheet>}
      more={<>
        {i.quoteId && <button type="button" className="link" onClick={() => go({ show: "quote", id: i.quoteId! })}>{t("From quote")} <Code>{quoteCode(i.quoteNumber!)}</Code></button>}
        {i.repeatOn && <p>{t("Written from a repeating invoice.")} {t("For")} <Month value={i.repeatOn} /></p>}
        {i.credits.length > 0 && <div><h2>{t("Credits")}</h2><dl className="ledger facts">{i.credits.map((c) => (
          <div key={c.id}><dt><bdi>{c.reason}</bdi><small>{c.lines.map((l) => `${formatDecimal(l.qty, 3)} ${l.unit} ${l.name}`.replace(/ +/g, " ")).join(", ")}</small>
            <small>{when.full(c.at)}, <bdi>{c.staffName}</bdi></small></dt><dd><Money value={-c.total} /></dd></div>
        ))}</dl></div>}
      </>}
      actions={<>
        {mine && draft && <button type="button" className="primary" onClick={() => void invoice.reload().then(() => setDoing("issue"))}>{t("Issue this invoice")}</button>}
        {i.due > 0 && <button type="button" className="pay" onClick={() => setDoing("pay")}>{t("Take payment")}</button>}
        <button type="button" onClick={() => void print(`/invoices/${id}`, invoice.reload)}>{t("Print or save as PDF")}</button>
        {!draft && <button type="button" onClick={() => void message.invoice(id)}>{t("Copy message")}</button>}
        {mine && draft && <button type="button" onClick={() => go({ write: "invoice", doc: i })}>{t("Edit")}</button>}
        {mine && draft && <DeleteDraft path={`/invoices/${id}?version=${i.version}`} onDone={onBack} />}
        {mine && !draft && i.credited < i.total && can(me, "sales.refund") && <button type="button" className="plain" onClick={() => setDoing("credit")}>{t("Credit this invoice")}</button>}
        {doing === "issue" && draft && <IssueDialog me={me} invoice={i} reload={invoice.reload} onClose={done} />}
        {doing === "pay" && <PayDialog customerId={i.customerId} invoice={i} onClose={done} />}
        {doing === "credit" && <CreditDialog invoice={i} reload={invoice.reload} onClose={done} />}
      </>} />;
  }}</Loaded>;
}

/** The last look before an invoice becomes final, with anything a person would want to know first. */
function IssueDialog({ me, invoice, reload, onClose }: { me: Me; invoice: Invoice; reload: () => Promise<void>; onClose: () => void }) {
  const { t } = useLang();
  const money = useMoney();
  const toast = useToast();
  const today = useWhen().today();
  const items = useLoad<Item[]>("/items");
  const rules = useLoad<InvoicingSettings>("/invoicing");
  const { customer, lines, total } = invoice;
  const failed = items.error ?? rules.error;
  const checked = items.data && rules.data;
  const byId = new Map(items.data?.map((i) => [i.id, i]));
  const needed = new Map<string, number>();
  for (const l of lines) if (l.itemId) needed.set(l.itemId, (needed.get(l.itemId) ?? 0) + l.qty);
  const warnings = (items.data ?? []).filter((i) => needed.has(i.id)).flatMap((i) => [
    ...(i.trackStock && i.stock < needed.get(i.id)! ? [t("Only {n} of {name} in stock", { n: `${formatDecimal(Math.max(0, i.stock), 3)} ${i.unit}`, name: i.name })] : []),
    ...(lines.some((l) => l.itemId === i.id && l.listPrice !== i.price) ? [t("The price of {name} is now {price}. This invoice was written before that.", { name: i.name, price: money(i.price) })] : []),
    ...(lines.some((l) => l.itemId === i.id && l.taxRate !== i.taxRate) ? [t("The tax on {name} has changed. Edit the invoice and save it again first.", { name: i.name })] : []),
  ]);
  if (!invoice.lowPriceBy) for (const l of belowCost(invoice, byId)) warnings.push(t("{name} is priced below what it costs now.", { name: l.name }));
  if (rules.data && invoice.ownTerms !== null && invoice.ownTerms !== rules.data.terms) {
    warnings.push(t("The terms on this invoice are not the ones in Settings. Check that the bank account is right."));
  }
  if (!checked && failed) warnings.push(t("The stock, prices and terms could not be checked just now."));
  const over = customer.balance + total - customer.creditLimit;
  if (over > 0) {
    warnings.push(t(can(me, "customers.manage") ? "This goes {amount} over the customer's credit limit. You can allow it." : "This goes {amount} over the customer's credit limit, so a manager has to issue it.", { amount: money(over) }));
  }
  return (
    <Dialog title={t("Issue this invoice")} onClose={onClose}>
      <p className="due"><span><bdi>{customer.name}</bdi></span> <Money value={total} /></p>
      <p>{t("It gets the next number, the goods leave your stock, and the customer owes the total. After that it can't be changed, only credited.")}</p>
      <dl className="ledger facts"><div><dt>{t("Due date")}</dt><dd><Day value={addDays(today, invoice.dueDays)} /></dd></div></dl>
      {warnings.length > 0 && <ul className="warnings">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      {!checked && !failed ? <p className="quiet" role="status">{t("Checking stock and prices")}</p> : <Form submit={t("Issue")} onSubmit={async () => {
        try {
          const { code } = await api<Invoice>("POST", `/invoices/${invoice.id}/issue`, { version: invoice.version });
          toast(t("Issued as {number}", { number: code! }));
          onClose();
        } catch (e) {
          await reload();
          throw e;
        }
      }}>{null}</Form>}
    </Dialog>
  );
}

function CreditDialog({ invoice, reload, onClose }: { invoice: Invoice; reload: () => Promise<void>; onClose: () => void }) {
  const { t } = useLang();
  const money = useMoney();
  const toast = useToast();
  const id = useRef(newId());
  const [some, setSome] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  // Kept from when the dialog opened, so what is being credited can't change while someone types.
  const [left] = useState(() => invoice.sold.filter((l) => l.returned < l.qty));
  const lines = left.map((line) => ({ line, qty: some ? parseDecimal(typed[line.id] || "0", 3) : line.qty - line.returned }));
  const valid = lines.every(({ line, qty }) => qty !== null && qty <= line.qty - line.returned);
  const amount = valid ? lines.reduce((n, { line, qty }) => n + refundShare(line.total, line.qty, line.returned, qty!), 0) : 0;
  return (
    <Dialog title={t("Credit this invoice")} onClose={onClose}>
      <p>{t("This lowers what the customer owes. Goods on the lines you credit go back into your stock.")}</p>
      <Form submit={t("Credit {amount}", { amount: money(amount) })} onSubmit={async (data) => {
        const back = lines.filter((l) => l.qty);
        if (!valid || back.length === 0) throw new Error("Enter how much to credit, no more than what is left");
        try {
          await api("POST", `/sales/${invoice.id}/refund`, { id: id.current, method: "account", reason: data.get("reason"), lines: back.map(({ line, qty }) => ({ lineId: line.id, qty })) });
        } catch (e) {
          await reload();
          if (!(e instanceof ApiError && e.code === "id_reused")) throw e;
          id.current = newId();
          throw new Error("An earlier try was already saved. Check it before you save this one.");
        }
        toast(t("Credited {amount}", { amount: money(amount) }));
        onClose();
      }}>
        <fieldset className="choices">
          <label><input type="radio" name="how" checked={!some} onChange={() => setSome(false)} />{t("Everything that is left")}</label>
          <label><input type="radio" name="how" checked={some} onChange={() => setSome(true)} />{t("Only some of it")}</label>
        </fieldset>
        {some && left.map((line) => (
          <Field key={line.id} label={line.name} aria-label={`${line.name}: ${t("Quantity to credit")}`} inputMode="decimal" dir="ltr" placeholder="0" value={typed[line.id] ?? ""}
            hint={t("{n} left to credit", { n: `${formatDecimal(line.qty - line.returned, 3)} ${line.unit}`.trim() })} onChange={(e) => setTyped({ ...typed, [line.id]: e.target.value })} />
        ))}
        <Field label={t("Reason")} name="reason" required maxLength={200} hint={t("The customer sees this on the invoice.")} />
      </Form>
    </Dialog>
  );
}
