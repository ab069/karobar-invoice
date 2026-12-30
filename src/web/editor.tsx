import { type Customer, can, formatDecimal, type Item, type Me, mulDiv, parseDecimal, QTY } from "karobar-core/shared";
import { api, ApiError, CustomerPicker, Dialog, Field, Form, Loaded, Money, newId, TextArea, useLang, useLoad, useSettings, useWhen } from "karobar-core/ui";
import { type KeyboardEvent, useRef, useState } from "react";
import { addDays, belowCost, type Invoice, type InvoicingSettings, type Line, nextDraft, priceDoc, type Quote, type Repeat } from "../shared.ts";
import { day } from "./parts.tsx";

export type Kind = "quote" | "invoice" | "repeat";
type Doc = Quote | Invoice | Repeat;
export const paths = { quote: "/quotes", invoice: "/invoices", repeat: "/repeats" } as const;

interface Row { key: string; itemId: string | null; name: string; unit: string; qty: string; price: string; tax: string; fresh?: boolean }
const toRow = (l: Line): Row => ({ key: newId(), itemId: l.itemId, name: l.name, unit: l.unit, qty: formatDecimal(l.qty, 3), price: formatDecimal(l.price, 2), tax: formatDecimal(l.taxRate, 3) });
const plain = (text: string) => text.replaceAll("\r\n", "\n").trim();
/** What a row says, or null while it is still being typed. */
function readRow(row: Row): Line | null {
  const [qty, price, taxRate] = [parseDecimal(row.qty, 3), parseDecimal(row.price, 2), parseDecimal(row.tax || "0", 3)];
  if (!qty || price === null || taxRate === null || taxRate > 100_000 || row.name.trim() === "") return null;
  return { itemId: row.itemId, name: row.name.trim(), unit: row.unit.trim(), qty, price, taxRate, listPrice: null };
}

interface Props {
  me: Me; kind: Kind;
  /** The document being changed. */
  doc?: Doc | undefined;
  /** A document to start a new one from. */
  copy?: Doc | undefined;
  customer?: Customer | undefined;
  onSaved: (id: string) => void; onBack: () => void;
}
/** Writes a quote, an invoice or a repeating invoice. */
export function Editor(props: Props) {
  const defaults = useLoad<InvoicingSettings>("/invoicing");
  return <Loaded from={defaults}>{(d) => <Writing {...props} defaults={d} />}</Loaded>;
}

function Writing({ me, kind, doc, copy, customer: first, onSaved, onBack, defaults }: Props & { defaults: InvoicingSettings }) {
  const { t } = useLang();
  const { settings, reload } = useSettings();
  const today = useWhen().today();
  const items = useLoad<Item[]>("/items");
  const from = doc ?? copy;
  const id = useRef(newId());
  const [customer, setCustomer] = useState(from?.customer ?? first);
  const [rows, setRows] = useState<Row[]>(() => from?.lines.map(toRow) ?? []);
  const [discountText, setDiscount] = useState(from?.discount ? formatDecimal(from.discount, 2) : "");
  const [dueDays, setDueDays] = useState(String(from && "dueDays" in from ? from.dueDays : defaults.dueDays));
  const [monthDay, setMonthDay] = useState(String(from && "day" in from ? from.day : Number(today.slice(8))));
  const repeat = doc && "day" in doc ? doc : undefined;
  const [active, setActive] = useState(repeat?.active ?? true);
  const [terms, setTerms] = useState(from?.ownTerms ?? defaults.terms);
  const ownTerms = plain(terms) === plain(defaults.terms) ? null : terms;
  const [inclusive] = useState(from?.pricesIncludeTax ?? settings.pricesIncludeTax);
  const [before, setBefore] = useState<number>();
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);

  const change = (key: string, over: Partial<Row>) => { setDirty(true); setRows((now) => now.map((r) => (r.key === key ? { ...r, ...over } : r))); };
  const add = (row: Omit<Row, "key" | "fresh">) => { setDirty(true); setRows((now) => [...now, { ...row, key: newId(), fresh: true }]); };
  const byId = new Map(items.data?.map((i) => [i.id, i]));
  // An item is billed with the tax it has now, so that is what the total here has to use.
  const current = rows.map((r) => { const item = byId.get(r.itemId ?? ""); return item ? { ...r, tax: formatDecimal(item.taxRate, 3) } : r; });
  const read = current.map(readRow);
  const discount = discountText.trim() === "" ? 0 : parseDecimal(discountText, 2);
  const lines = read.filter((l) => l !== null);
  const price = (off: number) => { try { return priceDoc({ lines, discount: off, pricesIncludeTax: settings.pricesIncludeTax }); } catch { return undefined; } };
  const priced = discount === null ? undefined : price(discount);
  const low = priced ? belowCost({ lines, discount: discount!, pricesIncludeTax: settings.pricesIncludeTax }, byId) : [];
  const count = Number(dueDays);
  const goodDays = Number.isInteger(count) && count >= 0 && count <= 365;
  const goodDay = Number(monthDay) >= 1 && Number(monthDay) <= 31;

  return (
    <section>
      <div className="title"><h1>
        {kind === "quote" ? t(doc ? "Edit quote" : "New quote") : kind === "invoice" ? t(doc ? "Edit invoice" : "New invoice") : t(doc ? "Edit repeating invoice" : "New repeating invoice")}</h1><button type="button" onClick={() => (dirty ? setLeaving(true) : onBack())}>{t("Back")}</button></div>
      <Form className="editor" submit={t("Save")} onSubmit={async (data) => {
        if (!customer) throw new Error("Choose the customer first");
        if (rows.length === 0) throw new Error("Add at least one line");
        if (lines.length < rows.length) throw new Error("Finish the lines marked in red");
        if (!priced) throw new Error("Enter a discount no larger than the bill");
        const body = {
          customerId: customer.id, discount, notes: data.get("notes"), ownTerms, expectedTotal: priced.total,
          lines: lines.map(({ listPrice: _listPrice, ...line }) => line),
          ...(kind === "quote" ? { quotedOn: data.get("quotedOn"), validUntil: data.get("validUntil") } : { dueDays: Number(data.get("dueDays")) }),
          ...(kind === "repeat" ? { day: Number(data.get("day")) } : {}),
        };
        try {
          if (doc) await api("PUT", `${paths[kind]}/${doc.id}`, { ...body, version: doc.version, ...(kind === "repeat" ? { active } : {}) });
          else await api("POST", paths[kind], { id: id.current, ...body });
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          if (e instanceof ApiError && e.code === "total_changed") {
            setBefore(priced.total);
            await Promise.all([items.reload(), reload()]);
          }
          throw e;
        }
        onSaved(doc?.id ?? id.current);
      }}>
        <div className="heading" onChange={() => setDirty(true)}>
          <CustomerPicker label={t("Customer")} value={customer} onChange={(c) => { setDirty(true); setCustomer(c); }} required />
          {kind === "quote" && <div className="pair">
            <Field label={t("Date")} name="quotedOn" type="date" defaultValue={doc && "quotedOn" in doc ? doc.quotedOn : today} required />
            <Field label={t("Valid until")} name="validUntil" type="date" defaultValue={doc && "validUntil" in doc ? doc.validUntil : addDays(today, defaults.validDays)} required />
          </div>}
          {kind !== "quote" && <div className="pair">
            {kind === "repeat" && <Field label={t("Day of the month")} name="day" type="number" min={1} max={31} value={monthDay} onChange={(e) => setMonthDay(e.target.value)} required dir="ltr"
              hint={goodDay && active ? t("Next draft on {date}. In a shorter month, its last day.", { date: day(nextDraft(Number(monthDay), today, repeat)) }) : t("In a shorter month, its last day.")} />}
            <Field label={t("Days to pay")} name="dueDays" type="number" min={0} max={365} value={dueDays} onChange={(e) => setDueDays(e.target.value)} required dir="ltr"
              hint={kind === "invoice" && goodDays ? t("Due {date} if you issue it today.", { date: day(addDays(today, count)) }) : t("Counted from the day it is issued.")} />
          </div>}
        </div>

        <fieldset className="ledger entry">
          <legend className="unseen">{t("Lines")}</legend>
          {rows.length > 0 && <div className="entry-head" aria-hidden="true"><span>{t("Description")}</span><span className="end">{t("Quantity")}</span><span>{t("Unit")}</span><span className="end">{t("Price")}</span><span className="end">{t("Tax %")}</span><span className="end">{t("Amount")}</span><span /></div>}
          {rows.map((row, i) => <EntryRow key={row.key} row={current[i]!} taxWas={row.tax} line={read[i]!} low={low.some((l) => l.itemId === row.itemId && l.price === read[i]?.price && l.qty === read[i].qty)} item={row.itemId ? byId.get(row.itemId) : undefined}
            typesPrices={can(me, "prices.type")} onChange={(over) => change(row.key, over)}
            onRemove={() => { setDirty(true); setRows((now) => now.filter((r) => r.key !== row.key)); searchBox.current?.focus(); }} onEnter={() => searchBox.current?.focus()} />)}
          <AddLine items={items.data ?? []} searchBox={searchBox} onItem={(i) => add({ itemId: i.id, name: i.name, unit: i.unit, qty: "1", price: formatDecimal(i.price, 2), tax: formatDecimal(i.taxRate, 3) })}
            onText={(name) => add({ itemId: null, name, unit: "", qty: "1", price: "", tax: "0" })} />
        </fieldset>

        <div className="below" onChange={() => setDirty(true)}>
          <div className="form">
            <TextArea label={t("Notes for the customer")} name="notes" defaultValue={from?.notes} maxLength={1_000} />
            <TextArea label={t("Terms")} value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={2_000} rows={4} hint={t("Such as how to pay and your bank account. Leave the ones from Settings to have them follow any change there.")} />
            {ownTerms !== null && <p role="status">{t("These are not the terms in Settings. Check that the bank account is right.")} <button type="button" className="link" onClick={() => { setDirty(true); setTerms(defaults.terms); }}>{t("Use the ones in Settings")}</button></p>}
            {kind === "repeat" && doc && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />{t("Write a draft every month")}</label>}
          </div>
          <dl className="ledger facts totals">
            <div><dt>{t("Subtotal")}</dt><dd><Money value={price(0)?.subtotal ?? 0} /></dd></div>
            <div><dt><label htmlFor="discount">{t("Discount")}</label></dt><dd><input id="discount" value={discountText} inputMode="decimal" dir="ltr" placeholder="0" autoComplete="off" aria-invalid={!priced} onChange={(e) => setDiscount(e.target.value)} /></dd></div>
            {(priced?.tax ?? 0) > 0 && <div><dt>{t(settings.pricesIncludeTax ? "Tax included" : "Tax")}</dt><dd><Money value={priced!.tax} /></dd></div>}
            <div className="grand"><dt>{t("Total")}</dt><dd aria-live="polite">{priced ? <Money value={priced.total} /> : "–"}</dd></div>
            {before !== undefined && before !== priced?.total && <div><dt>{t("Total before the change")}</dt><dd><Money value={before} /></dd></div>}
            {inclusive !== settings.pricesIncludeTax && <div><dt>{t(settings.pricesIncludeTax ? "Prices include the tax now. They did not when this was written." : "Tax is added to the prices now. They included it when this was written.")}</dt></div>}
          </dl>
        </div>
      </Form>
      {leaving && (
        <Dialog title={t("Leave without saving?")} onClose={() => setLeaving(false)}>
          <p>{t("What you typed here will be lost.")}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => setLeaving(false)}>{t("Stay here")}</button>
            <button type="button" onClick={onBack}>{t("Leave")}</button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function EntryRow({ row, taxWas, line, low, item, typesPrices, onChange, onRemove, onEnter }: {
  row: Row; taxWas: string; line: Line | null; low: boolean; item: Item | undefined; typesPrices: boolean; onChange: (over: Partial<Row>) => void; onRemove: () => void; onEnter: () => void;
}) {
  const { t } = useLang();
  /** On to the next line, not the end of the form. */
  const enter = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } };
  const cell = (key: "name" | "unit" | "qty" | "price" | "tax", label: string, bad: boolean, over: React.ComponentProps<"input"> = {}) => (
    <label className={`cell ${key}`}><span>{label}</span>
      <input value={row[key]} aria-label={`${label}: ${row.name}`} aria-invalid={bad} autoComplete="off" onChange={(e) => onChange({ [key]: e.target.value })} onFocus={(e) => e.target.select()} onKeyDown={enter} {...over} /></label>
  );
  const number = { inputMode: "decimal", dir: "ltr" } as const;
  const typed = parseDecimal(row.price, 2);
  return (
    <div className="entry-row">
      {row.itemId ? <div className="name"><bdi>{row.name}</bdi>
        {item && typed !== item.price && <small>{t("List price")} <Money value={item.price} /></small>}
        {low && <small><span className="tag">{t("Below cost")}</span></small>}
        {taxWas !== row.tax && <small><span className="tag wait">{t("Tax was {n}%", { n: taxWas })}</span></small>}</div>
        : cell("name", t("Description"), row.name.trim() === "", { maxLength: 200 })}
      {cell("qty", t("Quantity"), !parseDecimal(row.qty, 3), { ...number, autoFocus: !!row.fresh })}
      {row.itemId ? <span className="unit fixed"><bdi>{row.unit}</bdi></span> : cell("unit", t("Unit"), false, { maxLength: 12 })}
      {cell("price", t("Price"), typed === null, { ...number, readOnly: !typesPrices })}
      {row.itemId ? <span className="tax fixed"><bdi dir="ltr" className="num">{row.tax}%</bdi></span> : cell("tax", t("Tax %"), parseDecimal(row.tax || "0", 3) === null, number)}
      <span className="amount">{line ? <Money value={mulDiv(line.price, line.qty, QTY)} /> : "–"}</span>
      <button type="button" className="plain remove" onClick={onRemove} aria-label={t("Remove {name}", { name: row.name })}>×</button>
    </div>
  );
}

/** Finds an item to add, or adds what was typed as a line of its own. */
function AddLine({ items, searchBox, onItem, onText }: { items: Item[]; searchBox: React.RefObject<HTMLInputElement | null>; onItem: (item: Item) => void; onText: (text: string) => void }) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const text = typed.trim();
  const words = text.toLowerCase().split(/\s+/);
  const found = text === "" ? [] : items.filter((i) => i.barcode === text || words.every((w) => `${i.name} ${i.alias} ${i.category}`.toLowerCase().includes(w))).slice(0, 6);
  const pick = (item?: Item) => { setTyped(""); if (item) onItem(item); else onText(text); };
  return (
    <div className="picker add-line">
      <input ref={searchBox} type="search" value={typed} aria-label={t("Add an item, or type any work or goods")} placeholder={t("Add an item, or type any work or goods")} maxLength={200} autoComplete="off"
        onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (text) pick(found[0]);
        }} />
      {text !== "" && <ul className="matches">
        {found.map((i) => <li key={i.id}><button type="button" onClick={() => pick(i)}><bdi>{i.name}</bdi> <Money value={i.price} />
          {i.trackStock && <small>{t("{n} in stock", { n: `${formatDecimal(i.stock, 3)} ${i.unit}` })}</small>}</button></li>)}
        <li><button type="button" className="link" onClick={() => pick()}>{t("Add “{text}” as a line of its own", { text })}</button></li>
      </ul>}
    </div>
  );
}
