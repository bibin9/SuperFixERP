import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { APP_ROUTES } from "../lib/app-routes";
import { appRoutes } from "../scripts/gen-routes";
import { upFrom } from "../lib/back";

test("Back button: the screen list is current (run npx tsx scripts/gen-routes.ts after adding a screen)", () => {
  assert.deepEqual(APP_ROUTES, appRoutes());
});

test("Back button: goes up to the nearest real screen", () => {
  const id = "ac5ef616-2cf9-4f35-9039-8b3e2f6ebf87";
  assert.equal(upFrom(`/jobs/${id}`), "/jobs");
  assert.equal(upFrom(`/jobs/${id}/invoice`), `/jobs/${id}`);
  assert.equal(upFrom("/enquiries/new"), "/enquiries");
  assert.equal(upFrom(`/invoices/${id}/credit-note`), `/invoices/${id}`);
  assert.equal(upFrom(`/stock/items/${id}`), "/stock", "skips a path that is not a screen");
  assert.equal(upFrom("/search"), "/");
});

test("Back button: in both layouts, above every screen's content", () => {
  const layout = fs.readFileSync("app/(app)/layout.tsx", "utf8");
  assert.equal((layout.match(/<BackBar menu=\{menuPaths\} \/>/g) ?? []).length, 2);
});
