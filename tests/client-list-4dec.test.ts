// Client list, 4 Dec: transaction types in the global search, Import Declaration Number on imports, brand and item
// group on sales and purchase lines, customer and item transaction history, Admin working in every branch.
import "./env";
import crypto from "node:crypto";
import fs from "node:fs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as pu from "../lib/services/purchasing";
import { inbox, act } from "../lib/services/workflow";
import { globalSearch } from "../lib/services/search";
import { itemTags, tagOf } from "../lib/services/item-tags";
import { customerTransactions, itemProfile } from "../lib/services/profile-history";
import { createEnquiry } from "../lib/services/enquiries";
import { addEnquiryLine, changeStatus } from "../lib/services/jobs";
import { recordQc } from "../lib/services/workshop";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { postInvoice, recordReceipt } from "../lib/services/billing";
import { loadCtx, canAnywhere, canSee } from "../lib/access";
import { withAnonTx } from "../lib/db";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let items: Record<string, string>, svc: Record<string, string>;

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
});
after(async () => { await closePool(); });

/** An order from the supplier, saved and received; returns the order and its receipt. */
async function receivedPo(user: string, branch: string, supplierId: string, f: Record<string, unknown> = {}) {
  const ctx = await ctxFor(user, branch);
  const po = await pu.createPo(ctx, { supplier_id: supplierId, ...f });
  await pu.addPoLine(ctx, po.id, { item_id: items["FLT-OIL-90915"], qty: "5", unit_price: "20" });
  if ((await pu.submitPo(ctx, po.id)) !== "approved") {
    const a = await ctxFor("admin", branch); for (const t of (await inbox(a)).filter((x) => x.doc_type === "purchase_order")) await act(a, t.task_id, "approved");
  }
  const pl = await one("SELECT id FROM po_line WHERE po_id = $1", [po.id]);
  const g = await pu.receiveGoods(ctx, po.id, { qty: { [pl.id]: "5" }, request_key: crypto.randomUUID() });
  return { ctx, po, grn: g, gl: (await one("SELECT id FROM grn_line WHERE grn_id = $1", [g.id])).id as string };
}

test("Import Declaration Number: only for a supplier abroad; the bill takes the order's number", async () => {
  const local = await id("supplier", "code = $1", ["AGMC"]);
  await adminQuery("INSERT INTO supplier (code, name_en, country_code, payment_terms_days) VALUES ('IMPDE', 'German Parts GmbH', 'DE', 30)");
  const foreign = await id("supplier", "code = $1", ["IMPDE"]);
  const anil = await ctxFor("anil", "YAS");
  // A UAE supplier: refused, with the reason; the order itself is not made.
  await rejects(pu.createPo(anil, { supplier_id: local, import_declaration_no: "101-2026-55" }), "validation", /imports only/);
  // Abroad: kept on the order, changed later, audited.
  const { po, gl } = await receivedPo("anil", "YAS", foreign, { import_declaration_no: " 101-2026-55 " });
  assert.equal((await one("SELECT import_declaration_no n FROM purchase_order WHERE id = $1", [po.id])).n, "101-2026-55");
  await pu.setPoImportDeclaration(anil, po.id, "101-2026-77");
  assert.equal((await one("SELECT import_declaration_no n FROM purchase_order WHERE id = $1", [po.id])).n, "101-2026-77");
  assert.ok(await one("SELECT 1 x FROM audit_log WHERE entity = 'purchase_order' AND entity_id = $1 AND action = 'import_declaration'", [po.id]));
  const info = await pu.supplierImportInfo(anil, foreign, po.docNo);
  assert.deepEqual(info, { isImport: true, declarationNo: "101-2026-77" });
  assert.equal((await pu.supplierImportInfo(anil, local)).isImport, false);
  // The bill, typed without a number, takes the order's.
  const bill = await pu.createBill(await ctxFor("admin", "YAS"), { supplier_id: foreign, supplier_invoice_no: "DE-INV-1", invoice_date: "2026-12-04", lines: [{ grn_line_id: gl, qty: "5", unit_price: "20" }] });
  assert.equal((await one("SELECT import_declaration_no n FROM supplier_bill WHERE id = $1", [bill.id])).n, "101-2026-77");
  // A local supplier's order cannot be given one afterwards either.
  const lp = await pu.createPo(anil, { supplier_id: local });
  await rejects(pu.setPoImportDeclaration(anil, lp.id, "X-1"), "validation", /imports only/);
  await rejects(pu.setPoImportDeclaration(await ctxFor("ramesh", "YAS"), po.id, "X-2"), "forbidden");
});

test("global search lists every transaction type under its own name, and a type's name opens its list", async () => {
  const local = await id("supplier", "code = $1", ["AGMC"]);
  const { grn } = await receivedPo("anil", "YAS", local);
  const admin = await ctxFor("admin", "YAS");
  const byGrn = await globalSearch(admin, grn.docNo);
  assert.ok(byGrn.some((r) => r.type === "Goods received note" && r.label === grn.docNo && r.href.startsWith("/purchasing/")));
  const types = await globalSearch(admin, "payment voucher");
  assert.ok(types.some((r) => r.type === "Transaction types" && r.label === "Payment voucher" && r.href === "/accounts/vouchers"));
  assert.ok((await globalSearch(admin, "grn")).some((r) => r.type === "Transaction types" && r.label === "Goods received note"));
  // A technician has no purchasing or accounting screens: neither the documents nor the types are offered.
  const tech = await ctxFor("ramesh", "YAS");
  assert.ok(!(await globalSearch(tech, grn.docNo)).some((r) => r.type === "Goods received note"));
  assert.ok(!(await globalSearch(tech, "payment voucher")).some((r) => r.type === "Transaction types"));
  // A branch user at another branch does not find YAS's receipt of goods (branch rows only).
  const sara = await ctxFor("sara", "QUS");
  assert.ok(!(await globalSearch(sara, grn.docNo)).some((r) => r.label === grn.docNo));
});

test("customer profile lists the enquiry, quotation, job card, invoice and payment, each opening its own screen", async () => {
  const priya = await ctxFor("priya", "YAS");
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, service_asked: "history test", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["OIL-QK"] });
  const q = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, q.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [q.id]);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const j = await createJobCard(priya, e.id, { odometer_in: "612345" });
  await changeStatus(priya, j.id, "in_progress");
  await changeStatus(priya, j.id, "quality_check");
  const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => r.code);
  await recordQc(await ctxFor("khalid", "YAS"), j.id, Object.fromEntries(codes.map((c) => [c, "done"])), {});
  const inv = await postInvoice(priya, j.id, crypto.randomUUID());
  const total = (await one("SELECT grand_total FROM sales_invoice WHERE id = $1", [inv.id])).grand_total;
  await recordReceipt(priya, { invoice_id: inv.id, method: "cash", amount: total, idempotency_key: crypto.randomUUID() });
  const rows = await customerTransactions(priya, cust);
  const kinds = new Set(rows.map((r) => r.kind));
  for (const k of ["Enquiry", "Quotation", "Job card", "Invoice", "Payment"]) assert.ok(kinds.has(k), `${k} listed`);
  assert.equal(rows.find((r) => r.kind === "Enquiry" && r.href === `/enquiries/${e.id}`)?.note, "history test");
  assert.ok(rows.some((r) => r.kind === "Job card" && r.href === `/jobs/${j.id}`));
  assert.ok(rows.some((r) => r.kind === "Invoice" && r.href === `/invoices/${inv.id}` && r.status === "paid"));
  // Each role sees only what its screens and field access allow: no invoice screen, no money documents; no selling
  // prices, no amounts; no customer screen, no history at all.
  for (const u of ["khalid", "ramesh", "anil", "yousef"]) {
    const k = await ctxFor(u, "YAS");
    const tr = await customerTransactions(k, cust).catch((e) => e);
    if (!canAnywhere(k, "customers", "view")) { assert.ok(tr instanceof AppError && tr.code === "forbidden", u); continue; }
    if (!canAnywhere(k, "invoices", "view")) assert.ok(!tr.some((r: { kind: string }) => ["Invoice", "Payment", "Credit note"].includes(r.kind)), u);
    if (!canSee(k, "selling_price")) assert.ok(!tr.some((r: { amount: string | null }) => r.amount), u);
  }
  // A branch user at another branch sees none of YAS's documents.
  const qus = await customerTransactions(await ctxFor("sara", "QUS"), cust);
  assert.ok(!qus.some((r) => r.branch === "YAS"));
});

test("item profile shows stock at each branch and inward and outward movements with their documents", async () => {
  const local = await id("supplier", "code = $1", ["AGMC"]);
  const { po, grn } = await receivedPo("anil", "YAS", local);
  const p = await itemProfile(await ctxFor("anil", "YAS"), items["FLT-OIL-90915"]);
  assert.equal(p.item.part_no, "FLT-OIL-90915");
  assert.ok(p.stock.some((s) => s.code === "YAS"));
  const inward = p.moves.find((m) => m.doc_ref === grn.docNo);
  assert.ok(inward && Number(inward.qty_in) === 5 && inward.href === `/purchasing/${po.id}`, "receipt opens its purchase order");
  assert.ok(p.docs.some((x) => x.kind === "Purchase order" && x.href === `/purchasing/${po.id}`));
  await rejects(itemProfile(await ctxFor("anil", "YAS"), crypto.randomUUID()), "not_found");
});

test("brand and item group come with the line, by item or by the line it came from", async () => {
  const anil = await ctxFor("anil", "YAS");
  const item = items["FLT-OIL-90915"];
  const it = await one("SELECT i.brand, coalesce(lv.name_en, i.category) grp FROM item i LEFT JOIN lookup_value lv ON lv.list = 'item_category' AND lv.code = i.category WHERE i.id = $1", [item]);
  const local = await id("supplier", "code = $1", ["AGMC"]);
  const { gl } = await receivedPo("anil", "YAS", local);
  const tags = await itemTags(anil, [item, gl, null, "not-an-id"]);
  assert.deepEqual(tags[item], { brand: it.brand, group: it.grp });
  assert.deepEqual(tagOf(tags, { grn_line_id: gl }), { brand: it.brand, group: it.grp });
  assert.equal(tagOf(tags, { item_id: null }), undefined);
});

test("Admin works in every branch: creates in the branch chosen at the top, corrects another branch's documents", async () => {
  const local = await id("supplier", "code = $1", ["AGMC"]);
  for (const code of ["QUS", "YAS", "HQ"]) {
    const a = await ctxFor("admin", code);
    assert.ok(a.allBranches);
    const po = await pu.createPo(a, { supplier_id: local });
    assert.equal((await one("SELECT branch_id FROM purchase_order WHERE id = $1", [po.id])).branch_id, await branchId(code));
  }
  // Working in HQ, the Admin changes a YAS order without switching.
  const yas = await pu.createPo(await ctxFor("anil", "YAS"), { supplier_id: local });
  const hqAdmin = await ctxFor("admin", "HQ");
  await pu.addPoLine(hqAdmin, yas.id, { item_id: items["FLT-OIL-90915"], qty: "2", unit_price: "10" });
  assert.equal(Number((await one("SELECT count(*) n FROM po_line WHERE po_id = $1", [yas.id])).n), 1);
  // An Admin login left with the Admin role at HQ only (older set-ups) is put right by migration 058.
  const uid = await id("app_user", "username = $1", ["admin"]);
  const role = await id("role", "code = $1", ["admin"]);
  await adminQuery("DELETE FROM user_branch_role WHERE user_id = $1", [uid]);
  await adminQuery("INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES ($1, $2, $3)", [uid, await branchId("HQ"), role]);
  const before = await withAnonTx((c) => loadCtx(c, uid, null));
  assert.equal(before?.allBranches, false);
  await adminQuery(fs.readFileSync(new URL("../db/migrations/058_admin_all_branches.sql", import.meta.url), "utf8"));
  const afterFix = await withAnonTx((c) => loadCtx(c, uid, null));
  assert.equal(afterFix?.allBranches, true);
  assert.deepEqual((await adminQuery("SELECT branch_id FROM user_branch_role WHERE user_id = $1", [uid])).map((r) => r.branch_id), [null]);
});
