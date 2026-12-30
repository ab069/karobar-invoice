import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { priceDoc } from "../src/shared.ts";
import { accessible, fitsPhone, send, shot, signIn, signOut } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const customers = {
  zam: { id: randomUUID(), name: "Zam Zam Traders", phone: "0321 4455667", address: "Shop 14, Rail Bazaar, Faisalabad", creditLimit: 60_000_000 },
  crescent: { id: randomUUID(), name: "Crescent Public School", phone: "041 2612345", address: "Canal Road, Faisalabad", creditLimit: 100_000_000 },
  hina: { id: randomUUID(), name: "Hina Boutique", phone: "0300 8765432", address: "Kohinoor Plaza, Faisalabad", creditLimit: 5_000_000 },
};
const line = (name: string, qty: number, price: number, unit = "", taxRate = 0) => ({ itemId: null, name, unit, qty: qty * 1_000, price: price * 100, taxRate: taxRate * 1_000 });
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** A document as the editor sends it, with the total it would show. */
async function written(page: Page, customerId: string, lines: ReturnType<typeof line>[], over: Record<string, unknown> & { discount?: number } = {}) {
  const { pricesIncludeTax } = await (await page.request.get("/api/settings")).json() as { pricesIncludeTax: boolean };
  const { total } = priceDoc({ discount: 0, ...over, pricesIncludeTax, lines: lines.map((l) => ({ ...l, listPrice: null })) });
  return { id: randomUUID(), customerId, lines, discount: 0, notes: "", expectedTotal: total, ...over };
}
/** Writes and issues an invoice as if some days ago. */
async function past(page: Page, days: number, customerId: string, lines: ReturnType<typeof line>[], over: Record<string, unknown> = {}) {
  const body = await written(page, customerId, lines, { dueDays: 14, ...over });
  const { id } = body;
  await send(page, "/test/days-ago", { days });
  await send(page, "/invoices", body);
  await send(page, `/invoices/${id}/issue`, { version: 1 });
  await send(page, "/test/days-ago", { days: 0 });
  return id;
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page, "owner");
  for (const [code, name, role] of [["bilal", "Bilal", "cashier"], ["sana", "Sana", "manager"]]) await send(page, "/staff", { code, name, role, secret: "246810" });
  for (const c of Object.values(customers)) await send(page, "/customers", c);
  for (const [name, unit, price, cost, taxRate, stock] of [["Copier paper A4, 80 gsm", "ream", 1_450, 1_220, 18, 240], ["Copier paper legal, 80 gsm", "ream", 1_750, 1_480, 18, 90], ["Ledger register, 200 pages", "pc", 620, 430, 18, 150],
    ["Ball pens, box of 50", "box", 950, 700, 18, 60], ["Toner cartridge 85A", "pc", 4_800, 3_900, 18, 12]] as const) {
    await send(page, "/items", { name, unit, price: price * 100, cost: cost * 100, taxRate: taxRate * 1_000, stock: stock * 1_000, barcode: null, reorderLevel: 0, trackStock: true });
  }
  await past(page, 47, customers.zam.id, [line("Printed letterheads", 2_000, 14, "pc"), line("Business cards", 1_000, 9, "pc")]);
  await past(page, 20, customers.hina.id, [line("Shopping bags, printed", 500, 48, "pc")]);
  await send(page, "/quotes", await written(page, customers.crescent.id, [line("Annual report, 48 pages, colour", 300, 390, "pc")], { quotedOn: ago(3), validUntil: ago(-60) }));
  await page.close();
});

const link = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
const watch = (page: Page) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/40[0-9]/.test(m.text())) problems.push(m.text()); });
  return problems;
};
/** Adds an item from the shop's list to the document being written. */
async function addItem(page: Page, find: string, qty: string) {
  await page.getByLabel("Add an item, or type any work or goods").fill(find);
  await page.locator(".matches button").first().click();
  await page.locator(".entry-row").last().getByLabel(/^Quantity/).fill(qty);
}

test("the owner fills in the business, which is printed on every page", async ({ page }) => {
  await signIn(page, "owner");
  await link(page, "Settings");
  await page.getByLabel("Business name").fill("Noor Paper & Print");
  await page.getByLabel("Address", { exact: true }).fill("21 Karkhana Bazaar, Faisalabad");
  await page.getByLabel("Phone").fill("041 2644710");
  await page.getByLabel("Tax number").fill("1234567-8");
  await page.getByLabel("Prices already include tax").uncheck();
  await page.getByLabel("Message at the bottom of each page").fill("Thank you for your business.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  await page.getByLabel("Terms").fill("Pay by bank transfer to Noor Paper & Print, Example Bank, account 0000 1234567.\nWrite the invoice number on the slip.\nGoods can be returned within 7 days if unused.");
  await page.getByRole("button", { name: "Save these" }).click();
  await accessible(page);
  await shot(page, "settings");
});

test("a quote is agreed, invoiced, issued, part paid and credited", async ({ page, context }) => {
  const problems = watch(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1280, height: 900 });
  const dialog = page.getByRole("dialog");
  const copied = () => page.evaluate(() => navigator.clipboard.readText());

  await test.step("the office writes a quote", async () => {
    await signIn(page, "bilal");
    await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Today", "Quotes", "Invoices", "Customers", "Repeating", "Drawer"]);
    await expect(page.getByRole("heading", { name: /Overdue/ })).toBeVisible();
    await accessible(page);
    await link(page, "Quotes");
    await accessible(page);
    await page.getByRole("button", { name: "New quote" }).click();
    await page.getByLabel("Customer", { exact: true }).fill("Crescent");
    await page.getByRole("button", { name: /Crescent Public School/ }).click();
    await addItem(page, "paper a4", "40");
    await addItem(page, "register", "60");
    const row = page.locator(".entry-row").last();
    await row.getByLabel(/^Price/).fill("400");
    await expect(row).toContainText("List price Rs 620");
    await expect(row).not.toContainText("Below cost"); // The office doesn't see costs.
    await page.getByLabel("Add an item, or type any work or goods").fill("Delivery to the school");
    await page.keyboard.press("Enter");
    await page.locator(".entry-row").last().getByLabel(/^Price/).fill("2500");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Add an item, or type any work or goods")).toBeFocused();
    await accessible(page);
    const price = page.locator(".entry-row").nth(1).getByLabel(/^Price/);
    await price.fill("580");
    await page.getByLabel("Discount").fill("1300");
    await page.getByLabel("Notes for the customer").fill("Delivered to the store room behind the main gate.");
    await page.getByRole("heading", { level: 1 }).click();
    await shot(page, "editor");
    await price.fill("400");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("less than the goods cost");
    await price.fill("580");
    await page.getByRole("button", { name: "Save", exact: true }).click();
  });

  await test.step("the customer agrees", async () => {
    await expect(page.getByRole("heading", { name: /Quote Q-0002/ })).toContainText("Draft");
    await accessible(page);
    await page.getByRole("button", { name: "Copy message" }).click();
    await expect(page.getByText("Message copied")).toBeVisible();
    expect(await copied()).toMatch(/^Assalam o alaikum Crescent Public School\. Our quote Q-0002 is for Rs [\d,.]+ and holds until \d+ \w+ \d{4}\. Noor Paper & Print$/);
    await page.getByRole("button", { name: "Mark as sent" }).click();
    await page.getByRole("button", { name: "Customer accepted" }).click();
    await expect(page.getByRole("heading", { name: /Quote Q-0002/ })).toContainText("Accepted");
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await shot(page, "quote");
    await page.getByRole("button", { name: "Make the invoice" }).click();
  });

  await test.step("the invoice is issued", async () => {
    await expect(page.locator(".sheet").getByText("Draft, not issued")).toBeVisible();
    await page.getByRole("button", { name: "Issue this invoice" }).click();
    await expect(dialog).toContainText("can't be changed, only credited");
    await accessible(page);
    await shot(page, "issue");
    await dialog.getByRole("button", { name: "Issue", exact: true }).click();
    await expect(page.getByText(/Issued as INV-\d{4}-\d{4}/)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Unpaid");
    await expect(page.getByRole("button", { name: "Credit this invoice" })).toHaveCount(0);
    await accessible(page);
  });

  await test.step("part of it is paid", async () => {
    await page.getByRole("button", { name: "Take payment" }).click();
    await dialog.getByLabel("Amount received").fill("50000");
    await expect(dialog).toContainText("still to pay");
    await accessible(page);
    await shot(page, "pay");
    await dialog.getByLabel("Bank transfer").check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Part paid");
    await page.getByRole("button", { name: "Copy message" }).click();
    await expect.poll(copied).toMatch(/Thank you for your payment\. Rs [\d,.]+ is left on invoice INV-/);
    await signOut(page);
  });

  await test.step("a manager credits some of it", async () => {
    await signIn(page, "sana");
    await link(page, "Invoices");
    await accessible(page);
    await shot(page, "invoices");
    await page.getByRole("row", { name: /Crescent/ }).getByRole("button").click();
    await page.getByRole("button", { name: "Credit this invoice" }).click();
    await dialog.getByLabel("Only some of it").check();
    await dialog.getByLabel(/^Ledger register/).fill("61");
    await dialog.getByLabel("Reason").fill("10 registers had torn covers");
    await dialog.getByRole("button", { name: /^Credit/ }).click();
    await expect(dialog.getByRole("alert")).toContainText("no more than what is left");
    await dialog.getByLabel(/^Ledger register/).fill("10");
    await accessible(page);
    await shot(page, "credit");
    await dialog.getByRole("button", { name: /^Credit Rs/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".sheet")).toContainText("10 registers had torn covers");
    await accessible(page);
    await expect(page.locator(".toast")).toHaveCount(0);
    await shot(page, "invoice");
  });
  expect(problems).toEqual([]);
});

test("a late invoice is on the first page, and is paid from there", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "bilal");
  const late = page.getByRole("listitem").filter({ hasText: "Hina Boutique" });
  await expect(late).toContainText("6 days late");
  await expect(late).toContainText("Rs 24,000");
  await shot(page, "today");
  await late.getByRole("button", { name: /Take payment/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Amount received")).toHaveValue("24,000");
  await dialog.getByLabel("Amount received").fill("25000");
  await expect(dialog).toContainText("Kept as an advance");
  await dialog.getByLabel("Bank transfer").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(late).toHaveCount(0);
  await link(page, "Customers");
  await expect(page.getByRole("row", { name: /Hina/ })).toContainText("Paid ahead");
  await accessible(page);
  await page.getByRole("button", { name: "Zam Zam Traders" }).click();
  await expect(page.locator(".sheet")).toContainText("Statement");
  await accessible(page);
  await shot(page, "customer");
  await page.getByRole("button", { name: "Take payment" }).click();
  await accessible(page);
});

test("a repeating invoice writes one draft to check", async ({ page }) => {
  const day = new Date(Date.now() + 5 * 3_600_000).getUTCDate();
  await signIn(page, "bilal");
  await link(page, "Repeating");
  await accessible(page);
  await page.getByRole("button", { name: "New repeating invoice" }).click();
  await page.getByLabel("Customer", { exact: true }).fill("Zam");
  await page.getByRole("button", { name: /Zam Zam/ }).click();
  await page.getByLabel("Day of the month").fill(String(day));
  await page.getByLabel("Add an item, or type any work or goods").fill("Printer service, monthly");
  await page.keyboard.press("Enter");
  await page.locator(".entry-row").getByLabel(/^Price/).fill("8500");
  await accessible(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("row", { name: /Zam Zam/ })).toContainText("8,500");
  await shot(page, "repeating");
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await link(page, "Today");
    await expect(page.getByRole("button", { name: "Check it: Zam Zam Traders" })).toHaveCount(1);
  }
  await page.getByRole("button", { name: "Check it: Zam Zam Traders" }).click();
  const month = new Date(Date.now() + 5 * 3_600_000).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  await expect(page.getByText("Written from a repeating invoice.")).toContainText(month);
  await expect(page.locator(".sheet")).toContainText(month);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Notes for the customer").fill("Two visits this month");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog")).toContainText("Leave without saving?");
  await accessible(page);
  await page.getByRole("button", { name: "Stay here" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".sheet")).toContainText("Two visits this month");
  await page.getByRole("button", { name: "Delete draft" }).click();
  await accessible(page);
  await page.getByRole("dialog").getByRole("button", { name: "Delete draft" }).click();
  await link(page, "Invoices");
  await page.getByRole("button", { name: "Drafts" }).click();
  await expect(page.getByText("Nothing matches.")).toBeVisible();
});

test("a payment whose answer got lost is saved once", async ({ page, context }) => {
  await signIn(page, "bilal");
  await page.getByRole("button", { name: /^Take payment/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount received").fill("1000");
  await dialog.getByLabel("Bank transfer").check();
  await context.route("**/payments", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "Zam Zam" })).toContainText("Rs 36,000");
});

/** How many A4 pages a PDF has. */
const pages = (pdf: Buffer) => pdf.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g)?.length;

test("prints on A4, with its heading on every page and its totals in one piece", async ({ page }) => {
  const names = ["Flex banner, 6 by 3 feet", "Wedding cards with foil and envelope, Urdu text on the inside", "بینر برائے افتتاح", "Bill books, 100 leaves, two copies", "Stickers, round, 2 inch"];
  await signIn(page, "owner");
  const lines = (n: number) => Array.from({ length: n }, (_, i) => line(names[i % names.length]!, 1 + (i % 7), 350 + i * 25, "pc", i % 3 === 0 ? 0 : 18));
  const terms = "Pay by bank transfer to Noor Paper & Print, Example Bank, account 0000 1234567.\nWrite the invoice number on the slip.";
  const made = [];
  for (const [n, name] of [[3, "short"], [60, "long"]] as const) made.push([name, await past(page, 2, customers.crescent.id, lines(n), { discount: 50_000, ownTerms: terms, notes: "Colours as agreed on the sample." })] as const);
  for (const language of ["en", "ur"]) {
    if (language === "ur") {
      await page.getByRole("button", { name: "اردو" }).click();
      await page.reload();
    }
    for (const [name, id] of made) {
      await page.getByRole("navigation").getByRole("link").nth(2).click();
      const { code } = await (await page.request.get(`/api/invoices/${id}`)).json() as { code: string };
      await page.getByRole("button", { name: code }).click();
      await expect(page.locator(".sheet .paper")).toBeVisible();
      expect(await page.title()).toBe(`${code} Crescent Public School`);
      const pdf = await page.pdf({ preferCSSPageSize: true });
      if (process.env.SCREENSHOTS) await writeFile(`${process.env.SCREENSHOTS}/${name}-${language}.pdf`, pdf);
      expect(pdf.toString("latin1")).toMatch(/MediaBox\s*\[0 0 59[45]\.?\d* 84[12]/);
      if (name === "short") expect(pages(pdf)).toBe(1);
      else expect(pages(pdf)).toBeGreaterThan(1);
      // Only the page itself is printed, with nothing of the app around it.
      await page.emulateMedia({ media: "print" });
      await expect(page.getByRole("navigation")).toBeHidden();
      await expect(page.locator(".on-paper .paper")).toBeVisible();
      const style = (part: string, rule: "display" | "breakInside") => page.locator(`.on-paper ${part}`).first().evaluate((e, r) => getComputedStyle(e)[r], rule);
      expect([await style("thead", "display"), await style("tr", "breakInside"), await style(".closing", "breakInside")]).toEqual(["table-header-group", "avoid", "avoid"]);
      await page.emulateMedia({ media: null });
      await page.getByRole("button", { name: language === "en" ? "Back" : "واپس", exact: true }).click();
    }
  }
});

test("the reports show how late the money is", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "owner");
  await link(page, "Reports");
  await expect(page.getByRole("row", { name: /Zam Zam/ })).toContainText("36,000");
  await accessible(page);
  await shot(page, "reports");
  await link(page, "Activity");
  await expect(page.getByRole("row", { name: /Credited an invoice/ })).toContainText("torn covers");
  await shot(page, "activity");
  for (const name of ["Items", "Staff", "Drawer", "Activity"]) { await link(page, name); await accessible(page); }
});

test("the smaller jobs: copy and decline a quote, add a customer, put a balance right, print a statement", async ({ page }) => {
  const problems = watch(page);
  const dialog = page.getByRole("dialog");
  await signIn(page, "owner");
  await send(page, "/branches", { name: "Jhang Road" });
  await link(page, "Quotes");
  await page.getByRole("button", { name: "Q-0001" }).click();
  await page.getByRole("button", { name: "Copy to a new quote" }).click();
  await expect(page.locator(".entry-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Q-000[3-9]\s*Draft/);
  const pdf = await page.pdf({ preferCSSPageSize: true });
  if (process.env.SCREENSHOTS) await writeFile(`${process.env.SCREENSHOTS}/quote.pdf`, pdf);
  expect(pages(pdf)).toBe(1);
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await page.getByRole("button", { name: "Customer declined" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Declined");
  await accessible(page);

  await link(page, "Customers");
  await page.getByRole("button", { name: "Add customer" }).click();
  await accessible(page);
  await dialog.getByLabel("Name", { exact: true }).fill("Bismillah Tailors");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Correct balance" }).click();
  await dialog.getByLabel("They owe more").check();
  await dialog.getByLabel("Amount").fill("12500");
  await dialog.getByLabel("Owed since").fill(ago(100));
  await dialog.getByLabel("Reason").fill("From the old register");
  await accessible(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".sheet")).toContainText("From the old register");
  await expect(page.getByRole("term").filter({ hasText: "Earlier balance" })).toContainText(/overdue/i);
  await expect(page.locator(".sheet")).toContainText("Owed since");
  await accessible(page);
  const statement = await page.pdf({ preferCSSPageSize: true });
  if (process.env.SCREENSHOTS) await writeFile(`${process.env.SCREENSHOTS}/statement.pdf`, statement);
  expect(pages(statement)).toBe(1);

  await link(page, "Repeating");
  await page.getByRole("button", { name: "Zam Zam Traders" }).click();
  await page.getByLabel("Write a draft every month").uncheck();
  await accessible(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("row", { name: /Zam Zam/ })).toContainText("Paused");
  await link(page, "Reports");
  await page.getByLabel("Branch").first().selectOption({ label: "Jhang Road" });
  await expect(page.getByText("Nobody owes anything.")).toBeVisible();
  await accessible(page);
  expect(problems).toEqual([]);
});

test("works from what is true now, not from what the screen loaded", async ({ page, context }) => {
  const problems = watch(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => { window.print = () => { document.body.dataset.printed = document.querySelector(".sheet")!.textContent; }; });
  const dialog = page.getByRole("dialog");
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  await signIn(page, "owner");
  const madina = { id: randomUUID(), name: "Madina Stores", phone: "", address: "", creditLimit: 100_000_000 };
  await send(page, "/customers", madina);
  await send(page, "/items", { name: "Receipt roll", unit: "pc", price: 10_000, cost: 5_000, taxRate: 0, stock: 100_000, barcode: null, reorderLevel: 0, trackStock: true });
  const roll = (await (await page.request.get("/api/items")).json() as { id: string; name: string }[]).find((i) => i.name === "Receipt roll")!;
  const late = await past(page, 30, madina.id, [line("Posters", 1, 5_000)]);
  const pay = (amount: number, expected: number) => send(page, `/invoices/${late}/payments`, { id: randomUUID(), method: "bank", amount: amount * 100, note: "", expected: expected * 100 });
  const settings = await (await page.request.get("/api/settings")).json() as { shopName: string };

  await test.step("a message, a payment and a page to print", async () => {
    await page.reload();
    const task = page.getByRole("listitem").filter({ hasText: "Madina Stores" });
    await expect(task).toContainText("Rs 5,000");
    await pay(1_000, 5_000);
    await task.getByRole("button", { name: /^Copy message/ }).click();
    await expect.poll(copied).toContain("Rs 4,000");
    await task.getByRole("button", { name: /^Take payment/ }).click();
    await expect(dialog.getByLabel("Amount received")).toHaveValue("4,000");
    await pay(4_000 - 500, 4_000);
    await dialog.getByLabel("Bank transfer").check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText("may have saved this payment already");
    await expect(dialog.getByLabel("Amount received")).toHaveValue("500");
    await page.keyboard.press("Escape");
    await task.getByRole("button", { name: "Madina Stores" }).click();
    await expect(page.locator(".sheet")).toContainText("Rs 500");
    await pay(200, 500);
    await page.request.put("/api/settings", { data: { ...settings, shopName: "Another Name" }, headers: { "x-karobar": "1" } });
    await page.getByRole("button", { name: "Print or save as PDF" }).click();
    await expect.poll(() => page.evaluate(() => document.body.dataset.printed)).toContain("Rs 300");
    await page.reload();
    await link(page, "Invoices");
    await page.getByRole("row", { name: /Madina/ }).getByRole("button").click();
    await expect(page.locator(".sheet")).toContainText(settings.shopName);
    await expect(page.locator(".sheet")).not.toContainText("Another Name");
    await page.request.put("/api/settings", { data: settings, headers: { "x-karobar": "1" } });
  });

  await test.step("new dates never stand over old figures", async () => {
    let answer = () => {};
    const held = new Promise<void>((done) => { answer = done; });
    await link(page, "Customers");
    await page.getByRole("button", { name: "Madina Stores" }).click();
    await expect(page.locator(".sheet .paper")).toBeVisible();
    await context.route(/statement\?|aging\?/, async (route) => { await held; await route.continue(); });
    await page.getByLabel("From").fill("2020-01-01");
    await expect(page.locator(".sheet")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeDisabled();
    answer();
    await expect(page.locator(".sheet")).toContainText("1 Jan 2020");
    await context.unroute(/statement\?|aging\?/);
  });

  await test.step("the tax changes while an invoice is written", async () => {
    await page.getByRole("button", { name: "New invoice" }).click();
    await addItem(page, "receipt roll", "2");
    await expect(page.locator(".totals")).toContainText("Rs 200");
    await page.request.patch(`/api/items/${roll.id}`, { data: { taxRate: 18_000 }, headers: { "x-karobar": "1" } });
    await page.getByLabel("Terms").fill("Pay to the old account");
    await expect(page.getByText("These are not the terms in Settings.")).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("the tax has changed");
    await expect(page.locator(".entry-row")).toContainText("Tax was 0%");
    await expect(page.locator(".totals")).toContainText("Rs 236");
    await accessible(page);
    await shot(page, "total-changed");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".sheet")).toContainText("Rs 236");
  });

  await test.step("the last look waits for its warnings", async () => {
    let answer = () => {};
    const held = new Promise<void>((done) => { answer = done; });
    await context.route("**/api/items", async (route) => { await held; await route.continue(); });
    await page.getByRole("button", { name: "Issue this invoice" }).click();
    await expect(dialog).toContainText("Checking stock and prices");
    await expect(dialog.getByRole("button", { name: "Issue", exact: true })).toHaveCount(0);
    answer();
    await expect(dialog.getByRole("button", { name: "Issue", exact: true })).toBeVisible();
    await expect(dialog).toContainText("The terms on this invoice are not the ones in Settings.");
    await page.keyboard.press("Escape");
    await context.unroute("**/api/items");
    await context.route("**/api/items", (route) => route.abort());
    await page.getByRole("button", { name: "Issue this invoice" }).click();
    await expect(dialog).toContainText("could not be checked just now");
    await expect(dialog.getByRole("button", { name: "Issue", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await context.unroute("**/api/items");
  });

  await test.step("a draft's day is the shop's own, and a cut list says so", async () => {
    await context.route("**/api/today", async (route) => {
      const answer = await route.fetch();
      const body = await answer.json() as { draftInvoices: object[] };
      await route.fulfill({ response: answer, json: { ...body, draftInvoices: body.draftInvoices.map((i) => ({ ...i, madeAt: "2026-03-01T20:30:00Z" })) } });
    });
    await link(page, "Today");
    await expect(page.getByRole("listitem").filter({ hasText: "Madina Stores" }).filter({ hasText: "Draft" })).toContainText("2 Mar 2026");
    await context.unroute("**/api/today");
    await context.route("**/api/accounts?*", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...await answer.json() as object, count: 140 } });
    });
    await link(page, "Customers");
    await expect(page.getByText(/^Showing \d+ of 140\./)).toBeVisible();
    await context.unroute("**/api/accounts?*");
  });

  await test.step("moving a repeating invoice shows when the next draft comes", async () => {
    await link(page, "Repeating");
    await page.getByRole("button", { name: "New repeating invoice" }).click();
    for (const day of ["15", "31"]) await page.getByLabel("Day of the month").fill(day); // two, as one of them may be today's
    await expect(page.getByText(/^Next draft on \d+ \w+ \d{4}\./)).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await dialog.getByRole("button", { name: "Leave", exact: true }).click();
  });
  expect(problems.filter((p) => !p.includes("ERR_FAILED"))).toEqual([]);
});

test("fits a phone on every page, in both languages", async ({ page }) => {
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  await signIn(page, "owner");
  await fitsPhone(page);
  await page.getByRole("button", { name: "اردو" }).click();
  await fitsPhone(page);
  const nav = page.getByRole("navigation").getByRole("link");
  await nav.nth(0).click();
  await accessible(page);
  await shot(page, "phone-today-ur");
  await nav.nth(2).click();
  await page.locator(".rows .link").first().click();
  await expect(page.locator(".sheet .paper")).toBeVisible();
  expect(await wide()).toBe(390);
  await accessible(page);
  await shot(page, "phone-invoice-ur");
  await nav.nth(1).click();
  await page.locator(".title .primary").click();
  await page.locator(".add-line input").fill("paper");
  await page.locator(".matches button").first().click();
  expect(await wide()).toBe(390);
  await accessible(page);
  await shot(page, "phone-editor-ur");
  await page.getByRole("button", { name: "English" }).click();
  await nav.nth(3).click();
  await page.getByRole("button", { name: "Crescent Public School" }).click();
  await expect(page.locator(".sheet .paper")).toBeVisible();
  expect(await wide()).toBe(390);
  await page.locator(".sheet").evaluate((e) => e.scrollIntoView());
  await shot(page, "phone-customer");
});
