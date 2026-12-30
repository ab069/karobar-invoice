import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Repeat, Today } from "../src/shared.ts";
import { openOffice, type Office } from "./shop.ts";

let o: Office;
beforeAll(async () => { o = await openOffice(); });
afterAll(() => o.close());

const at = (day: string) => o.setNow(`${day}T07:00:00Z`);
const repeat = async (day: number, over: object = {}): Promise<Repeat> =>
  o.must(o.office("POST", "/api/repeats", { ...o.invoiceBody(await o.customer(), [o.line(100, { name: "Monthly service" })]), day, ...over }));
const run = (who = o.office) => who("POST", "/api/repeats/run");
const months = async (r: Repeat) => (await o.sql<{ day: string }[]>`select repeat_on::text as day from invoices where repeat_id = ${r.id} order by repeat_on`).map((x) => x.day);
const change = async (r: Repeat, over: object, who = o.office) => {
  const { customerId, lines, discount, notes, ownTerms, dueDays, day, active, version, total } = (await o.office("GET", `/api/repeats/${r.id}`)).body as Repeat;
  return who("PUT", `/api/repeats/${r.id}`, { customerId, lines, discount, notes, ownTerms, dueDays, day, active, version, expectedTotal: total, ...over });
};

describe("repeating invoices", () => {
  it("writes one draft a month, on the last day of a short one, and never issues it", async () => {
    await at("2041-01-15");
    const r = await repeat(31, { notes: "Thank you" });
    expect(r.nextOn).toBe("2041-01-31");
    await run();
    expect(await months(r)).toEqual([]);
    for (const day of ["2041-01-31", "2041-01-31", "2041-02-27", "2041-02-28", "2041-03-01", "2041-03-31", "2041-04-30"]) { await at(day); await run(); }
    expect(await months(r)).toEqual(["2041-01-31", "2041-02-28", "2041-03-31", "2041-04-30"]);
    const [invoice] = await o.sql<{ id: string }[]>`select id from invoices where repeat_id = ${r.id} limit 1`;
    expect(await o.read(invoice!.id)).toMatchObject({ code: null, total: 10_000, notes: "Thank you", repeatId: r.id });
    expect((await o.account(r.customerId)).balance).toBe(0);
  });

  it("writes it once when several people open the app together", async () => {
    await at("2042-05-01");
    const all = await Promise.all([1, 1, 1].map((day) => repeat(day)));
    const runs = await Promise.all([o.office, o.manager, o.owner, o.office, o.manager].map(run));
    expect(runs.every((r) => r.status === 200)).toBe(true);
    for (const r of all) expect(await months(r)).toEqual(["2042-05-01"]);
  });

  it("catches up when nobody opened the app for some months", async () => {
    await at("2043-01-10");
    const r = await repeat(12);
    await at("2043-04-11");
    await run();
    expect(await months(r)).toEqual(["2043-01-12", "2043-02-12", "2043-03-12"]);
  });

  it("does not write a draft again after someone deletes it", async () => {
    await at("2044-01-05");
    const r = await repeat(5);
    await run();
    const [invoice] = await o.sql<{ id: string }[]>`select id from invoices where repeat_id = ${r.id}`;
    await o.must(o.office("DELETE", `/api/invoices/${invoice!.id}?version=1`), 200);
    await run();
    expect(await months(r)).toEqual([]);
  });

  it("keeps to one a month when the day is moved, loses none that was due, and starts from today after a pause", async () => {
    await at("2045-01-10");
    const r = await repeat(10);
    await run();
    expect((await change(r, { day: 20 })).body.nextOn).toBe("2045-02-20");
    await at("2045-02-21");
    // Due yesterday and not written yet: the edit writes it first, as it was.
    expect((await change(r, { day: 25 })).body.nextOn).toBe("2045-03-25");
    expect(await months(r)).toEqual(["2045-01-10", "2045-02-20"]);
    expect((await change(r, { active: false })).body.active).toBe(false);
    await at("2045-06-26");
    await run();
    expect((await change(r, { active: true })).body.nextOn).toBe("2045-07-25");
    await run();
    expect(await months(r)).toHaveLength(2);
    const log = await o.sql`select detail from audit_log where action = 'repeat.update' and entity_id = ${r.id} order by id`;
    expect(log.at(-1)!.detail).toMatchObject({ from: { active: false }, to: { active: true } });
  });

  it("still bills this month when the day is moved to one that has gone by", async () => {
    await at("2047-01-20");
    const r = await repeat(20);
    await run();
    await at("2047-02-15");
    expect((await change(r, { day: 10 })).body.nextOn).toBe("2047-02-15");
    await run();
    expect(await months(r)).toEqual(["2047-01-20", "2047-02-15"]);
    expect((await o.office("GET", `/api/repeats/${r.id}`)).body.nextOn).toBe("2047-03-10");
  });

  it("says which month each draft is for when it catches up", async () => {
    await at("2048-01-04");
    const r = await repeat(5);
    await at("2048-03-06");
    await run();
    const today = (await o.office("GET", "/api/today")).body as Today;
    expect(today.draftInvoices.filter((i) => i.repeatId === r.id).map((i) => i.repeatOn).toSorted()).toEqual(["2048-01-05", "2048-02-05", "2048-03-05"]);
  });

  it("bills with the tax an item has now, at the price that was agreed", async () => {
    await at("2049-01-04");
    const filter = await o.item({ name: "Filter", price: 10_000, cost: 5_000, taxRate: 0 });
    const r = await repeat(5, { lines: [{ itemId: filter.id, qty: 1_000, price: 9_000 }], expectedTotal: 9_000 });
    await o.must(o.manager("PATCH", `/api/items/${filter.id}`, { taxRate: 18_000, price: 12_000 }), 200);
    await at("2049-01-05");
    await run();
    const [made] = await o.sql<{ id: string }[]>`select id from invoices where repeat_id = ${r.id}`;
    const draft = await o.read(made!.id);
    expect(draft.lines[0]).toMatchObject({ taxRate: 18_000, price: 9_000 });
    expect((await o.issue(draft)).code).not.toBeNull();
  });

  it("is saved once when the answer got lost, and refuses an edit of something older", async () => {
    await at("2046-01-01");
    const body = { ...o.invoiceBody(await o.customer(), [o.line(10)]), day: 7 };
    for (let i = 0; i < 2; i++) expect((await o.office("POST", "/api/repeats", body)).status).toBe(201);
    expect((await o.office("POST", "/api/repeats", { ...body, day: 8 })).body.code).toBe("already_saved");
    const r = (await o.office("GET", `/api/repeats/${body.id}`)).body as Repeat;
    await change(r, { notes: "New" });
    expect((await change(r, { notes: "Old screen", version: 1 })).body.code).toBe("changed");
    for (const day of [0, 32]) expect((await o.office("POST", "/api/repeats", { ...body, id: randomUUID(), day })).status).toBe(400);
  });
});
