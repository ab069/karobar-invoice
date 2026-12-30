import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { FastifyInstance } from "fastify";
import { can, type Customer, discountNeedsManager, MAX_QTY, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, charge, type Db, getSale, getSettings, idParam, MAX_MONEY, money, notFound, type OnSale, type Tx, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import { withMoney } from "./accounts.ts";
import {
  addDays, belowCost, type Credit, type Invoice, invoiceCode, type InvoiceSummary, type InvoicingSettings, isExpired, type Line, type Listed, monthlyOn, nextDraft,
  priceDoc, type Priced, type Quote, quoteCode, quoteMoves, type QuoteSummary, type Repeat, type RepeatSummary, type Seller, underList,
} from "./shared.ts";

export const text = (max: number) => z.string().trim().max(max);
export const shopToday = async (sql: Db | Tx) => (await sql<{ today: string }[]>`select shop_today()::text as today`)[0]!.today;
/** Reads several things as they were at one moment, so a payment made meanwhile can't show in half of them. */
export const snapshot = <T>(sql: Db, read: (tx: Tx) => Promise<T>) => sql.begin("isolation level repeatable read read only", read) as Promise<T>;
/** Finds text anywhere, taking what was typed as it is. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
/** Documents of a branch this person may look at. The owner sees them all. */
export const inReach = (sql: Db | Tx, me: Me) => { const at = visibleBranch(me); return at ? sql`and d.branch_id = ${at}` : sql``; };
const otherBranch = () => new AppError(409, "other_branch", "This belongs to another branch. Only someone working there can change it.");
const changed = () => new AppError(409, "changed", "Someone else changed this. Check it and try again.");

// ---- Reading

const common = (sql: Db | Tx) => sql`d.id, d.version, d.branch_id, b.name as branch_name, d.customer_id, c.name as customer_name, c.phone as customer_phone,
  d.lines, d.discount, d.prices_include_tax, d.notes, d.own_terms, d.discount_by, d.low_price_by, d.made_at, f.name as made_by`;
/** A draft without terms of its own follows Settings. What a customer has already been given stays as it was. */
const terms = (sql: Db | Tx, final = sql`null`) => sql`coalesce(${final}, d.own_terms, (select terms from invoicing_settings)) as terms`;
const joins = (sql: Db | Tx) => sql`join branches b on b.id = d.branch_id join customers c on c.id = d.customer_id join staff f on f.id = d.made_by`;

const quoteFrom = (sql: Db | Tx) => sql`from quotes d ${joins(sql)} left join invoices i on i.quote_id = d.id`;
const quoteRows = (sql: Db | Tx) => sql`select ${common(sql)}, ${terms(sql, sql`d.final_terms`)}, d.number, d.status, d.quoted_on::text as quoted_on, d.valid_until::text as valid_until,
  i.id as invoice_id, i.code as invoice_code ${quoteFrom(sql)}`;
const invoiceFrom = (sql: Db | Tx) => sql`from invoices d ${joins(sql)} left join quotes q on q.id = d.quote_id`;
const invoiceRows = (sql: Db | Tx) => sql`select ${common(sql)}, ${terms(sql, sql`d.final_terms`)}, d.code, d.issued_on::text as issued_on, d.due_on::text as due_on, d.due_days, d.bill_to, d.seller,
  d.quote_id, q.number as quote_number, d.repeat_id, d.repeat_on::text as repeat_on ${invoiceFrom(sql)}`;
const repeatRows = (sql: Db | Tx) => sql`select ${common(sql)}, ${terms(sql)}, d.day, d.next_on::text as next_on, d.last_on::text as last_on, d.active, d.due_days from repeats d ${joins(sql)}`;

type Row<T extends Priced> = Omit<T, "total" | "customer">;
type InvoiceRow = Omit<Row<Invoice>, "credited" | "paid" | "due" | "credits" | "sold">;
/** Lists leave out what only the document itself shows. */
const brief = <T extends { total: number }>(row: Omit<T, "total"> & Priced & Pick<Quote, "notes" | "terms" | "ownTerms" | "discountBy" | "lowPriceBy">): T => {
  const { lines, discount, pricesIncludeTax, notes: _notes, terms: _terms, ownTerms: _ownTerms, discountBy: _discountBy, lowPriceBy: _lowPriceBy, ...rest } = row;
  return { ...rest, total: priceDoc({ lines, discount, pricesIncludeTax }).total } as unknown as T;
};

export async function listQuotes(sql: Db | Tx, where: ReturnType<typeof inReach>): Promise<QuoteSummary[]> {
  return (await sql<Row<Quote>[]>`${quoteRows(sql)} ${where}`).map((row) => brief<QuoteSummary>(row));
}
export async function listInvoices(sql: Db | Tx, where: ReturnType<typeof inReach>): Promise<InvoiceSummary[]> {
  const rows = await sql<InvoiceRow[]>`${invoiceRows(sql)} ${where}`;
  return withMoney(sql, rows.map(({ billTo: _billTo, seller: _seller, ...row }) => brief<Omit<InvoiceSummary, "credited" | "paid" | "due">>(row)));
}

export async function getCustomer(sql: Db | Tx, id: string): Promise<Customer> {
  const [customer] = await sql<Customer[]>`select id, name, phone, address, note, credit_limit, active, customer_balance(id) as balance from customers where id = ${id}`;
  if (!customer) throw notFound("Customer");
  return customer;
}
const whole = async <T extends Priced & { customerId: string }>(sql: Db | Tx, row: T) =>
  ({ ...row, total: priceDoc(row).total, customer: await getCustomer(sql, row.customerId) });

async function getQuote(sql: Db | Tx, me: Me, id: string): Promise<Quote> {
  const [row] = await sql<Row<Quote>[]>`${quoteRows(sql)} where d.id = ${id} ${inReach(sql, me)}`;
  if (!row) throw notFound("Quote");
  return whole(sql, row);
}
async function getRepeat(sql: Db | Tx, me: Me, id: string): Promise<Repeat> {
  const [row] = await sql<Row<Repeat>[]>`${repeatRows(sql)} where d.id = ${id} ${inReach(sql, me)}`;
  if (!row) throw notFound("Repeating invoice");
  return whole(sql, row);
}
async function sellerNow(sql: Db | Tx): Promise<Seller> {
  const { shopName, address, phone, taxNo, receiptFooter, currency } = await getSettings(sql);
  return { shopName, address, phone, taxNo, receiptFooter, currency };
}
export async function getInvoice(sql: Db | Tx, me: Me, id: string): Promise<Invoice> {
  const [row] = await sql<InvoiceRow[]>`${invoiceRows(sql)} where d.id = ${id} ${inReach(sql, me)}`;
  if (!row) throw notFound("Invoice");
  const invoice = await whole(sql, row);
  const { name, phone, address } = invoice.customer;
  const [withDue] = await withMoney(sql, [invoice]);
  const credits = await sql<Credit[]>`select s.id, s.at, -s.total as total, s.reason, f.name as staff_name,
      (select jsonb_agg(jsonb_build_object('name', l.name, 'unit', l.unit, 'qty', -l.qty) order by l.position) from sale_lines l where l.sale_id = s.id) as lines
    from sales s join staff f on f.id = s.staff_id where s.refund_of = ${id} order by s.at, s.id`;
  const sold = row.code ? (await getSale(sql, id))!.lines.map((l) => ({ id: l.id, name: l.name, unit: l.unit, qty: l.qty, returned: l.returned, total: l.total })) : [];
  return { ...withDue!, billTo: row.billTo ?? { name, phone, address }, seller: row.seller ?? await sellerNow(sql), credits: [...credits], sold };
}

// ---- Writing

const line = z.object({
  itemId: z.uuid().nullable().default(null), name: text(200).default(""), unit: text(12).default(""),
  qty: z.int().min(1).max(MAX_QTY), price: money, taxRate: z.int().min(0).max(100_000).default(0),
}).refine((l) => l.itemId !== null || l.name !== "", "Say what each line is for");
const written = {
  customerId: z.uuid(), lines: z.array(line).min(1, "Add at least one line").max(200), discount: money.default(0), notes: text(1_000).default(""),
  /** Left out or null to follow the terms in Settings. */
  ownTerms: text(2_000).nullable().default(null),
  /** The total on the person's screen, so that they never save another one without seeing it. */
  expectedTotal: money,
};
const dueDays = z.int().min(0).max(365);
const version = z.int().min(1);
const seenVersion = z.object({ version: z.coerce.number().int().min(1) });

type Terms = Priced & Pick<Quote, "customerId" | "discountBy" | "lowPriceBy">;
interface Checked {
  terms: Priced & Pick<Quote, "discountBy" | "lowPriceBy">;
  /** What this person's role let through, for the activity log. */
  allowed: { action: string; detail: Record<string, unknown> }[];
}
interface StockItem { id: string; name: string; unit: string; price: number; cost: number; taxRate: number }
/** The picked items as they are now. Issuing holds them still, in id order as charge() does. */
const itemsOn = async (tx: Tx, lines: { itemId: string | null }[], hold = false) =>
  new Map((await tx<StockItem[]>`select id, name, unit, price, cost, tax_rate from items
    where id = any(${lines.flatMap((l) => l.itemId ?? [])}::uuid[]) order by id ${hold ? tx`for no key update` : tx``}`).map((i) => [i.id, i]));
const tooLow = () => new AppError(403, "low_price", "A price here is less than the goods cost. A manager can allow it.");
const lowLog = (low: ReturnType<typeof belowCost<StockItem>>) => low.map((l) => ({ action: "price.low", detail: { name: l.name, price: l.price, cost: l.item.cost } }));

/**
 * Takes the name, unit and tax of picked items from the item list, keeps the typed price apart from the item's own,
 * and checks that this person may ask such a price.
 */
async function check(tx: Tx, me: Me, input: { customerId: string; lines: z.infer<typeof line>[]; discount: number }, expectedTotal: number, saved?: Terms): Promise<Checked> {
  const customer = await getCustomer(tx, input.customerId);
  const { pricesIncludeTax } = await getSettings(tx);
  const items = await itemsOn(tx, input.lines);
  const lines = input.lines.map((l): Line => {
    if (l.itemId === null) return { ...l, listPrice: null };
    const item = items.get(l.itemId);
    if (!item) throw notFound("Item");
    return { itemId: item.id, name: item.name, unit: item.unit, qty: l.qty, taxRate: item.taxRate, price: l.price, listPrice: item.price };
  });
  const next: Priced = { lines, discount: input.discount, pricesIncludeTax };
  const tooMuch = () => new AppError(422, "bad_amount", "This total can't be right. Check the quantities, the prices and the discount.");
  let priced;
  try { priced = priceDoc(next); } catch (e) { throw e instanceof RangeError ? tooMuch() : e; }
  if (priced.total > MAX_MONEY) throw tooMuch();
  if (priced.total !== expectedTotal) throw new AppError(409, "total_changed", "The total is different now, because the tax has changed. Check it and save again.");

  // What a manager allowed this customer stays allowed while nothing about the money changes, so the office can still correct a note.
  const deal = (customerId: string, d: Priced) => [customerId, d.discount, d.pricesIncludeTax, d.lines.map((l) => [l.itemId ?? l.name, l.qty, l.price, l.taxRate])];
  const same = saved && isDeepStrictEqual(deal(saved.customerId, saved), deal(input.customerId, next)) ? saved : undefined;
  const allowed: Checked["allowed"] = [];
  let [discountBy, lowPriceBy] = [same?.discountBy ?? null, same?.lowPriceBy ?? null];
  if (!discountBy && discountNeedsManager(priced.discount, priced.subtotal)) {
    if (!can(me, "sales.discount")) throw new AppError(403, "discount_limit", "A discount this large needs a manager");
    discountBy = me.id;
    allowed.push({ action: "discount.allow", detail: { name: customer.name, discount: priced.discount, total: priced.total } });
  }
  if (!same && lines.some((l) => l.price !== l.listPrice) && !can(me, "prices.type")) throw new AppError(403, "forbidden", "Your role can't change prices");
  const low = lowPriceBy ? [] : belowCost(next, items);
  if (low.length > 0 && can(me, "prices.belowCost")) {
    lowPriceBy = me.id;
    allowed.push(...lowLog(low));
  } else if (low.length > 0 && !same) throw tooLow(); // If only the cost went up since, a note can still be corrected. Issuing asks again.
  return { terms: { ...next, discountBy, lowPriceBy }, allowed };
}
async function logAll(tx: Tx, me: Me, id: string, allowed: Checked["allowed"]): Promise<void> {
  for (const { action, detail } of allowed) await audit(tx, me.id, action, id, detail);
}

type Table = "quotes" | "invoices" | "repeats";
const names = { quotes: "Quote", invoices: "Invoice", repeats: "Repeating invoice" };

/** Holds a document still until the transaction ends, so it can't be edited, accepted and issued at the same moment. */
async function hold(tx: Tx, me: Me, table: Table, id: string): Promise<void> {
  const [row] = await tx<{ branchId: string }[]>`select d.branch_id from ${tx(table)} d where d.id = ${id} ${inReach(tx, me)} for update`;
  if (!row) throw notFound(names[table]);
  if (row.branchId !== me.branchId) throw otherBranch();
}
const matches = (saved: object, row: object) =>
  isDeepStrictEqual(Object.fromEntries(Object.keys(row).map((k) => [k, saved[k as keyof typeof saved]])), row);
const asRow = (tx: Tx, row: Priced, more: object) => ({ ...row, ...more, lines: tx.json(row.lines as never) }) as unknown as Record<string, never>;

/** Adds a document. False when an earlier try already did. */
async function insert(tx: Tx, me: Me, table: Table, row: Priced & { id: string }, more: object = {}, allowed: Checked["allowed"] = []): Promise<boolean> {
  const added = await tx`insert into ${tx(table)} ${tx(asRow(tx, row, { ...more, branchId: me.branchId, madeBy: me.id }))} on conflict (id) do nothing returning id`;
  if (added.length > 0) await logAll(tx, me, row.id, allowed);
  return added.length > 0;
}
/** Saves an edit. A second try of the same edit is let through, and an edit of something older than what is saved is not. */
async function update(tx: Tx, me: Me, table: Table, saved: { id: string; version: number }, seen: number, row: Priced, more: object, allowed: Checked["allowed"]): Promise<void> {
  if (saved.version !== seen) {
    if (matches(saved, row)) return;
    throw changed();
  }
  await tx`update ${tx(table)} set ${tx(asRow(tx, row, { ...more, version: seen + 1 }))} where id = ${saved.id}`;
  await logAll(tx, me, saved.id, allowed);
}
/** Deletes a draft the person has seen as it is. A second try of the same delete is let through. */
async function remove(tx: Tx, me: Me, table: "quotes" | "invoices", id: string, seen: number, read: () => Promise<Quote | Invoice>, refuse: (saved: Quote | Invoice) => void): Promise<{ deleted: true }> {
  const action = table === "quotes" ? "quote.delete" : "invoice.delete";
  await tx`select 1 from ${tx(table)} where id = ${id} for update`;
  if ((await tx`select 1 from audit_log where entity_id = ${id} and action = ${action}`).length > 0) return { deleted: true };
  await hold(tx, me, table, id);
  const saved = await read();
  refuse(saved);
  if (saved.version !== seen) throw changed();
  await tx`delete from ${tx(table)} where id = ${id}`;
  await audit(tx, me.id, action, id, { ...("number" in saved && { quote: quoteCode(saved.number) }), name: saved.customerName, total: saved.total });
  return { deleted: true };
}

export const invoicingSettings = async (sql: Db | Tx) => (await sql<InvoicingSettings[]>`select valid_days, due_days, terms from invoicing_settings`)[0]!;

/**
 * Writes the drafts of every repeating invoice that has come due in this person's reach, one for each month since the last.
 * The rows are locked, so when two people open the app together the second finds nothing left to do.
 */
async function writeRepeats(tx: Tx, me: Me): Promise<number> {
  const today = await shopToday(tx);
  const waiting = await tx<(Priced & { id: string; branchId: string; customerId: string; day: number; nextOn: string; dueDays: number })[]>`
    select id, branch_id, customer_id, day, next_on::text as next_on, due_days, lines, discount, prices_include_tax, notes, own_terms, discount_by, low_price_by, made_by
    from repeats d where active and next_on <= ${today}::date ${inReach(tx, me)} order by id for update`;
  let made = 0;
  for (const { id: repeatId, day, nextOn, ...row } of waiting) {
    // The price was agreed, but tax is whatever the law says when the goods are billed.
    const items = await itemsOn(tx, row.lines);
    row.lines = row.lines.map((l) => ({ ...l, taxRate: items.get(l.itemId ?? "")?.taxRate ?? l.taxRate }));
    let [last, next] = ["", nextOn];
    while (next <= today) {
      await tx`insert into invoices ${tx(asRow(tx, row, { id: randomUUID(), repeatId, repeatOn: next }))}`;
      made++;
      [last, next] = [next, monthlyOn(addDays(next, 1), day)];
    }
    await tx`update repeats set last_on = ${last}, next_on = ${next} where id = ${repeatId}`;
  }
  return made;
}

/** There is no till here: every sale is an invoice, and every refund is a credit on one. */
export const onSale: OnSale = async (tx, sale, { me }) => {
  if (!sale.refundOf) throw new AppError(409, "no_till", "Goods are sold with an invoice here. Write one and issue it.");
  const [invoice] = await tx<{ code: string; branchId: string }[]>`select code, branch_id from invoices where id = ${sale.refundOf}`;
  // The core puts returned goods into the branch of the person crediting, so it has to be the one they left.
  if (invoice!.branchId !== me.branchId) throw otherBranch();
  await audit(tx, me.id, "invoice.credit", sale.refundOf, { invoice: invoice!.code, name: sale.customerName, amount: -sale.total, reason: sale.reason });
};

export function documentRoutes(app: FastifyInstance, sql: Db): void {
  const read = { config: { permission: "invoices.read" } };
  const write = { config: { permission: "invoices.write" } };
  const search = z.object({ q: text(80).default(""), show: z.enum(["open", "drafts", "all"]).default("open") });

  // ---- Quotes

  // shortcut: the lists show the newest 500, add paging when a business passes that
  app.get("/api/quotes", read, async (req): Promise<Listed<QuoteSummary>> => {
    const { q, show } = search.parse(req.query);
    const wanted = sql`where (c.name ilike ${like(q)} or 'Q-' || lpad(d.number::text, greatest(4, length(d.number::text)), '0') ilike ${like(q)}) ${inReach(sql, req.me)}
      ${show === "open" ? sql`and d.status <> 'declined' and i.id is null` : show === "drafts" ? sql`and d.status = 'draft'` : sql``}`;
    return snapshot(sql, async (tx) => ({
      rows: await listQuotes(tx, tx`${wanted} order by d.number desc limit 500`),
      count: (await tx<{ n: number }[]>`select count(*)::int as n ${quoteFrom(tx)} ${wanted}`)[0]!.n,
    }));
  });
  app.get("/api/quotes/:id", read, async (req) => snapshot(sql, (tx) => getQuote(tx, req.me, idParam.parse(req.params).id)));

  const quote = z.object({ ...written, quotedOn: z.iso.date(), validUntil: z.iso.date() });
  const inOrder = [(q: { quotedOn: string; validUntil: string }) => q.validUntil >= q.quotedOn, "The quote can't end before it starts"] as const;
  app.post("/api/quotes", write, async (req, reply) => {
    const { expectedTotal, ...body } = quote.extend({ id: z.uuid() }).refine(...inOrder).parse(req.body);
    const saved = await sql.begin(async (tx) => {
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal);
      const row = { ...body, ...terms };
      const isNew = await insert(tx, req.me, "quotes", row, {}, allowed);
      const now = await getQuote(tx, req.me, body.id);
      if (!isNew && !matches(now, row)) throw alreadySaved();
      return now;
    });
    return reply.code(201).send(saved);
  });

  /** An edited quote is a draft again, because the customer has not seen it like this. */
  app.put("/api/quotes/:id", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { version: seen, expectedTotal, ...body } = quote.extend({ version }).refine(...inOrder).parse(req.body);
    return sql.begin(async (tx) => {
      await hold(tx, req.me, "quotes", id);
      const saved = await getQuote(tx, req.me, id);
      if (saved.status === "accepted") throw new AppError(409, "quote_accepted", "An accepted quote can't be changed. Copy it to a new one.");
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal, saved);
      await update(tx, req.me, "quotes", saved, seen, { ...body, ...terms }, { status: "draft", finalTerms: null }, allowed);
      return getQuote(tx, req.me, id);
    });
  });

  app.post("/api/quotes/:id/status", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ status: z.enum(["sent", "accepted", "declined"]), version }).parse(req.body);
    return sql.begin(async (tx) => {
      await hold(tx, req.me, "quotes", id);
      const saved = await getQuote(tx, req.me, id);
      // The same press again, because its answer got lost, has already raised the version.
      if (saved.status === body.status && (saved.version === body.version || saved.version === body.version + 1)) return saved;
      if (saved.version !== body.version) throw changed();
      if (!quoteMoves[saved.status].includes(body.status)) throw new AppError(409, "bad_move", "This quote can't go back to that. Edit it, or copy it to a new one.");
      if (saved.invoiceId) throw new AppError(409, "has_invoice", "This quote already has an invoice");
      if (body.status !== "declined" && isExpired({ status: "sent", validUntil: saved.validUntil }, await shopToday(tx))) {
        throw new AppError(409, "quote_expired", "This quote has expired. Edit it and choose a later date first.");
      }
      await tx`update quotes set status = ${body.status}, version = version + 1, final_terms = ${saved.terms} where id = ${id}`;
      return getQuote(tx, req.me, id);
    });
  });

  /** One quote makes one invoice: whoever presses second gets the first one's. */
  app.post("/api/quotes/:id/invoice", write, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ id: z.uuid() }).parse(req.body);
    const invoice = await sql.begin(async (tx) => {
      await hold(tx, req.me, "quotes", id);
      const saved = await getQuote(tx, req.me, id);
      if (saved.invoiceId) return getInvoice(tx, req.me, saved.invoiceId);
      if (saved.status !== "accepted") throw new AppError(409, "not_accepted", "Mark the quote as accepted first");
      const { customerId, lines, discount, pricesIncludeTax, notes, ownTerms, discountBy, lowPriceBy } = saved;
      const isNew = await insert(tx, req.me, "invoices", { id: body.id, lines, discount, pricesIncludeTax },
        { customerId, notes, ownTerms, discountBy, lowPriceBy, quoteId: id, dueDays: (await invoicingSettings(tx)).dueDays });
      if (!isNew) throw alreadySaved();
      return getInvoice(tx, req.me, body.id);
    });
    return reply.code(201).send(invoice);
  });

  app.delete("/api/quotes/:id", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { version: seen } = seenVersion.parse(req.query);
    return sql.begin((tx) => remove(tx, req.me, "quotes", id, seen, () => getQuote(tx, req.me, id), (saved) => {
      if ("status" in saved && saved.status !== "draft") throw new AppError(409, "not_draft", "Only a draft can be deleted");
    }));
  });

  // ---- Invoices

  app.get("/api/invoices", read, async (req): Promise<Listed<InvoiceSummary>> => {
    const { q, show } = search.parse(req.query);
    return snapshot(sql, async (tx) => {
      const wanted = tx`where (c.name ilike ${like(q)} or d.code ilike ${like(q)}) ${inReach(tx, req.me)}
        ${show === "open" ? tx`and d.code is not null and d.customer_id in (select id from customers where customer_balance(id) > 0)` : show === "drafts" ? tx`and d.code is null` : tx``}`;
      const rows = await listInvoices(tx, tx`${wanted} order by d.issued_on desc nulls first, length(d.code) desc, d.code desc, d.made_at desc ${show === "open" ? tx`` : tx`limit 500`}`);
      if (show !== "open") return { rows, count: (await tx<{ n: number }[]>`select count(*)::int as n ${invoiceFrom(tx)} ${wanted}`)[0]!.n };
      const open = rows.filter((i) => i.due > 0);
      return { rows: open, count: open.length };
    });
  });
  app.get("/api/invoices/:id", read, async (req) => snapshot(sql, (tx) => getInvoice(tx, req.me, idParam.parse(req.params).id)));

  const invoice = z.object({ ...written, dueDays });
  app.post("/api/invoices", write, async (req, reply) => {
    const { expectedTotal, ...body } = invoice.extend({ id: z.uuid() }).parse(req.body);
    const saved = await sql.begin(async (tx) => {
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal);
      const row = { ...body, ...terms };
      const isNew = await insert(tx, req.me, "invoices", row, {}, allowed);
      const now = await getInvoice(tx, req.me, body.id);
      if (!isNew && !matches(now, row)) throw alreadySaved();
      return now;
    });
    return reply.code(201).send(saved);
  });

  const stillDraft = (saved: Invoice) => {
    if (saved.code) throw new AppError(409, "invoice_issued", "An issued invoice can't be changed. Credit it instead.");
  };
  app.put("/api/invoices/:id", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { version: seen, expectedTotal, ...body } = invoice.extend({ version }).parse(req.body);
    return sql.begin(async (tx) => {
      await hold(tx, req.me, "invoices", id);
      const saved = await getInvoice(tx, req.me, id);
      stillDraft(saved);
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal, saved);
      await update(tx, req.me, "invoices", saved, seen, { ...body, ...terms }, {}, allowed);
      return getInvoice(tx, req.me, id);
    });
  });
  app.delete("/api/invoices/:id", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { version: seen } = seenVersion.parse(req.query);
    return sql.begin((tx) => remove(tx, req.me, "invoices", id, seen, () => getInvoice(tx, req.me, id), (saved) => stillDraft(saved as Invoice)));
  });

  /**
   * Issues a draft: the next number of the year, goods out of stock, and the total on the customer's account, all or nothing.
   * The invoice's id is the sale's id too, so pressing twice can't bill twice. The customer's credit limit applies as it does at a till.
   */
  app.post("/api/invoices/:id/issue", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ version }).parse(req.body);
    return sql.begin(async (tx) => {
      await hold(tx, req.me, "invoices", id);
      const draft = await getInvoice(tx, req.me, id);
      if (draft.code) return draft;
      if (draft.version !== body.version) throw changed();
      if (draft.pricesIncludeTax !== (await getSettings(tx)).pricesIncludeTax) {
        throw new AppError(409, "tax_changed", "The tax setting has changed since this was written. Edit it, check the prices and save it again.");
      }
      const items = await itemsOn(tx, draft.lines, true);
      if (draft.lines.some((l) => l.itemId && items.get(l.itemId)!.taxRate !== l.taxRate)) {
        throw new AppError(409, "tax_changed", "The tax on something here has changed since this was written. Edit it, check the total and save it again.");
      }
      const low = draft.lowPriceBy ? [] : belowCost(draft, items);
      if (low.length > 0 && !can(req.me, "prices.belowCost")) throw tooLow();
      if (draft.total === 0) throw new AppError(422, "empty", "An invoice for nothing can't be issued");

      const today = await shopToday(tx);
      const [given] = await tx<{ year: number; last: number }[]>`insert into invoice_numbers (year, last) values (${Number(today.slice(0, 4))}, 1)
        on conflict (year) do update set last = invoice_numbers.last + 1 returning year, last`;
      const code = invoiceCode(given!.year, given!.last);
      // Whoever saved a large discount was allowed to, so the person issuing needn't be.
      const issuer = { ...req.me, permissions: [...req.me.permissions, "sales.discount"] };
      await charge(tx, issuer, {
        id, lines: draft.lines.map(({ itemId, name, unit, qty, price, taxRate }) => ({ ...(itemId ? { itemId } : {}), name, unit, qty, price, taxRate })),
        settles: { invoice: id }, discount: draft.discount, expectedTotal: draft.total, customerId: draft.customerId, note: code,
        payments: [{ method: "account", tendered: draft.total, reference: "" }],
      });
      await tx`update invoices set ${tx({ code, issuedOn: today, dueOn: addDays(today, draft.dueDays), saleId: id, billTo: tx.json(draft.billTo), seller: tx.json(draft.seller), finalTerms: draft.terms })} where id = ${id}`;
      const under = underList(draft.lines);
      const [by] = await tx<{ discountBy: string | null; lowPriceBy: string | null }[]>`select
        (select name from staff where id = ${draft.discountBy}) as discount_by, (select name from staff where id = ${draft.lowPriceBy}) as low_price_by`;
      await audit(tx, req.me.id, "invoice.issue", id, { invoice: code, name: draft.customerName, total: draft.total, ...(under > 0 && { underList: under }),
        ...(by!.discountBy && { discountBy: by!.discountBy }), ...(by!.lowPriceBy && { lowPriceBy: by!.lowPriceBy }) });
      await logAll(tx, req.me, id, lowLog(low));
      // charge() holds the customer still, so this is the balance the limit was checked against.
      const { balance, creditLimit } = await getCustomer(tx, draft.customerId);
      if (balance > creditLimit) await audit(tx, req.me.id, "credit.over", id, { invoice: code, name: draft.customerName, overLimit: balance - creditLimit, creditLimit });
      return getInvoice(tx, req.me, id);
    });
  });

  // ---- Repeating invoices

  app.get("/api/repeats", read, async (req) =>
    (await sql<Row<Repeat>[]>`${repeatRows(sql)} where true ${inReach(sql, req.me)} order by d.active desc, d.next_on, c.name`).map((row) => brief<RepeatSummary>(row)));
  app.get("/api/repeats/:id", read, async (req) => snapshot(sql, (tx) => getRepeat(tx, req.me, idParam.parse(req.params).id)));

  /** Called when someone opens the app. Safe to call at any time, by anyone, at once. */
  app.post("/api/repeats/run", write, async (req) => ({ made: await sql.begin((tx) => writeRepeats(tx, req.me)) }));

  const repeat = invoice.extend({ day: z.int().min(1).max(31) });
  app.post("/api/repeats", write, async (req, reply) => {
    const { expectedTotal, ...body } = repeat.extend({ id: z.uuid() }).parse(req.body);
    const saved = await sql.begin(async (tx) => {
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal);
      const row = { ...body, ...terms };
      const isNew = await insert(tx, req.me, "repeats", row, { nextOn: nextDraft(body.day, await shopToday(tx)) }, allowed);
      const now = await getRepeat(tx, req.me, body.id);
      if (!isNew && !matches(now, row)) throw alreadySaved();
      if (isNew) await audit(tx, req.me.id, "repeat.create", body.id, { name: now.customerName, total: now.total, day: body.day });
      return now;
    });
    return reply.code(201).send(saved);
  });
  app.put("/api/repeats/:id", write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { version: seen, expectedTotal, ...body } = repeat.extend({ version, active: z.boolean() }).parse(req.body);
    return sql.begin(async (tx) => {
      // Anything already due is written as it was before the change, so an edit can't lose a month.
      await writeRepeats(tx, req.me);
      await hold(tx, req.me, "repeats", id);
      const saved = await getRepeat(tx, req.me, id);
      const { terms, allowed } = await check(tx, req.me, body, expectedTotal, saved);
      await update(tx, req.me, "repeats", saved, seen, { ...body, ...terms }, { nextOn: nextDraft(body.day, await shopToday(tx), saved) }, allowed);
      const now = await getRepeat(tx, req.me, id);
      await audit(tx, req.me.id, "repeat.update", id, { from: { name: saved.customerName, total: saved.total, day: saved.day, active: saved.active },
        to: { name: now.customerName, total: now.total, day: now.day, active: now.active } });
      return now;
    });
  });

  // ---- What new documents start with

  app.get("/api/invoicing", read, () => invoicingSettings(sql));
  app.patch("/api/invoicing", { config: { permission: "settings.write" } }, async (req) => {
    const body = z.object({ validDays: dueDays, dueDays, terms: text(2_000) }).partial().refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from invoicing_settings for update`;
      const before = await invoicingSettings(tx);
      await tx`update invoicing_settings set ${tx(body)}`;
      await audit(tx, req.me.id, "invoicing.update", null, { from: Object.fromEntries(Object.keys(body).map((k) => [k, before[k as keyof InvoicingSettings]])), to: body });
      return { ...before, ...body };
    });
  });
}
