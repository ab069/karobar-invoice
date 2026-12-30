import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Aging, Statement, Today } from "../src/shared.ts";
import { openOffice, type Office } from "./shop.ts";

let o: Office;
beforeAll(async () => { o = await openOffice(); });
afterAll(() => o.close());

const dues = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await o.read(id)).due / 100));

const owed = (customer: string, rupees: number, since: string, over: object = {}, who = o.manager) =>
  who("POST", `/api/accounts/${customer}/owed`, { id: randomUUID(), amount: rupees * 100, note: "From the old register", since, ...over });

describe("payments", () => {
  it("can't be recorded by two people holding the same slip", async () => {
    const customer = await o.customer();
    const a = await o.issued(customer, 100);
    const both = await Promise.all([o.office, o.manager].map((who) => o.pay(a.id, 40, { expected: 10_000 }, who)));
    expect(both.map((r) => r.body.code === "owed_changed" ? "refused" : r.status).toSorted()).toEqual([201, "refused"]);
    const again = await Promise.all([o.office, o.manager].map((who) => o.payAccount(customer, 30, { expected: 6_000 }, who)));
    expect(again.map((r) => r.status).toSorted()).toEqual([201, 409]);
    expect((await o.account(customer)).balance).toBe(3_000);
  });

  it("counts an old debt from the day it began", async () => {
    try {
      await o.setNow("2036-06-15T06:00:00Z");
      const customer = await o.customer();
      const a = await o.issued(customer, 100, { dueDays: 0 });
      const same = { id: randomUUID() };
      for (let i = 0; i < 2; i++) await o.must(owed(customer, 500, "2036-01-01", same));
      expect((await owed(customer, 500, "2036-01-02", same)).body.code).toBe("already_saved");
      expect((await owed(customer, 5, "2036-06-16")).body.code).toBe("bad_day");
      const aged = async () => ((await o.manager("GET", "/api/aging?from=2036-01-01&to=2036-12-31")).body as Aging).rows.find((r) => r.customerId === customer)!.ages.map((n) => n / 100);
      expect(await aged()).toEqual([100, 0, 0, 0, 500]);
      // The older debt is paid first, although it was entered later.
      await o.must(o.payAccount(customer, 450));
      expect(await dues(a.id)).toEqual([100]);
      expect(await aged()).toEqual([100, 0, 0, 0, 50]);
      const { entries } = (await o.office("GET", `/api/accounts/${customer}/statement?from=2036-06-01&to=2036-06-30`)).body as Statement;
      expect(entries.map((e) => [e.kind, e.since])).toEqual([["invoice", null], ["adjust", "2036-01-01"], ["payment", null]]);
    } finally { await o.setNow(); }
  });

  it("pays the invoice it names, then the oldest, then waits as an advance for the next invoice", async () => {
    const customer = await o.customer();
    const [a, b, c] = [await o.issued(customer, 100), await o.issued(customer, 200), await o.issued(customer, 300)];
    expect((await o.pay(c.id, 120)).body).toMatchObject({ paid: 12_000, due: 18_000 });
    await o.payAccount(customer, 150);
    expect(await dues(a.id, b.id, c.id)).toEqual([0, 150, 180]);
    await o.pay(c.id, 200);
    expect(await dues(a.id, b.id, c.id)).toEqual([0, 130, 0]);
    await o.pay(b.id, 180);
    expect(await o.account(customer)).toEqual({ open: 0, advance: 5_000, balance: -5_000 });
    const next = await o.issued(customer, 70);
    expect(next).toMatchObject({ paid: 5_000, due: 2_000 });
    expect(await o.account(customer)).toEqual({ open: 2_000, advance: 0, balance: 2_000 });
  });

  it("counts corrections and advances paid back, and still comes to the core's balance", async () => {
    const customer = await o.customer();
    // What they owed in the old book, before any invoice here.
    await o.must(owed(customer, 400, "2026-01-01"));
    const a = await o.issued(customer, 100);
    expect(await o.account(customer)).toEqual({ open: 50_000, advance: 0, balance: 50_000 });
    await o.payAccount(customer, 450);
    expect(await dues(a.id)).toEqual([50]);
    await o.must(o.manager("POST", `/api/customers/${customer}/payments`, { id: randomUUID(), method: "adjust", amount: 2_000, note: "Rounding" }));
    expect(await dues(a.id)).toEqual([30]);
    await o.pay(a.id, 90);
    expect(await o.account(customer)).toEqual({ open: 0, advance: 6_000, balance: -6_000 });
    await o.must(o.manager("POST", `/api/customers/${customer}/payments`, { id: randomUUID(), method: "bank", amount: -6_000, note: "Advance back" }));
    expect(await o.account(customer)).toEqual({ open: 0, advance: 0, balance: 0 });
    expect(await dues(a.id)).toEqual([0]);
  });

  it("is recorded once when the answer got lost, and never moves to another invoice", async () => {
    const customer = await o.customer();
    const [a, b] = [await o.issued(customer, 100), await o.issued(customer, 100)];
    const same = { id: randomUUID() };
    const tries = await Promise.all([1, 2, 3].map(() => o.pay(a.id, 40, same)));
    expect(tries.map((t) => [t.status, t.body.due])).toEqual([[201, 6_000], [201, 6_000], [201, 6_000]]);
    expect((await o.pay(b.id, 40, same)).body.code).toBe("already_saved");
    expect((await o.pay(a.id, 41, same)).body.code).toBe("already_saved");
    const plain = { id: randomUUID() };
    await o.payAccount(customer, 10, plain);
    expect((await o.pay(a.id, 10, plain)).body.code).toBe("already_saved");
    expect((await o.account(customer)).balance).toBe(15_000);
  });

  it("needs an issued invoice, a real amount, and an open drawer for cash", async () => {
    const customer = await o.customer();
    const draft = await o.draft(customer, [o.line(10)]);
    expect((await o.pay(draft.id, 10)).body.code).toBe("not_issued");
    const done = await o.issue(draft);
    for (const amount of [0, -5]) expect((await o.pay(done.id, amount)).status).toBe(400);
    expect((await o.pay(done.id, 10, { method: "adjust" })).status).toBe(400);
    expect((await o.pay(done.id, 10, { method: "cash" })).body.code).toBe("no_shift");
    await o.office("POST", "/api/shift/open", { openingFloat: 0 });
    expect((await o.pay(done.id, 10, { method: "cash" })).body.due).toBe(0);
    expect((await o.office("GET", "/api/shift")).body.shift.cashCollected).toBe(1_000);
  });
});

describe("credits", () => {
  it("credits in full or by line, puts the goods back, says why, and frees what was already paid", async () => {
    const customer = await o.customer();
    const ghee = await o.item({ name: "Ghee", price: 60_000, cost: 50_000, stock: 50_000 });
    const [a, b] = [await o.issue(await o.draft(customer, [{ itemId: ghee.id, qty: 10_000, price: 60_000 }, o.line(500, { name: "Delivery" })])), await o.issued(customer, 1_000)];
    await o.pay(a.id, 6_500);
    const { sold } = await o.read(a.id);
    const body = { id: randomUUID(), method: "account", reason: "Two tins dented", lines: [{ lineId: sold[0]!.id, qty: 2_000 }] };
    expect((await o.office("POST", `/api/sales/${a.id}/refund`, body)).status).toBe(403);
    for (let i = 0; i < 2; i++) expect((await o.manager("POST", `/api/sales/${a.id}/refund`, body)).status).toBe(201);
    expect(await o.read(a.id)).toMatchObject({ credited: 120_000, paid: 530_000, due: 0, credits: [{ total: 120_000, reason: "Two tins dented", lines: [{ name: "Ghee", qty: 2_000 }] }] });
    expect(await o.stock(ghee.id)).toBe(42_000);
    // 1,200 of what was paid on it now pays the other invoice and leaves an advance.
    expect(await dues(b.id)).toEqual([0]);
    expect(await o.account(customer)).toEqual({ open: 0, advance: 20_000, balance: -20_000 });
    await o.must(o.credit(a.id));
    expect(await o.stock(ghee.id)).toBe(50_000);
    expect(await o.read(a.id)).toMatchObject({ credited: 650_000, paid: 0, due: 0 });
    expect((await o.credit(a.id, 1)).status).toBe(400);
    expect((await o.sql`select detail from audit_log where action = 'invoice.credit' and entity_id = ${a.id} order by id`)[0]!.detail)
      .toMatchObject({ invoice: a.code, amount: 120_000, reason: "Two tins dented" });
    expect((await o.manager("POST", `/api/sales/${b.id}/refund`, { ...body, id: randomUUID(), method: "bank", lines: [{ lineId: (await o.read(b.id)).sold[0]!.id, qty: 1_000 }] })).body.code).toBe("not_paid");
  });

  it("stays right when payments, credits and new invoices arrive together", async () => {
    const customer = await o.customer();
    const invoices = await Promise.all([100, 200, 300, 400].map((n) => o.issued(customer, n)));
    const more = await Promise.all([1, 2].map(() => o.draft(customer, [o.line(50)])));
    // Someone whose payment is refused because the amount moved looks again and saves it.
    const pay = async (send: () => ReturnType<typeof o.pay>) => { for (;;) { const answer = await send(); if (answer.body.code !== "owed_changed") return answer; } };
    const answers = await Promise.all([
      ...invoices.map((i) => pay(() => o.pay(i.id, 150))), o.credit(invoices[0]!.id), o.credit(invoices[2]!.id), o.credit(invoices[2]!.id), pay(() => o.payAccount(customer, 35)),
      ...more.map((d) => o.office("POST", `/api/invoices/${d.id}/issue`, { version: 1 })),
    ]);
    // Everything is saved except the second credit of the same goods.
    expect(answers.map((a) => a.status).toSorted()).toEqual([200, 200, 201, 201, 201, 201, 201, 201, 201, 409]);
    const { open, advance, balance } = await o.account(customer);
    expect(balance).toBe((1_000 + 100 - 400 - 600 - 35) * 100);
    expect(open - advance).toBe(balance);
  });
});

it("comes to the core's balance after a long, mixed history", async () => {
  const customers = await Promise.all([1, 2, 3].map(() => o.customer()));
  let seed = 11;
  const upTo = (n: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % (n + 1); };
  const invoices: Record<string, string[]> = {};
  for (let step = 0; step < 90; step++) {
    const customer = customers[upTo(2)]!;
    const mine = (invoices[customer] ??= []);
    const some = mine[upTo(Math.max(0, mine.length - 1))];
    const what = upTo(6);
    if (what <= 1 || !some) mine.push((await o.issued(customer, 1 + upTo(900))).id);
    else if (what === 2) await o.pay(some, 1 + upTo(900));
    else if (what === 3) await o.payAccount(customer, 1 + upTo(900));
    else if (what === 4) await o.credit(some, 1 + upTo(400));
    else await o.manager("POST", `/api/customers/${customer}/payments`, { id: randomUUID(), method: "adjust", amount: (upTo(1) || -1) * (1 + upTo(20_000)), note: "Correction" });
    const { open, advance, balance } = await o.account(customer);
    expect(open - advance).toBe(balance);
    expect(Math.min(open, advance)).toBe(0);
  }
  // The report adds up to the same thing for everyone together.
  const report = (await o.owner("GET", "/api/aging?from=2020-01-01&to=2040-01-01")).body as Aging;
  const [total] = await o.sql<{ n: number }[]>`select sum(customer_balance(id))::bigint as n from customers`;
  expect(report.rows.flatMap((r) => r.ages).reduce((a, b) => a + b, 0) - report.advances!).toBe(total!.n);
}, 60_000);

it("writes a statement whose balances meet, from one day to another", async () => {
  const customer = await o.customer();
  const a = await o.issued(customer, 100);
  await o.pay(a.id, 30, { note: "Slip 88" });
  await o.credit(a.id, 500);
  const read = async (from: string, to: string) => (await o.office("GET", `/api/accounts/${customer}/statement?from=${from}&to=${to}`)).body as Statement;
  const all = await read("2020-01-01", "2040-01-01");
  expect(all).toMatchObject({ opening: 0, closing: 2_000 });
  expect(all.entries.map((e) => [e.kind, e.code, e.amount, e.note])).toEqual([["invoice", a.code, 10_000, ""], ["payment", a.code, -3_000, "Slip 88"], ["credit", a.code, -5_000, "Came back"]]);
  expect(await read("2039-01-01", "2040-01-01")).toMatchObject({ opening: 2_000, closing: 2_000, entries: [] });
  expect(await read("2020-01-01", "2020-12-31")).toMatchObject({ opening: 0, closing: 0, entries: [] });
});

it("keeps every statement day when the time zone changes", async () => {
  const customer = await o.customer();
  const settings = await o.must(o.owner("GET", "/api/settings"), 200);
  const days = async () => ((await o.office("GET", `/api/accounts/${customer}/statement?from=2020-01-01&to=2090-01-01`)).body as Statement).entries.map((e) => e.day);
  try {
    const a = await o.issued(customer, 100);
    await o.must(o.pay(a.id, 30));
    await o.must(o.credit(a.id, 500));
    const before = await days();
    expect(new Set(before)).toEqual(new Set([a.issuedOn]));
    // Between them these two are always on different days.
    for (const timezone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      await o.must(o.owner("PUT", "/api/settings", { ...settings, timezone }), 200);
      expect(await days()).toEqual(before);
    }
  } finally { await o.owner("PUT", "/api/settings", settings); }
});

it("shows what needs doing today, and how old the debts are", async () => {
  const customer = await o.customer(100_000_000, "Late Payers & Co");
  try {
    await o.setNow("2035-01-05T06:00:00Z");
    const old = await o.issued(customer, 500, { dueDays: 10 });
    await o.setNow("2035-02-10T06:00:00Z");
    const recent = await o.issued(customer, 300, { dueDays: 14 });
    const soon = await o.quote(customer, [o.line(70)], { quotedOn: "2035-02-01", validUntil: "2035-02-14" });
    const later = await o.quote(customer, [o.line(80)], { quotedOn: "2035-02-01", validUntil: "2035-03-14" });
    const agreed = await o.quote(customer, [o.line(90)], { quotedOn: "2035-02-01", validUntil: "2035-03-14" });
    for (const [q, status] of [[soon, "sent"], [later, "sent"], [agreed, "accepted"]] as const) await o.must(o.office("POST", `/api/quotes/${q.id}/status`, { status, version: 1 }), 200);
    const draft = await o.draft(customer, [o.line(5)]);
    await o.pay(old.id, 100);
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const today = (await o.office("GET", "/api/today")).body as Today;
    expect(ids(today.overdue)).toContain(old.id);
    expect(ids(today.overdue)).not.toContain(recent.id);
    expect(today.overdue.find((i) => i.id === old.id)).toMatchObject({ due: 40_000, dueOn: "2035-01-15" });
    expect([ids(today.expiring), ids(today.accepted)]).toEqual([[soon.id], [agreed.id]]);
    expect(ids(today.draftInvoices)).toContain(draft.id);
    expect(today.month.invoiced).toBe(30_000);
    const open = (await o.office("GET", "/api/invoices?q=late")).body.rows;
    expect(ids(open)).toEqual([recent.id, old.id]);

    const aged = async () => ((await o.manager("GET", "/api/aging?from=2035-01-01&to=2035-02-28")).body as Aging).rows.find((r) => r.customerId === customer)!.ages.map((n) => n / 100);
    expect(await aged()).toEqual([300, 400, 0, 0, 0]);
    await o.setNow("2035-04-20T06:00:00Z");
    expect(await aged()).toEqual([0, 0, 300, 0, 400]);
  } finally { await o.setNow(); }
});
