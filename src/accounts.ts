import type { FastifyInstance } from "fastify";
import type { Customer, Me } from "karobar-core/shared";
import { alreadySaved, AppError, dayRange, type Db, idParam, lockCustomer, money, takePayment, type Tx, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import { getCustomer, getInvoice, inReach, like, listInvoices, listQuotes, shopToday, snapshot, text } from "./documents.ts";
import {
  type Account, type AccountCharge, addDays, ageOf, ages, type Aging, isExpired, type Listed, type Moved, type Receipt, settle, type Statement, type Today,
} from "./shared.ts";

type OwnCharge = Omit<AccountCharge, "mine"> & { customerId: string };
interface Books { charges: OwnCharge[]; receipts: Receipt[] }

/**
 * Everything that ever moved these customers' balances, oldest first, as settle() needs it.
 * shortcut: reads a customer's whole history each time, keep a yearly closing balance when accounts reach tens of thousands of entries
 */
async function books(sql: Db | Tx, customerIds: string[]): Promise<Map<string, Books>> {
  const ids = [...new Set(customerIds)];
  const charges = await sql<(OwnCharge & { at: Date; day: Date })[]>`select * from (
      select s.customer_id, s.id, i.code, 'invoice' as kind, i.branch_id, i.due_on::text as due_on, i.issued_on as day, s.at, s.total,
        coalesce((select -sum(r.total) from sales r where r.refund_of = s.id), 0)::bigint as credited
      from sales s join invoices i on i.sale_id = s.id where s.customer_id = any(${ids}::uuid[])
      union all
      select p.customer_id, p.id, null, 'other', p.branch_id, coalesce(o.since, e.day)::text, coalesce(o.since, e.day), p.at, -p.amount, 0
      from customer_payments p join entry_days e on e.id = p.id left join owed_since o on o.payment_id = p.id
      where p.amount < 0 and p.customer_id = any(${ids}::uuid[])
    ) c order by day, at, id`;
  const receipts = await sql<(Receipt & { customerId: string })[]>`select p.customer_id, p.amount, n.invoice_id
    from customer_payments p left join invoice_payments n on n.payment_id = p.id
    where p.amount > 0 and p.customer_id = any(${ids}::uuid[]) order by p.at, p.id`;
  const found = new Map<string, Books>(ids.map((id) => [id, { charges: [], receipts: [] }]));
  for (const { at: _at, day: _day, ...c } of charges) found.get(c.customerId)!.charges.push(c);
  for (const { customerId, ...r } of receipts) found.get(customerId)!.receipts.push(r);
  return found;
}

/** Adds what is credited, paid and still due to some invoices. Drafts owe nothing yet. */
export async function withMoney<T extends { id: string; customerId: string; dueOn: string | null }>(sql: Db | Tx, invoices: T[]) {
  const accounts = await books(sql, invoices.filter((i) => i.dueOn).map((i) => i.customerId));
  const byId = new Map([...accounts.values()].flatMap((a) => settle(a.charges, a.receipts).charges).map((c) => [c.id, c]));
  return invoices.map((invoice) => {
    const { credited = 0, paid = 0, due = 0 } = byId.get(invoice.id) ?? {};
    return { ...invoice, credited, paid, due };
  });
}

/** What was invoiced, credited and received on these days. */
async function moved(sql: Db | Tx, range: { from: string; to: string }, at?: string): Promise<Moved> {
  const days = sql`between ${range.from}::date and ${range.to}::date`;
  const [row] = await sql<Moved[]>`select
    (select coalesce(sum(s.total), 0) from invoices i join sales s on s.id = i.sale_id
      where i.issued_on ${days} ${at ? sql`and i.branch_id = ${at}` : sql``})::bigint as invoiced,
    (select coalesce(-sum(s.total), 0) from sales s join entry_days e on e.id = s.id where s.refund_of is not null and e.day ${days} ${at ? sql`and branch_id = ${at}` : sql``})::bigint as credited,
    (select coalesce(sum(p.amount), 0) from customer_payments p join entry_days e on e.id = p.id where p.method <> 'adjust' and e.day ${days} ${at ? sql`and branch_id = ${at}` : sql``})::bigint as received`;
  return row!;
}

/** Quotes that end within this many days are worth a call. */
const SOON = 7;

export function accountRoutes(app: FastifyInstance, sql: Db): void {
  const read = { config: { permission: "invoices.read" } };

  /** What needs doing now, in the order it should be done. */
  app.get("/api/today", read, async (req): Promise<Today> => snapshot(sql, async (tx) => {
    const today = await shopToday(tx);
    const reach = inReach(tx, req.me);
    const invoices = await listInvoices(tx, tx`where d.sale_id is not null and d.customer_id in (select id from customers where customer_balance(id) > 0) ${reach} order by d.due_on, d.code`);
    const quotes = await listQuotes(tx, tx`where (d.status in ('draft', 'sent') or (d.status = 'accepted' and i.id is null)) ${reach} order by d.valid_until, d.number`);
    return {
      overdue: invoices.filter((i) => i.due > 0 && i.dueOn! < today),
      owed: invoices.reduce((n, i) => n + i.due, 0),
      expiring: quotes.filter((q) => q.status === "sent" && !isExpired(q, today) && q.validUntil <= addDays(today, SOON)),
      accepted: quotes.filter((q) => q.status === "accepted"),
      draftInvoices: await listInvoices(tx, tx`where d.sale_id is null ${reach} order by d.made_at`),
      draftQuotes: quotes.filter((q) => q.status === "draft"),
      month: await moved(tx, { from: `${today.slice(0, 7)}-01`, to: today }, visibleBranch(req.me)),
    };
  }));

  // The core's own list stops at 100 without saying so.
  app.get("/api/accounts", { config: { permission: "customers.read" } }, async (req): Promise<Listed<Customer>> => {
    const query = z.object({ q: text(80).default(""), owing: z.literal("1").optional() }).parse(req.query);
    return snapshot(sql, async (tx) => {
      const found = tx`from (select id, name, phone, address, note, credit_limit, active, customer_balance(id) as balance from customers
        where active and (name ilike ${like(query.q)} or phone ilike ${like(query.q)})) c ${query.owing ? tx`where balance > 0` : tx``}`;
      const [all] = await tx<{ count: number }[]>`select count(*)::int as count ${found}`;
      return { rows: await tx<Customer[]>`select * ${found} order by ${query.owing ? tx`balance desc` : tx`name`}, id limit 100`, count: all!.count };
    });
  });

  // ---- One customer's account. It is one for the whole business, like the core's balance, whichever branch sold the goods.

  /** Charges and receipts, for the screen to settle() with a payment it is about to take. */
  app.get("/api/accounts/:id", read, async (req): Promise<Account> => snapshot(sql, async (tx) => {
    const { id } = idParam.parse(req.params);
    const customer = await getCustomer(tx, id);
    const at = visibleBranch(req.me);
    const { charges, receipts } = (await books(tx, [id])).get(id)!;
    return { customer, receipts, charges: charges.map(({ customerId: _customerId, ...c }) => {
      const mine = !at || c.branchId === at;
      return { ...c, mine, code: mine ? c.code : null };
    }) };
  }));

  app.get("/api/accounts/:id/statement", read, async (req): Promise<Statement> => snapshot(sql, async (tx) => {
    const { id } = idParam.parse(req.params);
    const { from, to } = dayRange.parse(req.query);
    const customer = await getCustomer(tx, id);
    const at = visibleBranch(req.me);
    const all = await tx<Statement["entries"]>`select id, day, kind, case when mine then code end as code, case when mine or own then note else '' end as note, method, amount, since, mine or own as mine from (
        select s.id, s.at, coalesce(e.day, i.issued_on)::text as day, case when s.refund_of is null then 'invoice' else 'credit' end as kind,
          i.code, coalesce(s.reason, '') as note, null as method, s.total as amount, null as since, ${at ? tx`s.branch_id = ${at}` : tx`true`} as mine, false as own
        from sales s join invoices i on i.sale_id = coalesce(s.refund_of, s.id) left join entry_days e on e.id = s.id where s.customer_id = ${id}
        union all
        select p.id, p.at, e.day::text, case when p.method = 'adjust' then 'adjust' when p.amount < 0 then 'back' else 'payment' end,
          i.code, p.note, p.method, -p.amount, o.since::text, ${at ? tx`coalesce(i.branch_id = ${at}, false)` : tx`true`}, ${at ? tx`p.branch_id = ${at}` : tx`true`}
        from customer_payments p join entry_days e on e.id = p.id left join owed_since o on o.payment_id = p.id left join invoice_payments n on n.payment_id = p.id left join invoices i on i.id = n.invoice_id where p.customer_id = ${id}
      ) e where day <= ${to} order by day, at, id`;
    const entries = all.filter((e) => e.day >= from);
    const sum = (rows: { amount: number }[]) => rows.reduce((n, e) => n + e.amount, 0);
    const closing = sum(all);
    return { customer, entries, closing, opening: closing - sum(entries) };
  }));

  const payment = z.object({
    id: z.uuid(), method: z.enum(["cash", "card", "wallet", "bank"]), amount: money.min(1), note: text(200).default(""),
    /** What was owed on the person's screen: on the invoice, or on the whole account, where it is below zero after an advance. */
    expected: z.int(),
  });
  /** Two people may be holding the same bank slip, so a payment is refused when what is owed has moved since the screen was read. */
  async function pay(tx: Tx, me: Me, customerId: string, { expected, ...body }: z.infer<typeof payment>, owed: () => Promise<number>, invoiceId: string | null) {
    await lockCustomer(tx, customerId);
    const [earlier] = await tx<{ invoiceId: string | null }[]>`select n.invoice_id from customer_payments p left join invoice_payments n on n.payment_id = p.id where p.id = ${body.id}`;
    if (earlier && earlier.invoiceId !== invoiceId) throw alreadySaved();
    if (!earlier && await owed() !== expected) {
      throw new AppError(409, "owed_changed", "What is owed changed while this was open. Someone may have saved this payment already. Check it and try again.");
    }
    await takePayment(tx, me, { ...body, customerId });
    if (!earlier && invoiceId) await tx`insert into invoice_payments ${tx({ paymentId: body.id, invoiceId })}`;
  }
  const collect = { config: { permission: "customers.write" } };

  /** Takes a payment for one invoice. Anything over what it still owes pays the customer's oldest invoices next. */
  app.post("/api/invoices/:id/payments", collect, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = payment.parse(req.body);
    return reply.code(201).send(await sql.begin(async (tx) => {
      const { customerId, code } = await getInvoice(tx, req.me, id);
      if (!code) throw new AppError(409, "not_issued", "Issue this invoice before taking money for it");
      await pay(tx, req.me, customerId, body, async () => (await getInvoice(tx, req.me, id)).due, id);
      return getInvoice(tx, req.me, id);
    }));
  });
  /** Takes a payment for the account as a whole. */
  app.post("/api/accounts/:id/payments", collect, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = payment.parse(req.body);
    return reply.code(201).send(await sql.begin(async (tx) => {
      await pay(tx, req.me, id, body, async () => (await getCustomer(tx, id)).balance, null);
      return getCustomer(tx, id);
    }));
  });

  /** Enters what a customer already owed, since a day that says how late it is and which debt is paid first. */
  app.post("/api/accounts/:id/owed", { config: { permission: "customers.manage" } }, async (req, reply) => {
    const { id: customerId } = idParam.parse(req.params);
    const { since, amount, ...body } = z.object({ id: z.uuid(), amount: money.min(1), note: text(200).min(1, "Give a reason"), since: z.iso.date() }).parse(req.body);
    return reply.code(201).send(await sql.begin(async (tx) => {
      if (since > await shopToday(tx)) throw new AppError(422, "bad_day", "Choose today or an earlier day");
      const customer = await takePayment(tx, req.me, { ...body, customerId, method: "adjust", amount: -amount });
      await tx`insert into owed_since ${tx({ paymentId: body.id, since })} on conflict do nothing`;
      if ((await tx`select 1 from owed_since where payment_id = ${body.id} and since = ${since}`).length === 0) throw alreadySaved();
      return customer;
    }));
  });

  // ---- Reports

  app.get("/api/aging", { config: { permission: "reports.read" } }, async (req): Promise<Aging> => {
    const { branch, ...range } = dayRange.extend({ branch: z.uuid().optional() }).parse(req.query);
    const at = visibleBranch(req.me, branch);
    return snapshot(sql, async (tx) => {
      const today = await shopToday(tx);
      const customers = await tx<{ id: string; name: string; balance: number }[]>`
        select * from (select id, name, customer_balance(id) as balance from customers) c where balance <> 0 order by name, id`;
      const accounts = await books(tx, customers.filter((c) => c.balance > 0).map((c) => c.id));
      const rows = customers.filter((c) => c.balance > 0).map((c) => {
        const { charges, receipts } = accounts.get(c.id)!;
        const byAge = ages.map(() => 0);
        for (const charge of settle(charges, receipts).charges) if (!at || charge.branchId === at) byAge[ageOf(charge.dueOn, today)]! += charge.due;
        return { customerId: c.id, customerName: c.name, ages: byAge };
      }).filter((row) => row.ages.some((n) => n > 0));
      return {
        moved: await moved(tx, range, at), rows,
        // Someone in credit has nothing open, so their whole balance is advance.
        advances: at ? null : customers.reduce((n, c) => n + Math.max(0, -c.balance), 0),
      };
    });
  });
}
