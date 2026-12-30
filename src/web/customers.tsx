import { can, type Customer, type Me } from "karobar-core/shared";
import { CustomerForm, DayRange, Loaded, Money, useLang, useLoad, useSettled, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { type Account, type Listed, settle, type Statement } from "../shared.ts";
import { Desk, type Open } from "./documents.tsx";
import { CorrectDialog, PayDialog } from "./money.tsx";
import { Sheet, StatementPaper } from "./paper.tsx";
import { Code, Cut, Day, onlyFresh, usePrint } from "./parts.tsx";

const Balance = ({ value }: { value: number }) => {
  const { t } = useLang();
  return <><Money value={Math.abs(value)} />{value < 0 && <> <span className="tag paid">{t("Paid ahead")}</span></>}</>;
};

export function CustomersPage({ me }: { me: Me }) {
  const [customer, setCustomer] = useState<string>();
  const [open, go] = useState<Open>();
  if (open) return <Desk me={me} open={open} go={go} onBack={() => go(undefined)} />;
  return customer ? <CustomerView id={customer} me={me} go={go} onBack={() => setCustomer(undefined)} /> : <CustomerList me={me} onOpen={setCustomer} />;
}

function CustomerList({ me, onOpen }: { me: Me; onOpen: (id: string) => void }) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const [owing, setOwing] = useState(false);
  const [adding, setAdding] = useState(false);
  const q = useSettled(typed.trim());
  const list = useLoad<Listed<Customer>>(`/accounts?q=${encodeURIComponent(q)}${owing ? "&owing=1" : ""}`);
  return (
    <section>
      <div className="title"><h1>{t("Customers")}</h1><button type="button" className="primary" onClick={() => setAdding(true)}>{t("Add customer")}</button></div>
      <div className="filters">
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Name or phone number")} placeholder={t("Name or phone number")} />
        <label className="check"><input type="checkbox" checked={owing} onChange={(e) => setOwing(e.target.checked)} />{t("Only those who owe")}</label>
      </div>
      <Loaded from={list}>{({ rows, count }) => rows.length === 0 ? <p className="quiet">{t(q || owing ? "Nobody matches." : "Add the people and businesses you send quotes and invoices to.")}</p> : (
        <><Cut rows={rows} count={count} /><div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Name")}</th><th>{t("Phone")}</th><th className="end">{t("Owes")}</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id}><td><button type="button" className="link" onClick={() => onOpen(c.id)}><bdi>{c.name}</bdi></button></td>
              <td><bdi dir="ltr" className="num">{c.phone}</bdi></td><td className="end"><Balance value={c.balance} /></td></tr>
          ))}</tbody>
        </table></div></>
      )}</Loaded>
      {adding && <CustomerForm me={me} onClose={() => setAdding(false)} onSaved={(c) => onOpen(c.id)} />}
    </section>
  );
}

/** One customer: what they owe and for what, the buttons to act on it, and a statement to print. */
function CustomerView({ id, me, go, onBack }: { id: string; me: Me; go: (open: Open) => void; onBack: () => void }) {
  const { t } = useLang();
  const today = useWhen().today();
  const account = useLoad<Account>(`/accounts/${id}`);
  const [range, setRange] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const path = `/accounts/${id}/statement?from=${range.from}&to=${range.to}`;
  const statement = useLoad<Statement>(path);
  const print = usePrint();
  const [doing, setDoing] = useState<"pay" | "correct" | "edit">();
  const done = () => { setDoing(undefined); void account.reload(); void statement.reload(); };
  return (
    <section>
      <div className="title"><h1><bdi>{account.data?.customer.name ?? t("Customer")}</bdi></h1><button type="button" onClick={onBack}>{t("Back")}</button></div>
      <Loaded from={account}>{({ customer, charges, receipts }) => {
        const open = settle(charges, receipts).charges.filter((c) => c.due > 0);
        return (
          <div className="desk">
            <aside>
              <dl className="ledger facts">
                <div className="grand"><dt>{t(customer.balance < 0 ? "Paid ahead" : "Owes")}</dt><dd><Money value={Math.abs(customer.balance)} /></dd></div>
                <div><dt>{t("Credit limit")}</dt><dd><Money value={customer.creditLimit} /></dd></div>
                {customer.phone && <div><dt>{t("Phone")}</dt><dd><bdi dir="ltr" className="num">{customer.phone}</bdi></dd></div>}
                {customer.note && <div><dt>{t("Note")}</dt><dd><bdi>{customer.note}</bdi></dd></div>}
              </dl>
              <div className="steps">
                <button type="button" className="pay" onClick={() => setDoing("pay")}>{t("Take payment")}</button>
                <button type="button" className="primary" onClick={() => go({ write: "invoice", customer })}>{t("New invoice")}</button>
                <button type="button" onClick={() => go({ write: "quote", customer })}>{t("New quote")}</button>
                <button type="button" onClick={() => setDoing("edit")}>{t("Edit")}</button>
                {can(me, "customers.manage") && <button type="button" onClick={() => setDoing("correct")}>{t("Correct balance")}</button>}
              </div>
              {open.length > 0 && <div><h2>{t("Still to pay")}</h2><dl className="ledger facts">{open.map((c) => (
                <div key={c.id}><dt>{c.code ? <button type="button" className="link" onClick={() => go({ show: "invoice", id: c.id })}><Code>{c.code}</Code></button> : t(c.kind === "other" ? "Earlier balance" : "An invoice of another branch")}
                  <small>{c.dueOn < today ? <span className="tag">{t("overdue")}</span> : null} <Day value={c.dueOn} /></small></dt><dd><Money value={c.due} /></dd></div>
              ))}</dl></div>}
              {doing === "pay" && <PayDialog customerId={id} onClose={done} />}
              {doing === "correct" && <CorrectDialog customerId={id} balance={customer.balance} me={me} onClose={done} />}
              {doing === "edit" && <CustomerForm customer={customer} me={me} onClose={() => setDoing(undefined)} onSaved={done} />}
            </aside>
            <div className="form">
              <div className="title"><h2>{t("Statement")}</h2><div className="range"><DayRange range={range} onChange={setRange} />
                <button type="button" disabled={!statement.fresh} onClick={() => void print(path, statement.reload)}>{t("Print or save as PDF")}</button></div></div>
              <Loaded from={onlyFresh(statement)}>{(s) => <Sheet name={`${t("Statement")} ${customer.name}`}><StatementPaper statement={s} range={range} /></Sheet>}</Loaded>
            </div>
          </div>
        );
      }}</Loaded>
    </section>
  );
}
