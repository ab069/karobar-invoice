import type { Me } from "karobar-core/shared";
import { api, Loaded, Money, newId, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { type ReactNode, useState } from "react";
import { daysBetween, type Invoice, type InvoiceSummary, quoteCode, type QuoteSummary, type Today } from "../shared.ts";
import { Desk, type Open } from "./documents.tsx";
import { PayDialog } from "./money.tsx";
import { Code, Day, DayOf, Elsewhere, Month, useMessage, useRepeats } from "./parts.tsx";

export function TodayScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const [open, go] = useState<Open>();
  if (!useRepeats()) return <p className="quiet" role="status">{t("Loading")}</p>;
  return open ? <Desk me={me} open={open} go={go} onBack={() => go(undefined)} /> : <Work me={me} go={go} />;
}

/** One thing to do: who it is about, the amount, and the button for its next step. */
function Task({ me, of, code, detail, amount, onOpen, children }: {
  me: Me; of: QuoteSummary | InvoiceSummary; code: ReactNode; detail: ReactNode; amount: number; onOpen: () => void; children: ReactNode;
}) {
  return (
    <li>
      <div><button type="button" className="link" onClick={onOpen}><bdi>{of.customerName}</bdi></button> <Elsewhere me={me} of={of} /><small>{code} {detail}</small></div>
      <Money value={amount} />
      <div className="next">{children}</div>
    </li>
  );
}

function Work({ me, go }: { me: Me; go: (open: Open) => void }) {
  const { t } = useLang();
  const toast = useToast();
  const today = useWhen().today();
  const message = useMessage();
  const work = useLoad<Today>("/today", 60_000);
  const [paying, setPaying] = useState<InvoiceSummary>();
  const [busy, setBusy] = useState(false);
  const step = async (run: () => Promise<unknown>) => {
    setBusy(true);
    try { await run(); } catch (e) { toast(t((e as Error).message)); }
    await work.reload();
    setBusy(false);
  };
  const mark = (q: QuoteSummary, status: string) => step(() => api("POST", `/quotes/${q.id}/status`, { status, version: q.version }));
  const quote = (q: QuoteSummary, detail: ReactNode, next: ReactNode) => (
    <Task key={q.id} me={me} of={q} code={<Code>{quoteCode(q.number)}</Code>} detail={detail} amount={q.total} onOpen={() => go({ show: "quote", id: q.id })}>
      {q.branchId === me.branchId ? next : <button type="button" onClick={() => go({ show: "quote", id: q.id })}>{t("Look")}</button>}
    </Task>
  );
  const list = (title: string, rows: ReactNode[]) => rows.length > 0 && <div className="tasks"><h2>{title} <small className="num">{rows.length}</small></h2><ul className="ledger">{rows}</ul></div>;
  const ends = (q: QuoteSummary) => {
    const left = daysBetween(today, q.validUntil);
    return left === 0 ? t("ends today") : left === 1 ? t("ends tomorrow") : t("ends in {n} days", { n: left });
  };
  return (
    <section>
      <div className="title"><h1>{t("Today")}</h1><div className="actions">
        <button type="button" onClick={() => go({ write: "quote" })}>{t("New quote")}</button>
        <button type="button" className="primary" onClick={() => go({ write: "invoice" })}>{t("New invoice")}</button>
      </div></div>
      <Loaded from={work}>{({ overdue, expiring, accepted, draftInvoices, draftQuotes, month, owed }) => <>
        <dl className="ledger figures">
          <div><dt>{t("Invoiced this month")}</dt><dd><Money value={month.invoiced - month.credited} /></dd></div>
          <div><dt>{t("Received this month")}</dt><dd><Money value={month.received} /></dd></div>
          <div><dt>{t("Open on invoices")}</dt><dd><Money value={owed} /></dd></div>
          <div className={overdue.length > 0 ? "late" : ""}><dt>{t("Overdue")}</dt><dd><Money value={overdue.reduce((n, i) => n + i.due, 0)} /></dd></div>
        </dl>
        {overdue.length + expiring.length + accepted.length + draftInvoices.length + draftQuotes.length === 0
          && <p className="quiet">{t("Nothing is waiting. Late invoices, quotes about to end and drafts show up here.")}</p>}
        {list(t("Overdue"), overdue.map((i) => {
          const late = daysBetween(i.dueOn!, today);
          return (
            <Task key={i.id} me={me} of={i} code={<Code>{i.code!}</Code>} detail={<span className="tag">{late === 1 ? t("1 day late") : t("{n} days late", { n: late })}</span>} amount={i.due} onOpen={() => go({ show: "invoice", id: i.id })}>
              <button type="button" onClick={() => void message.invoice(i.id)} aria-label={`${t("Copy message")}: ${i.code}`}>{t("Copy message")}</button>
              <button type="button" className="primary" onClick={() => setPaying(i)} aria-label={`${t("Take payment")}: ${i.code}`}>{t("Take payment")}</button>
            </Task>
          );
        }))}
        {list(t("Agreed, not invoiced yet"), accepted.map((q) => quote(q, t("accepted"), (
          <button type="button" className="primary" disabled={busy} aria-label={`${t("Make the invoice")}: ${quoteCode(q.number)}`} onClick={() => void step(async () => {
            const made = await api<Invoice>("POST", `/quotes/${q.id}/invoice`, { id: newId() });
            go({ show: "invoice", id: made.id });
          })}>{t("Make the invoice")}</button>
        ))))}
        {list(t("Quotes about to end"), expiring.map((q) => quote(q, <span className="tag wait">{ends(q)}</span>, <>
          <button type="button" onClick={() => void message.quote(q.id)} aria-label={`${t("Copy message")}: ${quoteCode(q.number)}`}>{t("Copy message")}</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void mark(q, "accepted")} aria-label={`${t("Customer accepted")}: ${quoteCode(q.number)}`}>{t("Customer accepted")}</button>
        </>)))}
        {list(t("Invoices to check and issue"), draftInvoices.map((i) => (
          <Task key={i.id} me={me} of={i} code={i.repeatId ? t("Repeating") : i.quoteNumber ? <Code>{quoteCode(i.quoteNumber)}</Code> : t("Draft")} detail={i.repeatOn ? <Month value={i.repeatOn} /> : <DayOf at={i.madeAt} />} amount={i.total} onOpen={() => go({ show: "invoice", id: i.id })}>
            <button type="button" className="primary" onClick={() => go({ show: "invoice", id: i.id })} aria-label={`${t("Check it")}: ${i.customerName}`}>{t("Check it")}</button>
          </Task>
        )))}
        {list(t("Quotes not sent yet"), draftQuotes.map((q) => quote(q, <>{t("until")} <Day value={q.validUntil} /></>, q.validUntil < today
          ? <button type="button" className="primary" onClick={() => go({ show: "quote", id: q.id })} aria-label={`${t("Check it")}: ${quoteCode(q.number)}`}>{t("Check it")}</button>
          : <button type="button" className="primary" disabled={busy} onClick={() => void mark(q, "sent")} aria-label={`${t("Mark as sent")}: ${quoteCode(q.number)}`}>{t("Mark as sent")}</button>)))}
      </>}</Loaded>
      {paying && <PayDialog customerId={paying.customerId} invoice={paying} onClose={() => { setPaying(undefined); void work.reload(); }} />}
    </section>
  );
}
