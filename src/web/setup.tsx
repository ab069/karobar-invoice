import type { Me } from "karobar-core/shared";
import { api, DayRange, edited, Field, Form, Loaded, Money, ReportsScreen, SettingsScreen, TextArea, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { ages, type Aging, type InvoicingSettings, type Repeat, type RepeatSummary } from "../shared.ts";
import { Editor } from "./editor.tsx";
import { BranchChoice, Day, Elsewhere, onlyFresh } from "./parts.tsx";

// ---- Repeating invoices

export function RepeatsScreen({ me }: { me: Me }) {
  const [open, setOpen] = useState<string>();
  const back = () => setOpen(undefined);
  if (open === "new") return <Editor me={me} kind="repeat" onSaved={back} onBack={back} />;
  return open ? <EditRepeat id={open} me={me} onBack={back} /> : <RepeatList me={me} onOpen={setOpen} />;
}
function EditRepeat({ id, me, onBack }: { id: string; me: Me; onBack: () => void }) {
  const repeat = useLoad<Repeat>(`/repeats/${id}`);
  return <Loaded from={repeat}>{(r) => <Editor me={me} kind="repeat" doc={r} onSaved={onBack} onBack={onBack} />}</Loaded>;
}
function RepeatList({ me, onOpen }: { me: Me; onOpen: (id: string) => void }) {
  const { t } = useLang();
  const list = useLoad<RepeatSummary[]>("/repeats");
  return (
    <section>
      <div className="title"><h1>{t("Repeating invoices")}</h1><button type="button" className="primary" onClick={() => onOpen("new")}>{t("New repeating invoice")}</button></div>
      <p>{t("Each one writes a draft every month for you to check and issue. Nothing is sent or billed by itself.")}</p>
      <Loaded from={list}>{(rows) => rows.length === 0 ? <p className="quiet">{t("Add one for rent, a monthly service or a standing order.")}</p> : (
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Customer")}</th><th className="end">{t("Day of the month")}</th><th>{t("Next draft")}</th><th className="end">{t("Total")}</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td>{r.branchId === me.branchId ? <button type="button" className="link" onClick={() => onOpen(r.id)}><bdi>{r.customerName}</bdi></button> : <bdi>{r.customerName}</bdi>} <Elsewhere me={me} of={r} /></td>
              <td className="end num">{r.day}</td>
              <td>{r.active ? <Day value={r.nextOn} /> : <span className="tag plain-tag">{t("Paused")}</span>}</td>
              <td className="end"><Money value={r.total} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}</Loaded>
    </section>
  );
}

// ---- Reports

export function ReportsPage({ me }: { me: Me }) {
  return <><InvoiceReport me={me} /><ReportsScreen me={me} /></>;
}
function InvoiceReport({ me }: { me: Me }) {
  const { t } = useLang();
  const today = useWhen().today();
  const [branch, setBranch] = useState("");
  const [range, setRange] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const report = useLoad<Aging>(`/aging?from=${range.from}&to=${range.to}${branch && `&branch=${branch}`}`);
  const sum = (rows: number[]) => rows.reduce((a, b) => a + b, 0);
  return (
    <section>
      <div className="title"><h1>{t("Invoiced, received and owed")}</h1><div className="range"><BranchChoice me={me} value={branch} onChange={setBranch} /><DayRange range={range} onChange={setRange} /></div></div>
      <Loaded from={onlyFresh(report)}>{({ moved, rows, advances }) => <>
        <dl className="ledger figures">
          <div><dt>{t("Invoiced")}</dt><dd><Money value={moved.invoiced} /></dd></div>
          <div><dt>{t("Credited")}</dt><dd><Money value={moved.credited} /></dd></div>
          <div><dt>{t("Received")}</dt><dd><Money value={moved.received} /></dd></div>
          <div><dt>{t("Owed today")}</dt><dd><Money value={sum(rows.flatMap((r) => r.ages))} /></dd></div>
        </dl>
        <h2>{t("Owed today, by how late it is")}</h2>
        {rows.length === 0 ? <p className="quiet">{t("Nobody owes anything.")}</p> : (
          <div className="scroll" role="region" aria-label={t("Reports")} tabIndex={0}><table className="ledger rows">
            <thead><tr><th>{t("Customer")}</th>{ages.map((a) => <th key={a} className="end">{t(a)}</th>)}<th className="end">{t("Total")}</th></tr></thead>
            <tbody>
              {rows.map((r) => <tr key={r.customerId}><td><bdi>{r.customerName}</bdi></td>{r.ages.map((n, i) => <td key={i} className="end">{n > 0 ? <Money value={n} /> : "–"}</td>)}<td className="end"><Money value={sum(r.ages)} /></td></tr>)}
              <tr className="sum-row"><td>{t("Total")}</td>{ages.map((a, i) => <td key={a} className="end"><Money value={sum(rows.map((r) => r.ages[i]!))} /></td>)}<td className="end"><Money value={sum(rows.flatMap((r) => r.ages))} /></td></tr>
            </tbody>
          </table></div>
        )}
        {advances !== null && advances > 0 && <p>{t("Customers have also paid ahead, not used yet:")} <Money value={advances} /></p>}
      </>}</Loaded>
    </section>
  );
}

// ---- Settings

export function SettingsPage() {
  const { t } = useLang();
  const toast = useToast();
  const settings = useLoad<InvoicingSettings>("/invoicing");
  return <>
    <SettingsScreen />
    <section className="narrow">
      <h2>{t("New quotes and invoices")}</h2>
      <Loaded from={settings}>{(now) => (
        <Form submit={t("Save these")} onSubmit={async (data) => {
          const changes = edited(now, { validDays: Number(data.get("validDays")), dueDays: Number(data.get("dueDays")), terms: data.get("terms") });
          if (Object.keys(changes).length > 0) await api("PATCH", "/invoicing", changes);
          await settings.reload();
          toast(t("Saved"));
        }}>
          <div className="pair">
            <Field label={t("Days a quote holds")} name="validDays" type="number" min={0} max={365} defaultValue={now.validDays} required dir="ltr" />
            <Field label={t("Days to pay")} name="dueDays" type="number" min={0} max={365} defaultValue={now.dueDays} required dir="ltr" />
          </div>
          <TextArea label={t("Terms")} name="terms" rows={5} maxLength={2_000} defaultValue={now.terms} hint={t("Printed at the bottom of each one. Put your bank account here so customers know where to pay.")} />
        </Form>
      )}</Loaded>
    </section>
  </>;
}
