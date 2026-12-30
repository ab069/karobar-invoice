import { randomUUID } from "node:crypto";
import { checkAccess } from "karobar-core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Invoice } from "../src/shared.ts";
import { openOffice, type Office } from "./shop.ts";

let o: Office;
let rice: { id: string }, cement: { id: string };
beforeAll(async () => {
  o = await openOffice();
  rice = await o.item({ name: "Basmati rice", unit: "kg", price: 32_000, cost: 28_000, taxRate: 0, stock: 1_000_000 });
  cement = await o.item({ name: "Cement", unit: "bag", price: 145_000, cost: 138_000, taxRate: 0, stock: 100_000 });
});
afterAll(() => o.close());
const of = (item: { id: string }, qty: number, price: number) => ({ itemId: item.id, qty: qty * 1_000, price: price * 100 });

describe("quotes", () => {
  const status = (q: { id: string; version: number }, to: string, who = o.office) => who("POST", `/api/quotes/${q.id}/status`, { status: to, version: q.version });

  it("goes from a draft to an accepted quote to an invoice, and becomes one invoice however often it is pressed", async () => {
    const customer = await o.customer();
    const q = await o.quote(customer, [of(rice, 10, 320), o.line(500, { name: "Delivery" })], { discount: 10_000, notes: "Gate 2" });
    expect(q).toMatchObject({ status: "draft", total: 360_000, version: 1, lines: [{ name: "Basmati rice", unit: "kg", listPrice: 32_000 }, { name: "Delivery", listPrice: null }] });
    expect((await o.office("POST", `/api/quotes/${q.id}/invoice`, { id: randomUUID() })).body.code).toBe("not_accepted");
    expect((await status(q, "sent")).body).toMatchObject({ status: "sent", version: 2 });
    expect((await status({ ...q, version: 2 }, "accepted")).body).toMatchObject({ status: "accepted", version: 3 });
    const presses = await Promise.all([1, 2, 3].map(() => o.office("POST", `/api/quotes/${q.id}/invoice`, { id: randomUUID() })));
    expect(presses.map((p) => p.status)).toEqual([201, 201, 201]);
    expect(new Set(presses.map((p) => p.body.id)).size).toBe(1);
    expect(presses[0]!.body).toMatchObject({ code: null, total: 360_000, notes: "Gate 2", quoteNumber: q.number, dueDays: 14 });
    expect((await status({ ...q, version: 3 }, "declined")).body.code).toBe("has_invoice");
  });

  it("can be edited until it is accepted, and has to be sent again after an edit", async () => {
    const customer = await o.customer();
    const q = await o.quote(customer, [o.line(100)]);
    await status(q, "sent");
    const { id, ...body } = o.quoteBody(customer, [o.line(150)]);
    const edited = await o.office("PUT", `/api/quotes/${q.id}`, { ...body, version: 2 });
    expect(edited.body).toMatchObject({ id: q.id, status: "draft", version: 3, total: 15_000 });
    // The same edit again, because its answer got lost, changes nothing. A different one made without looking is refused.
    expect((await o.office("PUT", `/api/quotes/${q.id}`, { ...body, version: 2 })).body.version).toBe(3);
    expect((await o.office("PUT", `/api/quotes/${q.id}`, { ...body, notes: "Old screen", version: 2 })).body.code).toBe("changed");
    expect((await status(q, "accepted")).body.code).toBe("changed");
    await status(edited.body, "accepted");
    expect((await o.office("PUT", `/api/quotes/${q.id}`, { ...body, version: 4 })).body.code).toBe("quote_accepted");
    expect((await o.office("DELETE", `/api/quotes/${q.id}?version=4`)).body.code).toBe("not_draft");
    expect((await status({ id: q.id, version: 4 }, "declined")).body.status).toBe("declined");
    expect(id).not.toBe(q.id);
  });

  it("can't be sent or accepted after its last day, until the date is changed", async () => {
    const customer = await o.customer();
    const q = await o.quote(customer, [o.line(100)], { quotedOn: "2026-01-01", validUntil: "2026-01-10" });
    for (const to of ["sent", "accepted"]) expect((await status(q, to)).body.code).toBe("quote_expired");
    expect((await status(q, "declined")).status).toBe(200);
    expect((await o.office("POST", "/api/quotes", o.quoteBody(customer, [o.line(1)], { quotedOn: "2026-01-10", validUntil: "2026-01-01" }))).body.message).toContain("can't end before");
  });

  it("is written once when the answer got lost, and says so when it is not the same quote", async () => {
    const body = o.quoteBody(await o.customer(), [of(rice, 1, 320)]);
    const tries = await Promise.all([o.office("POST", "/api/quotes", body), o.office("POST", "/api/quotes", body)]);
    expect(tries.map((t) => t.status)).toEqual([201, 201]);
    expect(tries[0]!.body.number).toBe(tries[1]!.body.number);
    expect((await o.office("POST", "/api/quotes", { ...body, notes: "Other" })).body.code).toBe("already_saved");
    // Someone who still sees an older one is asked to look again. Deleting twice is as good as once.
    await o.must(o.office("PUT", `/api/quotes/${body.id}`, { ...body, notes: "Ring first", version: 1 }), 200);
    expect((await o.office("DELETE", `/api/quotes/${body.id}?version=1`)).body.code).toBe("changed");
    for (let i = 0; i < 2; i++) expect((await o.office("DELETE", `/api/quotes/${body.id}?version=2`)).status).toBe(200);
    expect((await o.office("GET", `/api/quotes/${body.id}`)).status).toBe(404);
  });
});

describe("a stale screen", () => {
  it("can't undo what happened to a quote since", async () => {
    const q = await o.quote(await o.customer(), [o.line(100)]);
    const to = (status: string, version: number) => o.office("POST", `/api/quotes/${q.id}/status`, { status, version });
    expect((await to("sent", 1)).body.version).toBe(2);
    expect((await to("sent", 1)).body.version).toBe(2); // the same press again, after its answer got lost
    expect((await to("accepted", 2)).body.version).toBe(3);
    expect((await to("declined", 2)).body.code).toBe("changed");
    expect((await to("sent", 3)).body.code).toBe("bad_move");
    expect((await to("declined", 3)).body).toMatchObject({ status: "declined", version: 4 });
  });

  it("can't save a total nobody saw", async () => {
    const pump = await o.item({ name: "Pump", price: 100_000, cost: 50_000, taxRate: 0 });
    const customer = await o.customer();
    const { id, ...body } = o.invoiceBody(customer, [of(pump, 1, 1_000)]);
    const settings = await o.must(o.owner("GET", "/api/settings"), 200);
    try {
      await o.must(o.owner("PUT", "/api/settings", { ...settings, pricesIncludeTax: false }), 200);
      const made = await o.must(o.office("POST", "/api/invoices", { id, ...body }));
      await o.must(o.manager("PATCH", `/api/items/${pump.id}`, { taxRate: 18_000 }), 200);
      const stale = await o.office("PUT", `/api/invoices/${made.id}`, { ...body, notes: "Ring first", version: 1 });
      expect([stale.status, stale.body.code]).toEqual([409, "total_changed"]);
      expect((await o.read(made.id)).total).toBe(100_000);
      expect((await o.office("PUT", `/api/invoices/${made.id}`, { ...body, expectedTotal: 118_000, version: 1 })).body.total).toBe(118_000);
    } finally { await o.owner("PUT", "/api/settings", settings); }
  });
});

describe("prices", () => {
  it("lets the office type a price but not one below cost, and leaves the item's own price alone", async () => {
    const customer = await o.customer();
    const send = (who: Office["office"], price: number, over: object = {}) => who("POST", "/api/invoices", o.invoiceBody(customer, [of(rice, 10, price)], over));
    expect((await send(o.office, 300)).body.lines[0]).toMatchObject({ price: 30_000, listPrice: 32_000 });
    expect((await send(o.office, 279)).body).toMatchObject({ code: "low_price" });
    // The discount counts too: 290 less a tenth is below cost.
    expect((await send(o.office, 290, { discount: 29_000 })).body.code).toBe("low_price");
    const low = await send(o.manager, 279);
    expect(low.status).toBe(201);
    const [log] = await o.sql`select detail from audit_log where action = 'price.low' and entity_id = ${low.body.id}`;
    expect(log!.detail).toMatchObject({ name: "Basmati rice", price: 27_900, cost: 28_000 });
    expect((await o.sql`select price from items where id = ${rice.id}`)[0]!.price).toBe(32_000);
  });

  it("counts a discount against every item, also one sold at its list price", async () => {
    const body = o.invoiceBody(await o.customer(), [of(cement, 1, 1_450)], { discount: 10_000 }); // under a tenth, but 30 rupees below cost
    expect((await o.office("POST", "/api/invoices", body)).body.code).toBe("low_price");
    expect((await o.manager("POST", "/api/invoices", body)).status).toBe(201);
  });

  it("logs who allowed a large discount, a price below cost and going over a credit limit, whoever issues it", async () => {
    const customer = await o.customer(200_000);
    const made = await o.draft(customer, [o.line(1_000), of(rice, 1, 100)], { discount: 20_000 });
    const [{ name: manager } = { name: "" }] = await o.audits("discount.allow", made.id);
    expect(await o.audits("discount.allow", made.id)).toMatchObject([{ detail: { discount: 20_000, total: 90_000 } }]);
    await o.issue(made, o.office);
    const [log] = await o.audits("invoice.issue", made.id);
    expect(log!.name).not.toBe(manager);
    expect(log!.detail).toMatchObject({ discountBy: manager, lowPriceBy: manager });
    expect(await o.audits("credit.over", made.id)).toEqual([]);
    const over = await o.issue(await o.draft(customer, [o.line(5_000)]), o.manager);
    expect(await o.audits("credit.over", over.id)).toMatchObject([{ name: manager, detail: { invoice: over.code, overLimit: 390_000, creditLimit: 200_000 } }]);
  });

  it("does not let the browser rename a picked item or change its tax", async () => {
    const made = await o.draft(await o.customer(), [{ ...of(rice, 1, 320), name: "Free gift", taxRate: 50_000, unit: "x" }]);
    expect(made.lines[0]).toMatchObject({ name: "Basmati rice", unit: "kg", taxRate: 0 });
  });

  it("needs a manager for a large discount, and lets the office finish what a manager allowed", async () => {
    const customer = await o.customer();
    const body = o.invoiceBody(customer, [o.line(1_000)], { discount: 20_000 });
    expect((await o.office("POST", "/api/invoices", body)).body.code).toBe("discount_limit");
    const allowed = await o.draft(customer, [o.line(1_000)], { discount: 20_000 });
    const { id: _id, ...same } = body;
    const noted = await o.office("PUT", `/api/invoices/${allowed.id}`, { ...same, notes: "Ring first", version: 1 });
    expect(noted.body).toMatchObject({ notes: "Ring first", total: 80_000 });
    expect((await o.office("PUT", `/api/invoices/${allowed.id}`, { ...same, customerId: await o.customer(), version: 2 })).body.code).toBe("discount_limit");
    expect((await o.issue(noted.body, o.office)).total).toBe(80_000);
  });

  it("refuses a total that makes no sense, and lines that say nothing", async () => {
    const customer = await o.customer();
    const bad = async (lines: object[], over: object = {}) => (await o.manager("POST", "/api/invoices", o.invoiceBody(customer, lines, over))).status;
    expect(await bad([o.line(100)], { discount: 10_001 })).toBe(422);
    expect(await bad([o.line(1_000_000_000, { qty: 1_000_000_000 })])).toBe(422);
    expect(await bad([])).toBe(400);
    expect(await bad([o.line(5, { name: " " })])).toBe(400);
    expect(await bad([o.line(5, { price: 10.5 })])).toBe(400);
    expect(await bad([of({ id: randomUUID() }, 1, 5)])).toBe(404);
    const nothing = await o.draft(customer, [o.line(0)]);
    expect((await o.manager("POST", `/api/invoices/${nothing.id}/issue`, { version: 1 })).body.code).toBe("empty");
  });
});

describe("issuing", () => {
  const codes = async (year: number) => (await o.sql<{ code: string }[]>`select code from invoices where code like ${`INV-${year}-%`} order by code`).map((r) => r.code);

  it("gives the number, takes the goods out of stock and puts the total on the account, all at once", async () => {
    const customer = await o.customer();
    const before = await o.stock(cement.id);
    const made = await o.draft(customer, [of(cement, 5, 1_450), o.line(500, { name: "Delivery" })], {}, o.office);
    expect(await o.stock(cement.id)).toBe(before);
    expect(await o.account(customer)).toEqual({ open: 0, advance: 0, balance: 0 });
    const done = await o.issue(made, o.office);
    expect(done.code).toMatch(/^INV-\d{4}-\d{4}$/);
    expect(done).toMatchObject({ total: 775_000, due: 775_000, billTo: { phone: "0300 1234567" } });
    expect(Date.parse(done.dueOn!) - Date.parse(done.issuedOn!)).toBe(14 * 86_400_000);
    expect(await o.stock(cement.id)).toBe(before - 5_000);
    expect(await o.account(customer)).toEqual({ open: 775_000, advance: 0, balance: 775_000 });
    const [sale] = await o.sql`select note, total from sales where id = ${made.id}`;
    expect(sale).toMatchObject({ note: done.code, total: 775_000 });
  });

  it("gives numbers without gaps or repeats when many people issue at once, and counts the stock right", async () => {
    const before = await o.stock(rice.id);
    const drafts = await Promise.all(Array.from({ length: 12 }, async () => o.draft(await o.customer(), [of(rice, 2, 320), of(cement, 1, 1_450)])));
    const poor = await o.customer(0);
    const refused = await Promise.all([1, 2, 3].map(() => o.draft(poor, [of(cement, 1, 1_450), of(rice, 2, 320)], {}, o.office)));
    const answers = await Promise.all([...drafts, ...refused].map((d, i) => (i % 2 ? o.manager : o.office)("POST", `/api/invoices/${d.id}/issue`, { version: 1 })));
    const ok = answers.filter((a) => a.status === 200).length;
    // Whoever has no permission to go over a credit limit is refused, and gives the number back.
    expect(answers.slice(0, 12).every((a) => a.status === 200)).toBe(true);
    expect(answers.slice(12).map((a) => a.status).toSorted()).toEqual([200, 403, 403]);
    expect(await o.stock(rice.id)).toBe(before - ok * 2_000);
    const year = Number(answers[0]!.body.issuedOn.slice(0, 4));
    const all = await codes(year);
    expect(all).toEqual(all.map((_, i) => `INV-${year}-${String(i + 1).padStart(4, "0")}`));
  });

  it("bills once when the button is pressed several times together", async () => {
    const customer = await o.customer();
    const made = await o.draft(customer, [of(rice, 1, 320)]);
    const before = await o.stock(rice.id);
    const presses = await Promise.all([o.office, o.manager, o.office, o.owner].map((who) => who("POST", `/api/invoices/${made.id}/issue`, { version: 1 })));
    expect(presses.map((p) => p.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(presses.map((p) => p.body.code)).size).toBe(1);
    expect(await o.stock(rice.id)).toBe(before - 1_000);
    expect((await o.account(customer)).balance).toBe(32_000);
  });

  it("starts again at 1 in the new year, by the shop's own clock", async () => {
    const customer = await o.customer();
    try {
      // Half past midnight on 1 January in Karachi is still 31 December in London.
      await o.setNow("2030-12-31T18:59:00Z");
      expect((await o.issued(customer, 1)).code).toBe("INV-2030-0001");
      expect((await o.issued(customer, 1)).code).toBe("INV-2030-0002");
      await o.setNow("2030-12-31T19:30:00Z");
      expect(await o.issued(customer, 1)).toMatchObject({ code: "INV-2031-0001", issuedOn: "2031-01-01", dueOn: "2031-01-15" });
      await o.setNow("2030-12-31T18:00:00Z");
      expect((await o.issued(customer, 1)).code).toBe("INV-2030-0003");
    } finally { await o.setNow(); }
  });

  it("can't be changed or deleted afterwards, by anyone or anything", async () => {
    const customer = await o.customer();
    const made = await o.draft(customer, [o.line(10)]);
    const { id: _id, ...body } = o.invoiceBody(customer, [o.line(20)]);
    expect((await o.office("PUT", `/api/invoices/${made.id}`, { ...body, version: 1 })).body).toMatchObject({ version: 2, total: 2_000 });
    // Someone who still has the old version on screen would be issuing something they haven't seen.
    expect((await o.office("POST", `/api/invoices/${made.id}/issue`, { version: 1 })).body.code).toBe("changed");
    await o.issue({ id: made.id, version: 2 });
    expect((await o.office("PUT", `/api/invoices/${made.id}`, { ...body, version: 2 })).body.code).toBe("invoice_issued");
    expect((await o.owner("DELETE", `/api/invoices/${made.id}?version=2`)).body.code).toBe("invoice_issued");
    await expect(o.sql`update invoices set notes = 'x' where id = ${made.id}`).rejects.toThrow("append-only");
    await expect(o.sql`delete from invoices where id = ${made.id}`).rejects.toThrow("append-only");
    const draft = await o.draft(customer, [o.line(10)]);
    for (let i = 0; i < 2; i++) expect((await o.office("DELETE", `/api/invoices/${draft.id}?version=1`)).status).toBe(200);
    expect((await o.sql`select detail from audit_log where action = 'invoice.delete' and entity_id = ${draft.id}`)[0]!.detail).toMatchObject({ total: 1_000 });
  });

  it("keeps the customer's name and address as they were on the day", async () => {
    const customer = await o.customer(100_000_000, "Old Name Traders");
    const done = await o.issued(customer, 10);
    await o.manager("PATCH", `/api/customers/${customer}`, { name: "New Name Traders", address: "Elsewhere" });
    expect((await o.read(done.id)).billTo).toMatchObject({ name: "Old Name Traders", address: "Shop 4, Main Market" });
  });

  it("holds the office to the customer's credit limit, counts money paid ahead, and lets a manager go over", async () => {
    const customer = await o.customer(50_000);
    const small = await o.draft(customer, [o.line(400)]);
    const large = await o.draft(customer, [o.line(200)]);
    await o.issue(small, o.office);
    const refused = await o.office("POST", `/api/invoices/${large.id}/issue`, { version: 1 });
    expect([refused.status, refused.body.code]).toEqual([403, "credit_limit"]);
    expect((await o.read(large.id)).code).toBeNull();
    await o.payAccount(customer, 100);
    expect((await o.issue(large, o.office)).due).toBe(20_000);
    const over = await o.draft(customer, [o.line(5_000)]);
    expect((await o.issue(over, o.manager)).code).not.toBeNull();
  });

  it("keeps the business's own name, tax number, footer, currency and terms as they were on the day", async () => {
    const settings = await o.must(o.owner("GET", "/api/settings"), 200);
    const rules = await o.must(o.owner("GET", "/api/invoicing"), 200);
    const customer = await o.customer();
    try {
      await o.must(o.owner("PUT", "/api/settings", { ...settings, shopName: "Noor Traders", taxNo: "111", receiptFooter: "Thank you", currency: "PKR" }), 200);
      await o.must(o.owner("PATCH", "/api/invoicing", { terms: "Pay to Old Bank" }), 200);
      const done = await o.issued(customer, 10);
      const [waiting, own] = [await o.draft(customer, [o.line(10)]), await o.draft(customer, [o.line(10)], { ownTerms: "Cash only" })];
      const sent = await o.quote(customer, [o.line(10)]);
      await o.must(o.office("POST", `/api/quotes/${sent.id}/status`, { status: "sent", version: 1 }), 200);
      const { id: repeatId } = await o.must(o.office("POST", "/api/repeats", { ...o.invoiceBody(customer, [o.line(10)]), day: 28 }));
      await o.must(o.owner("PUT", "/api/settings", { ...settings, shopName: "Noor & Sons", taxNo: "222", receiptFooter: "", currency: "USD" }), 200);
      await o.must(o.owner("PATCH", "/api/invoicing", { terms: "Pay to New Bank" }), 200);
      expect(await o.read(done.id)).toMatchObject({ terms: "Pay to Old Bank", seller: { shopName: "Noor Traders", taxNo: "111", receiptFooter: "Thank you", currency: "PKR" } });
      // What nobody has been given yet follows the new bank account, unless its terms were written for it.
      expect(await o.read(waiting.id)).toMatchObject({ terms: "Pay to New Bank", ownTerms: null, seller: { shopName: "Noor & Sons", currency: "USD" } });
      expect((await o.read(own.id)).terms).toBe("Cash only");
      expect((await o.office("GET", `/api/repeats/${repeatId}`)).body.terms).toBe("Pay to New Bank");
      expect((await o.office("GET", `/api/quotes/${sent.id}`)).body).toMatchObject({ terms: "Pay to Old Bank", ownTerms: null });
      expect((await o.issue(waiting)).terms).toBe("Pay to New Bank");
    } finally {
      await o.owner("PUT", "/api/settings", settings);
      await o.owner("PATCH", "/api/invoicing", { terms: rules.terms });
    }
  });

  it("asks again when an item's tax or cost changed since the draft, unless a manager allowed the price", async () => {
    const customer = await o.customer();
    const oil = await o.item({ name: "Oil", price: 50_000, cost: 40_000, taxRate: 0, stock: 100_000 });
    const [byOffice, allowed] = [await o.draft(customer, [of(oil, 1, 450)], {}, o.office), await o.draft(customer, [of(oil, 1, 390)])];
    const send = (i: Invoice, who = o.office) => who("POST", `/api/invoices/${i.id}/issue`, { version: i.version });
    await o.must(o.manager("PATCH", `/api/items/${oil.id}`, { taxRate: 5_000 }), 200);
    for (const who of [o.office, o.manager]) expect((await send(byOffice, who)).body.code).toBe("tax_changed");
    await o.must(o.manager("PATCH", `/api/items/${oil.id}`, { taxRate: 0, cost: 46_000 }), 200);
    expect((await send(byOffice)).body.code).toBe("low_price");
    expect((await send(allowed)).status).toBe(200);
    expect((await send(byOffice, o.manager)).status).toBe(200);
    expect(await o.audits("price.low", byOffice.id)).toMatchObject([{ detail: { price: 45_000, cost: 46_000 } }]);
  });

  it("won't bill a total nobody agreed to after the tax setting changes", async () => {
    const taxed = await o.item({ name: "Fan", price: 500_000, cost: 100_000, taxRate: 18_000 });
    const made = await o.draft(await o.customer(), [of(taxed, 1, 5_000)]);
    const settings = await o.must(o.owner("GET", "/api/settings"), 200);
    try {
      await o.must(o.owner("PUT", "/api/settings", { ...settings, pricesIncludeTax: false }), 200);
      expect((await o.read(made.id)).total).toBe(500_000);
      expect((await o.office("POST", `/api/invoices/${made.id}/issue`, { version: 1 })).body.code).toBe("tax_changed");
      const { id: _id, ...body } = o.invoiceBody(made.customerId, [of(taxed, 1, 5_000)], { expectedTotal: 590_000 });
      const again = await o.must(o.office("PUT", `/api/invoices/${made.id}`, { ...body, version: 1 }), 200);
      expect((await o.issue(again)).total).toBe(590_000);
    } finally { await o.owner("PUT", "/api/settings", settings); }
  });
});

describe("branches", () => {
  it("does not show or change another branch's documents, and lets the owner look", async () => {
    const customer = await o.customer();
    const q = await o.quote(customer, [o.line(5)]);
    const made = await o.draft(customer, [o.line(5)]);
    const done = await o.issued(customer, 7);
    const repeat = await o.must(o.office("POST", "/api/repeats", { ...o.invoiceBody(customer, [o.line(5)]), day: 28 }));
    const { body: city } = await o.owner("POST", "/api/branches", { name: "City" });
    const staff = (await o.owner("GET", "/api/staff")).body as { id: string; code: string }[];
    await o.owner("PATCH", `/api/staff/${staff.find((s) => s.code === "cashier2")!.id}`, { branchId: city.id });
    const far = await o.as("cashier2");
    for (const list of ["/api/quotes?show=all", "/api/invoices?show=all", "/api/repeats"]) expect((await far("GET", list)).body).toEqual(list === "/api/repeats" ? [] : { rows: [], count: 0 });
    const today = (await far("GET", "/api/today")).body;
    expect([today.owed, today.draftInvoices, today.draftQuotes, today.month.invoiced]).toEqual([0, [], [], 0]);
    const { id: _a, ...quoteBody } = o.quoteBody(customer, [o.line(1)]);
    const { id: _b, ...invoiceBody } = o.invoiceBody(customer, [o.line(1)]);
    const tries: [Parameters<typeof far>[0], string, object?][] = [
      ["GET", `quotes/${q.id}`], ["PUT", `quotes/${q.id}`, { ...quoteBody, version: 1 }], ["DELETE", `quotes/${q.id}?version=1`],
      ["POST", `quotes/${q.id}/status`, { status: "sent", version: 1 }], ["POST", `quotes/${q.id}/invoice`, { id: randomUUID() }],
      ["GET", `invoices/${made.id}`], ["PUT", `invoices/${made.id}`, { ...invoiceBody, version: 1 }], ["DELETE", `invoices/${made.id}?version=1`],
      ["POST", `invoices/${made.id}/issue`, { version: 1 }], ["POST", `invoices/${done.id}/payments`, { id: randomUUID(), method: "bank", amount: 1, expected: 700 }],
      ["GET", `repeats/${repeat.id}`], ["PUT", `repeats/${repeat.id}`, { ...invoiceBody, day: 1, active: false, version: 1 }],
    ];
    for (const [method, path, body] of tries) expect([path, (await far(method, `/api/${path}`, body)).status]).toEqual([path, 404]);
    // The customer owes the whole business, so the amount shows, but not which invoice it is.
    const { charges } = (await far("GET", `/api/accounts/${customer}`)).body;
    expect(charges).toMatchObject([{ total: 700, mine: false, code: null }]);
    await o.must(o.pay(done.id, 2, { note: "Slip 9" }));
    await o.must(o.credit(done.id, 100));
    const { entries, closing } = (await far("GET", `/api/accounts/${customer}/statement?from=2020-01-01&to=2090-01-01`)).body;
    expect(entries.map((e: { code: null; note: string; amount: number; mine: boolean }) => [e.code, e.note, e.amount, e.mine])).toEqual([[null, "", 700, false], [null, "", -200, false], [null, "", -70, false]]);
    expect(closing).toBe(430);

    // The owner sees everything, and changes only what belongs to the branch they are working in.
    const there = await o.must(far("POST", "/api/invoices", o.invoiceBody(customer, [o.line(9)])));
    expect((await o.owner("GET", "/api/invoices?show=drafts")).body.rows.map((i: { id: string }) => i.id)).toContain(there.id);
    expect((await o.owner("POST", `/api/invoices/${there.id}/issue`, { version: 1 })).body.code).toBe("other_branch");
    await o.issue(there, far);
    expect((await o.credit(there.id, undefined, o.owner)).body.code).toBe("other_branch");
    expect((await o.credit(there.id)).status).toBe(404);
  });
});

it("says how many there are when a list is cut, and finds the rest by typing", async () => {
  const customer = await o.customer(0, "Many Quotes Ltd");
  await o.sql`insert into quotes (id, branch_id, customer_id, status, quoted_on, valid_until, lines, discount, prices_include_tax, notes, made_by)
    select gen_random_uuid(), branch_id, customer_id, 'draft', quoted_on, valid_until, lines, 0, true, '', made_by from quotes, generate_series(1, 510)
    where id = ${(await o.quote(customer, [o.line(1)])).id}`;
  const quotes = (await o.office("GET", "/api/quotes?show=drafts&q=many")).body;
  expect([quotes.rows.length, quotes.count]).toEqual([500, 511]);
  await o.sql`insert into customers (id, name) select gen_random_uuid(), 'Bulk ' || n from generate_series(1, 120) n`;
  await o.sql`insert into customer_payments (id, customer_id, branch_id, staff_id, method, amount, note)
    select gen_random_uuid(), c.id, s.branch_id, s.id, 'adjust', -100, 'Old debt' from customers c, (select * from staff limit 1) s where c.name like 'Bulk %'`;
  const owing = (await o.office("GET", "/api/accounts?q=bulk&owing=1")).body;
  expect([owing.rows.length, owing.count]).toEqual([100, 120]);
  expect(owing.rows[0]).toMatchObject({ balance: 100 });
  expect((await o.office("GET", "/api/accounts?q=Bulk 77")).body).toMatchObject({ count: 1, rows: [{ name: "Bulk 77" }] });
});

it("changes only the invoice settings that were sent", async () => {
  const before = (await o.owner("GET", "/api/invoicing")).body;
  try {
    expect((await o.owner("PATCH", "/api/invoicing", { dueDays: 21 })).body).toEqual({ ...before, dueDays: 21 });
    expect((await o.owner("PATCH", "/api/invoicing", { terms: "Cash" })).body).toEqual({ ...before, dueDays: 21, terms: "Cash" });
    expect((await o.owner("PATCH", "/api/invoicing", {})).status).toBe(400);
  } finally { await o.owner("PATCH", "/api/invoicing", before); }
});

it("sells only through invoices", async () => {
  await o.office("POST", "/api/shift/open", { openingFloat: 0 });
  const till = await o.office("POST", "/api/sales", { id: randomUUID(), lines: [{ itemId: rice.id, qty: 1_000 }], discount: 0, expectedTotal: 32_000, payments: [{ method: "cash", tendered: 32_000 }] });
  expect(till.body.code).toBe("no_till");
});

it("lets each role do its own job and no more", async () => {
  const all = ["cashier", "manager"];
  expect(await checkAccess(o, {
    "GET /api/quotes": all, "POST /api/quotes": all, "GET /api/quotes/:id": all, "PUT /api/quotes/:id": all, "DELETE /api/quotes/:id": all,
    "POST /api/quotes/:id/status": all, "POST /api/quotes/:id/invoice": all,
    "GET /api/invoices": all, "POST /api/invoices": all, "GET /api/invoices/:id": all, "PUT /api/invoices/:id": all, "DELETE /api/invoices/:id": all,
    "POST /api/invoices/:id/issue": all, "POST /api/invoices/:id/payments": all,
    "GET /api/repeats": all, "POST /api/repeats": all, "GET /api/repeats/:id": all, "PUT /api/repeats/:id": all, "POST /api/repeats/run": all,
    "GET /api/today": all, "GET /api/accounts/:id": all, "GET /api/accounts/:id/statement?from=2026-01-01&to=2026-01-02": all,
    "GET /api/aging?from=2026-01-01&to=2026-01-02": ["manager"], "GET /api/invoicing": all, "PATCH /api/invoicing": [],
    "GET /api/accounts": all, "POST /api/accounts/:id/payments": all, "POST /api/accounts/:id/owed": ["manager"],
    // The core's own routes that this app leans on.
    "POST /api/sales/:id/refund": ["manager"], "GET /api/customers": all, "POST /api/customers/:id/payments": all, "GET /api/shift": all, "POST /api/items": ["manager"],
  }, ["/api/quotes", "/api/invoices", "/api/repeats", "/api/today", "/api/accounts", "/api/aging", "/api/invoicing"])).toEqual([]);
});
