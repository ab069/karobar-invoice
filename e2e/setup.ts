import { serveForBrowser } from "karobar-core/testing";
import { product } from "../src/product.ts";

/** Adds a way to move the shop's calendar back, so a test can have an invoice that is late. Only this test server has it. */
export default () => serveForBrowser({
  ...product,
  routes: (app, sql) => {
    product.routes!(app, sql);
    app.post("/api/test/days-ago", { config: { permission: "settings.write" } }, async (req) => {
      const { days } = req.body as { days: number };
      await sql.unsafe(`create or replace function shop_today() returns date language sql stable as
        $$ select (now() at time zone (select timezone from settings))::date - ${Number(days)} $$`);
      return { days };
    });
  },
}, { code: "owner", name: "Ayesha" }, 4350);
