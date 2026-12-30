import { missingUrdu } from "karobar-core/testing";
import { expect, it } from "vitest";
import { ages } from "../src/shared.ts";
import { labels, urdu } from "../src/web/urdu.ts";

it("has Urdu for every phrase on screen", () => {
  const screens = ["main", "today", "documents", "editor", "money", "customers", "setup", "paper", "parts"].map((f) => `src/web/${f}.tsx`);
  expect(missingUrdu([...screens, "src/documents.ts", "src/accounts.ts", "src/shared.ts"], urdu)).toEqual([]);
  // These reach the screen through a variable, where the reader above can't see them.
  expect([...ages, "Open", "Drafts", "Credit", "Advance paid back"].filter((phrase) => !urdu[phrase])).toEqual([]);
  expect(Object.keys(labels).filter((key) => !urdu[key])).toEqual([]);
});
