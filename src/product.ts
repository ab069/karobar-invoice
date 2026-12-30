import { fileURLToPath } from "node:url";
import type { Product } from "karobar-core/server";
import { accountRoutes } from "./accounts.ts";
import { documentRoutes, onSale } from "./documents.ts";

const path = (to: string) => fileURLToPath(new URL(to, import.meta.url));
/** The core's cashier is the office here. The core already lets them take customers' payments and use a drawer. */
const cashier = ["invoices.read", "invoices.write", "prices.type"];

export const product: Product = {
  webRoot: path("../dist"),
  migrations: { name: "invoice", dir: path("../migrations") },
  roles: { cashier, manager: [...cashier, "prices.belowCost"] },
  onSale,
  routes: (app, sql) => {
    documentRoutes(app, sql);
    accountRoutes(app, sql);
  },
};
