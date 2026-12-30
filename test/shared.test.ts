import { describe, expect, it } from "vitest";
import { addDays, ageOf, type Charge, invoiceCode, invoiceState, monthlyOn, priceDoc, quoteState, type Receipt, settle, underList } from "../src/shared.ts";

const invoice = (id: string, total: number, credited = 0): Charge => ({ id, total, credited });
const paid = (amount: number, invoiceId: string | null = null): Receipt => ({ amount, invoiceId });
/** What each charge still owes, then the advance. */
const dues = (charges: Charge[], receipts: Receipt[]) => {
  const done = settle(charges, receipts);
  return [...done.charges.map((c) => c.due), done.advance];
};

describe("settling a customer's account", () => {
  const [a, b, c] = [invoice("a", 100), invoice("b", 200), invoice("c", 300)];

  it("pays the oldest first when a payment names nothing", () => {
    expect(dues([a, b, c], [])).toEqual([100, 200, 300, 0]);
    expect(dues([a, b, c], [paid(150)])).toEqual([0, 150, 300, 0]);
    expect(dues([a, b, c], [paid(150), paid(150), paid(1)])).toEqual([0, 0, 299, 0]);
  });
  it("pays the invoice a payment names, and the oldest with the rest", () => {
    expect(dues([a, b, c], [paid(300, "c")])).toEqual([100, 200, 0, 0]);
    expect(dues([a, b, c], [paid(350, "c")])).toEqual([50, 200, 0, 0]);
    expect(dues([a, b, c], [paid(50, "b"), paid(80, "b")])).toEqual([100, 70, 300, 0]);
  });
  it("lets a named payment push an unnamed one on to the next invoice, in whichever order they came", () => {
    for (const receipts of [[paid(100), paid(100, "a")], [paid(100, "a"), paid(100)]]) expect(dues([a, b, c], receipts)).toEqual([0, 100, 300, 0]);
  });
  it("keeps what is over as an advance, and uses it on the next invoice", () => {
    expect(dues([a], [paid(250, "a")])).toEqual([0, 150]);
    expect(dues([a, b], [paid(250, "a")])).toEqual([0, 50, 0]);
    expect(dues([], [paid(40)])).toEqual([40]);
  });
  it("frees what was paid on an invoice that is credited afterwards", () => {
    expect(dues([invoice("a", 100, 100), b], [paid(100, "a")])).toEqual([0, 100, 0]);
    expect(dues([invoice("a", 100, 30), b], [paid(100, "a")])).toEqual([0, 170, 0]);
    expect(dues([invoice("a", 100, 100)], [paid(60)])).toEqual([0, 60]);
    expect(dues([invoice("a", 100, 40)], [])).toEqual([60, 0]);
  });

  it("always comes to the balance, never pays a charge twice over, and never owes and holds an advance together", () => {
    // A small repeatable generator, so a failure can be run again.
    let seed = 7;
    const upTo = (n: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % (n + 1); };
    for (let round = 0; round < 2_000; round++) {
      const charges = Array.from({ length: upTo(6) }, (_, i) => { const total = 1 + upTo(500); return invoice(String(i), total, upTo(2) === 0 ? upTo(total) : 0); });
      const receipts = Array.from({ length: upTo(8) }, () => paid(1 + upTo(400), upTo(1) && charges.length > 0 ? String(upTo(charges.length - 1)) : null));
      const { charges: done, advance } = settle(charges, receipts);
      const balance = charges.reduce((n, x) => n + x.total - x.credited, 0) - receipts.reduce((n, x) => n + x.amount, 0);
      const open = done.reduce((n, x) => n + x.due, 0);
      expect(open - advance).toBe(balance);
      expect(open === 0 || advance === 0).toBe(true);
      expect(done.every((x) => x.due >= 0 && x.paid >= 0 && x.paid + x.due === x.total - x.credited)).toBe(true);
    }
  });
});

describe("dates", () => {
  it("falls on the last day of a month that is too short", () => {
    expect(monthlyOn("2027-01-31", 31)).toBe("2027-01-31");
    expect(monthlyOn("2027-02-01", 31)).toBe("2027-02-28");
    expect(monthlyOn("2028-02-01", 30)).toBe("2028-02-29");
    expect(monthlyOn("2027-03-01", 31)).toBe("2027-03-31");
    expect(monthlyOn("2026-12-06", 5)).toBe("2027-01-05");
    expect(monthlyOn("2026-12-31", 30)).toBe("2027-01-30");
  });
  it("gives every month one day, for every day of the month", () => {
    for (let day = 1; day <= 31; day++) {
      const months = [];
      for (let on = monthlyOn("2027-01-01", day); months.length < 26; on = monthlyOn(addDays(on, 1), day)) months.push(on.slice(0, 7));
      expect(months).toEqual(Array.from({ length: 26 }, (_, i) => new Date(Date.UTC(2027, i, 1)).toISOString().slice(0, 7)));
    }
  });
  it("counts how late money is", () => {
    const today = "2027-03-31";
    expect(["2027-04-05", "2027-03-31", "2027-03-30", "2027-03-01", "2027-02-28", "2027-01-30", "2027-01-29", "2026-12-31", "2026-12-30"].map((d) => ageOf(d, today)))
      .toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4]);
  });
  it("names the state of a quote and an invoice from its dates and its money", () => {
    const quote = { validUntil: "2027-01-10" };
    expect(quoteState({ ...quote, status: "sent" }, "2027-01-10")).toBe("sent");
    expect(quoteState({ ...quote, status: "sent" }, "2027-01-11")).toBe("expired");
    expect(quoteState({ ...quote, status: "accepted" }, "2027-01-11")).toBe("accepted");
    const state = (over: object, today = "2027-01-10") => invoiceState({ dueOn: "2027-01-10", total: 100, credited: 0, paid: 0, due: 100, ...over }, today);
    expect([state({ dueOn: null }), state({}), state({ paid: 40, due: 60 }), state({ paid: 40, due: 60 }, "2027-01-11"), state({ paid: 100, due: 0 }, "2027-02-01"), state({ credited: 100, due: 0 })])
      .toEqual(["draft", "unpaid", "part", "overdue", "paid", "credited"]);
  });
});

it("prices a document, and says how far under the list price it went", () => {
  const line = { itemId: "x", name: "Rice", unit: "kg", taxRate: 18_000, qty: 2_500, price: 30_000, listPrice: 32_000 };
  const doc = { lines: [line, { ...line, itemId: null, price: 10_000, listPrice: null }], discount: 10_000 };
  expect(priceDoc({ ...doc, pricesIncludeTax: false })).toMatchObject({ subtotal: 100_000, tax: 16_200, total: 106_200 });
  expect(priceDoc({ ...doc, pricesIncludeTax: true })).toMatchObject({ total: 90_000 });
  expect(underList(doc.lines)).toBe(5_000);
  expect([invoiceCode(2026, 42), invoiceCode(2026, 12_345)]).toEqual(["INV-2026-0042", "INV-2026-12345"]);
});
