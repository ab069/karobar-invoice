import { type Amounts, type Customer, mulDiv, priceCart, QTY, type Settings } from "karobar-core/shared";

// ---- Dates. Whole days are YYYY-MM-DD, so they compare as text.

const DAY = 86_400_000;
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
/** How many days `from` is before `to`. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The first day on or after `from` that falls on this day of the month, or on the last day of a month too short for it. */
export function monthlyOn(from: string, day: number): string {
  const [year, month] = from.split("-").map(Number) as [number, number];
  const inMonth = (m: number) => {
    const last = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, m, Math.min(day, last))).toISOString().slice(0, 10);
  };
  const here = inMonth(month - 1);
  return here >= from ? here : inMonth(month);
}

/**
 * When a repeating invoice next writes a draft, once its day is `day`. Never a second one in a month that has had its own,
 * and today if this month's was still to come but the new day has already gone by, so that moving the day can't skip a month.
 */
export function nextDraft(day: number, today: string, was?: { active: boolean; nextOn: string; lastOn: string | null }): string {
  const month = (date: string) => date.slice(0, 7);
  if (was?.lastOn && month(was.lastOn) >= month(today)) return monthlyOn(monthlyOn(addDays(was.lastOn, 1), 1), day);
  const next = monthlyOn(today, day);
  return was?.active && month(was.nextOn) === month(today) && month(next) > month(today) ? today : next;
}

// ---- Quotes and invoices

export interface Line {
  /** Null for a line that was typed instead of picked. */
  itemId: string | null;
  name: string; unit: string; qty: number; taxRate: number;
  /** What this customer pays for one. */
  price: number;
  /** The item's own price when the line was written. */
  listPrice: number | null;
}
export interface Priced { lines: Line[]; discount: number; pricesIncludeTax: boolean }
/** What a quote or an invoice comes to. The server charges this, and the screen and the paper show it. */
export const priceDoc = (doc: Priced): Amounts & { lines: Amounts[] } => priceCart(doc.lines, doc.discount, doc.pricesIncludeTax);
/**
 * The goods on a document that earn less than they cost now, after tax and their share of the discount. An item sold at the
 * price it has in the list, with no discount, is left alone: whoever set that price decided it.
 */
export function belowCost<I extends { price: number; cost?: number }>(doc: Priced, items: Map<string, I>): (Line & { item: I })[] {
  const priced = priceDoc(doc);
  return doc.lines.flatMap((l, i) => {
    const item = items.get(l.itemId ?? "");
    if (item?.cost === undefined || (l.price === item.price && doc.discount === 0)) return [];
    return priced.lines[i]!.total - priced.lines[i]!.tax < mulDiv(item.cost, l.qty, QTY) ? [{ ...l, item }] : [];
  });
}
/** How far below their list price the goods went. */
export const underList = (lines: Line[]) =>
  lines.reduce((n, l) => n + (l.listPrice !== null && l.price < l.listPrice ? mulDiv(l.listPrice - l.price, l.qty, QTY) : 0), 0);

interface Summary {
  id: string; version: number; branchId: string; branchName: string; customerId: string; customerName: string; customerPhone: string;
  madeAt: string; madeBy: string; total: number;
}
interface Written extends Priced {
  notes: string; customer: Customer;
  /** What is printed: this document's own terms, or the ones in Settings while it is a draft without any. */
  terms: string;
  /** Terms written for this document. Null when it follows Settings. */
  ownTerms: string | null;
  /** Who allowed the discount, and a price below cost, when that needed a manager. */
  discountBy: string | null; lowPriceBy: string | null;
}

export const quoteStatuses = ["draft", "sent", "accepted", "declined"] as const;
export type QuoteStatus = (typeof quoteStatuses)[number];
/** What a quote can become with one press. Anything else is an edit, which makes it a draft again. */
export const quoteMoves: Record<QuoteStatus, QuoteStatus[]> = {
  draft: ["sent", "accepted", "declined"], sent: ["accepted", "declined"], accepted: ["declined"], declined: ["accepted"],
};
export interface QuoteSummary extends Summary {
  number: number; status: QuoteStatus; quotedOn: string; validUntil: string;
  invoiceId: string | null; invoiceCode: string | null;
}
export interface Quote extends QuoteSummary, Written {}

export interface InvoiceSummary extends Summary {
  /** Such as INV-2026-0042. Null while it is a draft. */
  code: string | null;
  issuedOn: string | null; dueOn: string | null; dueDays: number;
  credited: number; paid: number;
  /** What is still to pay. */
  due: number;
  quoteId: string | null; quoteNumber: number | null; repeatId: string | null;
  /** The day its repeating invoice was due, which says what month it is for. */
  repeatOn: string | null;
}
/** The business as an invoice shows it. */
export type Seller = Pick<Settings, "shopName" | "address" | "phone" | "taxNo" | "receiptFooter" | "currency">;
export interface Credit { id: string; at: string; total: number; reason: string; staffName: string; lines: { name: string; unit: string; qty: number }[] }
export interface Invoice extends InvoiceSummary, Written {
  billTo: { name: string; phone: string; address: string };
  /** As it was when the invoice was issued, or as it is now for a draft. */
  seller: Seller;
  credits: Credit[];
  /** The lines of the core's sale, to credit from. Empty while it is a draft. */
  sold: { id: string; name: string; unit: string; qty: number; returned: number; total: number }[];
}
export interface RepeatSummary extends Summary { day: number; nextOn: string; lastOn: string | null; active: boolean; dueDays: number }
export interface Repeat extends RepeatSummary, Written {}
export interface InvoicingSettings { validDays: number; dueDays: number; terms: string }

export const quoteCode = (number: number) => `Q-${String(number).padStart(4, "0")}`;
export const invoiceCode = (year: number, number: number) => `INV-${year}-${String(number).padStart(4, "0")}`;

export const isExpired = (quote: Pick<QuoteSummary, "status" | "validUntil">, today: string) =>
  (quote.status === "draft" || quote.status === "sent") && quote.validUntil < today;
export const quoteState = (quote: Pick<QuoteSummary, "status" | "validUntil">, today: string) => (isExpired(quote, today) ? "expired" : quote.status);

export function invoiceState(invoice: Pick<InvoiceSummary, "dueOn" | "due" | "paid" | "total" | "credited">, today: string) {
  if (invoice.dueOn === null) return "draft";
  if (invoice.credited === invoice.total) return "credited";
  if (invoice.due === 0) return "paid";
  if (invoice.dueOn < today) return "overdue";
  return invoice.paid > 0 ? "part" : "unpaid";
}

// ---- What a customer owes, and for what

/** Something that put money on a customer's account: an invoice, a correction upwards, or an advance paid back. */
export interface Charge { id: string; total: number; credited: number }
/** Money that came off it: a payment, or a correction downwards. */
export interface Receipt { amount: number; invoiceId: string | null }

/**
 * Says which charges a customer's money has paid, given the charges oldest first.
 *
 * 1. A payment that names an invoice pays that one.
 * 2. Everything else pays the oldest charge first: payments that name nothing, what a named payment had
 *    left over, and what was paid on an invoice before it was credited.
 * 3. What is left when nothing is owed is an advance, and waits for the next invoice.
 *
 * It starts from nothing every time, so it can't drift from the core's balance:
 * the sum of `due`, less `advance`, is always the charges less the credits and the receipts.
 */
export function settle<C extends Charge>(charges: C[], receipts: Receipt[]): { charges: (C & { paid: number; due: number })[]; advance: number } {
  const named = new Map<string, number>();
  for (const { invoiceId, amount } of receipts) if (invoiceId) named.set(invoiceId, (named.get(invoiceId) ?? 0) + amount);
  const first = charges.map((charge) => {
    const net = charge.total - charge.credited;
    const paid = Math.min(net, named.get(charge.id) ?? 0);
    return { ...charge, paid, due: net - paid };
  });
  let free = receipts.reduce((n, r) => n + r.amount, 0) - first.reduce((n, c) => n + c.paid, 0);
  const settled = first.map((charge) => {
    const more = Math.min(charge.due, free);
    free -= more;
    return { ...charge, paid: charge.paid + more, due: charge.due - more };
  });
  return { charges: settled, advance: free };
}

export interface AccountCharge extends Charge {
  /** The invoice's number. Null for other charges, and for an invoice of a branch this person can't open. */
  code: string | null;
  kind: "invoice" | "other"; dueOn: string; branchId: string;
  /** False when it belongs to a branch this person can't open. */
  mine: boolean;
}
/** A list that may be cut short, and how many there are in all. */
export interface Listed<T> { rows: T[]; count: number }
export interface Account { customer: Customer; charges: AccountCharge[]; receipts: Receipt[] }

export type EntryKind = "invoice" | "credit" | "payment" | "adjust" | "back";
export interface Statement {
  customer: Customer; opening: number; closing: number;
  entries: {
    id: string; day: string; kind: EntryKind; code: string | null; note: string; method: string | null; amount: number;
    /** For a debt entered by hand: since when it has been owed. */
    since: string | null;
    /** False for another branch's, whose number and note stay there. */
    mine: boolean;
  }[];
}

export interface Moved { invoiced: number; credited: number; received: number }
export interface Today {
  overdue: InvoiceSummary[]; expiring: QuoteSummary[]; accepted: QuoteSummary[];
  draftInvoices: InvoiceSummary[]; draftQuotes: QuoteSummary[]; month: Moved; owed: number;
}

/** How late money is, in the columns a bookkeeper expects. */
export const ages = ["Not due yet", "1 to 30 days", "31 to 60 days", "61 to 90 days", "Over 90 days"] as const;
export function ageOf(dueOn: string, today: string): number {
  const late = daysBetween(dueOn, today);
  return late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
}
export interface Aging {
  moved: Moved;
  rows: { customerId: string; customerName: string; ages: number[] }[];
  /** Money paid ahead and not used yet. Null for one branch, because it belongs to the whole business. */
  advances: number | null;
}
