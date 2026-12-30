import { randomUUID } from "node:crypto";
import { openShop, type Call } from "karobar-core/testing";
import { product } from "../src/product.ts";
import type { Account, Invoice, Quote } from "../src/shared.ts";
import { priceDoc, settle } from "../src/shared.ts";

/** A shop with an office, and short ways to do what the tests do all day. */
export async function openOffice() {
  const shop = await openShop(product);
  const [owner, manager, office] = await Promise.all(["owner", "manager", "cashier"].map((r) => shop.as(r))) as [Call, Call, Call];
  const must = async (answer: ReturnType<Call>, status = 201) => {
    const res = await answer;
    if (res.status !== status) throw new Error(JSON.stringify(res));
    return res.body;
  };
  const customer = async (creditLimit = 100_000_000, name = `Customer ${randomUUID().slice(0, 6)}`): Promise<string> =>
    (await must(manager("POST", "/api/customers", { id: randomUUID(), name, phone: "0300 1234567", address: "Shop 4, Main Market", creditLimit }))).id;
  /** A typed line of this many rupees. */
  const line = (rupees: number, over: object = {}) => ({ itemId: null, name: "Service", unit: "", qty: 1_000, price: rupees * 100, taxRate: 0, ...over });
  /** What the person saw as the total. Items here have no tax unless a test says otherwise. */
  const seen = (lines: object[], over: { discount?: number }) => {
    try { return priceDoc({ discount: 0, ...over, pricesIncludeTax: true, lines: lines.map((l) => ({ taxRate: 0, ...l })) as never }).total; } catch { return 0; }
  };
  const invoiceBody = (customerId: string, lines: object[], over: object = {}) => ({ id: randomUUID(), customerId, lines, discount: 0, notes: "", dueDays: 14, expectedTotal: seen(lines, over), ...over });
  const quoteBody = (customerId: string, lines: object[], over: object = {}) => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    return { id: randomUUID(), customerId, lines, discount: 0, notes: "", quotedOn: day(0), validUntil: day(10), expectedTotal: seen(lines, over), ...over };
  };
  const draft = (customerId: string, lines: object[], over: object = {}, who = manager): Promise<Invoice> => must(who("POST", "/api/invoices", invoiceBody(customerId, lines, over)));
  const issue = (invoice: { id: string; version: number }, who = manager): Promise<Invoice> => must(who("POST", `/api/invoices/${invoice.id}/issue`, { version: invoice.version }), 200);
  const issued = async (customerId: string, rupees: number, over: object = {}) => issue(await draft(customerId, [line(rupees)], over));
  const quote = (customerId: string, lines: object[], over: object = {}): Promise<Quote> => must(manager("POST", "/api/quotes", quoteBody(customerId, lines, over)));
  /** Takes money from someone who has just looked at what is owed. */
  const pay = async (invoiceId: string, rupees: number, over: object = {}, who = office) =>
    who("POST", `/api/invoices/${invoiceId}/payments`, { id: randomUUID(), method: "bank", amount: rupees * 100, expected: (await read(invoiceId)).due, ...over });
  const payAccount = async (customerId: string, rupees: number, over: object = {}, who = office) =>
    who("POST", `/api/accounts/${customerId}/payments`, { id: randomUUID(), method: "bank", amount: rupees * 100, expected: (await account(customerId)).balance, ...over });
  const credit = async (invoiceId: string, qty?: number, who = manager) => {
    const { sold } = await must(owner("GET", `/api/invoices/${invoiceId}`), 200) as Invoice;
    return who("POST", `/api/sales/${invoiceId}/refund`, { id: randomUUID(), method: "account", reason: "Came back", lines: sold.filter((l) => l.qty > l.returned).map((l) => ({ lineId: l.id, qty: qty ?? l.qty - l.returned })) });
  };
  const read = (id: string): Promise<Invoice> => must(owner("GET", `/api/invoices/${id}`), 200);
  const stock = async (itemId: string) => (await shop.sql<{ qty: number }[]>`select coalesce(sum(qty), 0)::bigint as qty from stock where item_id = ${itemId}`)[0]!.qty;
  /** What is open, what is paid ahead, and the core's own balance. The first two must always make the third. */
  const account = async (customerId: string) => {
    const { customer: c, charges, receipts } = await must(owner("GET", `/api/accounts/${customerId}`), 200) as Account;
    const { charges: done, advance } = settle(charges, receipts);
    return { open: done.reduce((n, x) => n + x.due, 0), advance, balance: c.balance };
  };
  const audits = (action: string, id: string) => shop.sql<{ name: string; detail: Record<string, unknown> }[]>`
    select s.name, a.detail from audit_log a join staff s on s.id = a.staff_id where a.action = ${action} and a.entity_id = ${id} order by a.id`;
  /** Moves the shop's calendar to this moment, or back to the real one. */
  const setNow = (instant?: string) => shop.sql.unsafe(`create or replace function shop_today() returns date language sql stable as
    $$ select (${instant ? `timestamptz '${instant}'` : "now()"} at time zone (select timezone from settings))::date $$`);
  return { ...shop, owner, manager, office, must, customer, line, invoiceBody, quoteBody, draft, issue, issued, quote, pay, payAccount, credit, read, stock, account, audits, setNow };
}
export type Office = Awaited<ReturnType<typeof openOffice>>;
