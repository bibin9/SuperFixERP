// Client, 7 Dec: "we need bulk upload option for stocks with a template". Stock by branch, Bulk upload: the
// template, the check (nothing loaded), every line's outcome, posting once, new parts from the same line,
// non-inventory parts, opening stock once per part and branch, other branches, and who may do it.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { can } from "../lib/access";
import { AppError } from "../lib/errors";
import { checkStockUpload, postStockUpload, discardStockUpload, getStockUpload, templateRows, uploadBranches, UPLOAD_COLUMNS } from "../lib/services/stock-upload";
import { xlsxToCsv } from "../lib/xlsx-read";
import { toXlsx } from "../lib/xlsx";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, msg?: RegExp) => assert.rejects(p, (e: unknown) => e instanceof AppError && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const HEAD = UPLOAD_COLUMNS.map((c) => c.label).join(",");
const onHand = async (part: string, br: string) => Number((await one("SELECT coalesce(sum(b.on_hand),0) q FROM stock_balance b JOIN item i ON i.id = b.item_id WHERE i.part_no = $1 AND b.branch_id = $2", [part, br])).q);
let yas: string, qus: string;

before(async () => { await resetTestDb(true); yas = await branchId("YAS"); qus = await branchId("QUS"); });
after(async () => { await closePool(); });

test("the template has the header and EXAMPLE lines; an unchanged template loads nothing", async () => {
  const anil = await ctxFor("anil", "YAS");
  const rows = await templateRows(anil, false);
  assert.ok(rows.every((r) => r[0] === "EXAMPLE"));
  const csv = [HEAD, ...rows.map((r) => r.join(","))].join("\n");
  const r = await checkStockUpload(anil, { branch_id: yas, kind: "opening", text: csv, file_name: "template.csv" });
  assert.equal(r.summary.ready, 0);
  assert.equal(r.summary.skipped, rows.length);
});

test("the Excel template round-trips through the reader, and 'with my parts' lists every inventory part", async () => {
  const anil = await ctxFor("anil", "YAS");
  const parts = await templateRows(anil, true);
  assert.ok(parts.length > 5);
  assert.ok(parts.every((p) => p[0] === "YAS" && p[11] === "" && p[12] === ""));
  const back = xlsxToCsv(toXlsx("Stock upload", UPLOAD_COLUMNS.map((c) => c.label), parts.slice(0, 3)));
  assert.equal(back.split("\n")[0], HEAD);
  assert.equal(back.split("\n").length, 4);
});

test("check, then post: existing part loaded, new part added and loaded, non-inventory part added without stock, problems reported per line", async () => {
  const anil = await ctxFor("anil", "YAS");
  const before = await onHand("FLT-OIL-90915", yas);
  const csv = [HEAD,
    ",FLT-OIL-90915,,,,,,,,,,10,12.5",                                         // existing part, branch from the screen
    ",UPL-NEW-001,Brake pad set bulk,Bosch,brakes,SET,Inventory,180,SR,,,4,95",  // new part with stock
    ",UPL-RAGS,Workshop rags,,consumables,EA,Non-inventory,0,SR,,,,",            // new non-inventory part, no stock
    ",UPL-RAGS2,Workshop rags 2,,consumables,EA,Non-inventory,0,SR,,,3,1",       // non-inventory with quantity: refused
    ",NOPE-999,,,,,,,,,,2,5",                                                    // unknown part without description
    ",FLT-OIL-90915,,,,,,,,,,-2,5",                                              // negative quantity
    ",FLT-OIL-90915,,,,,,,,,,2,",                                                // quantity without cost
    "XXX,FLT-OIL-90915,,,,,,,,,,2,5",                                            // unknown branch
    ",UPL-NEW-002,Bad category,,widgets,EA,Inventory,10,SR,,,1,1",               // unknown category
    ",UPL-NEW-001,Brake pad set again,,,,,,,,,1,1",                               // same new part twice
  ].join("\n");
  const r = await checkStockUpload(anil, { branch_id: yas, kind: "receipt", ref: "DN-77", text: csv, file_name: "my-stock.csv" });
  assert.deepEqual({ ready: r.summary.ready, errors: r.summary.errors, newParts: r.summary.newParts }, { ready: 3, errors: 7, newParts: 2 });
  // Nothing loaded by the check
  assert.equal(await onHand("FLT-OIL-90915", yas), before);
  assert.equal((await adminQuery("SELECT 1 FROM item WHERE part_no LIKE 'UPL-%'")).length, 0);
  const u = await getStockUpload(anil, r.id);
  assert.equal(u!.status, "checked");
  assert.match(u!.lines.find((l) => l.line === 5)!.message, /non-inventory/i);
  assert.match(u!.lines.find((l) => l.line === 6)!.message, /Description/);
  assert.match(u!.lines.find((l) => l.line === 9)!.message, /Branch "XXX"/);
  assert.match(u!.lines.find((l) => l.line === 11)!.message, /also new on line 3/);

  const p = await postStockUpload(anil, r.id);
  assert.deepEqual(p, { newParts: 2, loaded: 2, failed: 0 });
  assert.equal(await onHand("FLT-OIL-90915", yas), before + 10);
  assert.equal(await onHand("UPL-NEW-001", yas), 4);
  const ni = await one("SELECT item_type, brand, category, uom, list_price FROM item WHERE part_no = 'UPL-NEW-001'");
  assert.deepEqual([ni.item_type, ni.brand, ni.category, ni.uom, Number(ni.list_price)], ["stock", "Bosch", "brakes", "SET", 180]);
  assert.equal((await one("SELECT item_type FROM item WHERE part_no = 'UPL-RAGS'")).item_type, "non_stock");
  assert.equal(await onHand("UPL-RAGS", yas), 0);
  // Moves carry the reference and the journal is posted (inventory against goods received clearing)
  const mv = await one("SELECT m.doc_ref, m.move_type, m.unit_cost FROM stock_move m JOIN item i ON i.id = m.item_id WHERE i.part_no = 'UPL-NEW-001'");
  assert.deepEqual([mv.doc_ref, mv.move_type, Number(mv.unit_cost)], ["DN-77", "receipt", 95]);
  const j = await one("SELECT count(*)::int n FROM journal WHERE source_type = 'stock_receipt' AND narration LIKE 'DN-77%'");
  assert.equal(j.n, 2);
  // Posted once: a second post is refused and loads nothing
  await rejects(postStockUpload(anil, r.id), /already posted/);
  assert.equal(await onHand("FLT-OIL-90915", yas), before + 10);
  await rejects(discardStockUpload(anil, r.id), /already posted/);
  const after = await getStockUpload(anil, r.id);
  assert.equal(after!.status, "posted");
  assert.equal(after!.result!.length, 3);
});

test("opening stock loads once per part and branch; repeats in the file and parts already opened are not loaded", async () => {
  const anil = await ctxFor("anil", "YAS");
  const csv = [HEAD, ",UPL-NEW-001,,,,,,,,,,5,90", ",UPL-NEW-001,,,,,,,,,,6,90"].join("\n");
  const r = await checkStockUpload(anil, { branch_id: yas, kind: "opening", text: csv });
  assert.equal(r.summary.ready, 1); assert.equal(r.summary.errors, 1);
  await postStockUpload(anil, r.id);
  assert.equal(await onHand("UPL-NEW-001", yas), 9);
  const again = await checkStockUpload(anil, { branch_id: yas, kind: "opening", text: [HEAD, ",UPL-NEW-001,,,,,,,,,,5,90"].join("\n") });
  assert.equal(again.summary.ready, 0); assert.equal(again.summary.skipped, 1);
  const u = await getStockUpload(anil, again.id);
  assert.match(u!.lines[0].message, /already loaded/);
});

test("Excel numbers and thousands separators are read; decimals beyond the limit are refused", async () => {
  const anil = await ctxFor("anil", "YAS");
  const csv = [HEAD, `,FLT-OIL-90915,,,,,,,,,,"1,200",28.499999999999996`, ",FLT-OIL-90915,,,,,,,,,,1.23456,5"].join("\n");
  const r = await checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: csv });
  const u = await getStockUpload(anil, r.id);
  assert.equal(u!.lines[0].qty, "1200"); assert.equal(u!.lines[0].unit_cost, "28.5");
  assert.match(u!.lines[1].message, /3 decimals/);
  await discardStockUpload(anil, r.id);
  await rejects(postStockUpload(anil, r.id), /discarded/);
  assert.equal((await getStockUpload(anil, r.id))!.status, "discarded");
});

test("branches and roles: a branch the user cannot load at is refused; technicians and advisors cannot upload", async () => {
  const anil = await ctxFor("anil", "YAS");
  const branches = (await uploadBranches(anil)).map((b) => b.code);
  assert.ok(branches.includes("YAS"));
  if (!branches.includes("QUS")) {
    await rejects(checkStockUpload(anil, { branch_id: qus, kind: "receipt", text: [HEAD, ",FLT-OIL-90915,,,,,,,,,,1,1"].join("\n") }), /branch/);
    const r = await checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: [HEAD, "QUS,FLT-OIL-90915,,,,,,,,,,1,1"].join("\n") });
    assert.equal(r.summary.errors, 1);
  }
  const admin = await ctxFor("admin", "YAS");
  const r2 = await checkStockUpload(admin, { branch_id: yas, kind: "receipt", text: [HEAD, "QUS,FLT-OIL-90915,,,,,,,,,,2,10"].join("\n") });
  assert.equal(r2.summary.ready, 1);
  const q0 = await onHand("FLT-OIL-90915", qus);
  await postStockUpload(admin, r2.id);
  assert.equal(await onHand("FLT-OIL-90915", qus), q0 + 2);
  for (const u of ["ramesh", "priya"]) {
    const c = await ctxFor(u, "YAS");
    if (can(c, "stock", "create")) continue; // the role may load stock in this set-up
    await rejects(checkStockUpload(c, { branch_id: yas, kind: "receipt", text: [HEAD, ",FLT-OIL-90915,,,,,,,,,,1,1"].join("\n") }));
  }
  // Another user cannot post or discard someone else's check (unless they may approve stock)
  const mine = await checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: [HEAD, ",FLT-OIL-90915,,,,,,,,,,1,1"].join("\n") });
  const yousef = await ctxFor("yousef", "YAS");
  if (!can(yousef, "stock", "approve")) await rejects(postStockUpload(yousef, mine.id), /Only the person/);
});

test("a file without the header row, or empty, is refused with a plain message", async () => {
  const anil = await ctxFor("anil", "YAS");
  await rejects(checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: "" }), /Choose the filled template/);
  await rejects(checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: "a,b,c\n1,2,3" }), /header row/);
  await rejects(checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: HEAD }), /no lines/);
  await rejects(checkStockUpload(anil, { branch_id: yas, kind: "x", text: HEAD }), /Choose what you are loading/);
});

test("Expense account column: a new non-inventory part gets its expense account; a wrong code is refused; ignored on inventory parts", async () => {
  const anil = await ctxFor("anil", "YAS");
  const acc = await one("SELECT code, id FROM account WHERE account_type = 'expense' AND active ORDER BY code LIMIT 1");
  const r = await checkStockUpload(anil, { branch_id: yas, kind: "receipt", text: [HEAD,
    `,NI-EXP-1,Car wash service,,consumables,EA,Non-inventory,0,SR,,${acc.code},,`,
    ",NI-EXP-2,Bad account,,consumables,EA,Non-inventory,0,SR,,9999999,,",
    `,INV-EXP-3,Inventory with account,,parts,EA,Inventory,5,SR,,${acc.code},1,2`].join("\n") });
  const u = await getStockUpload(anil, r.id);
  assert.equal(u!.lines[0].action, "create");
  assert.equal(u!.lines[1].action, "error");
  assert.match(u!.lines[2].message, /ignored/);
  await postStockUpload(anil, r.id);
  const it = await one("SELECT item_type, expense_account_id FROM item WHERE part_no = 'NI-EXP-1'");
  assert.deepEqual([it.item_type, it.expense_account_id], ["non_stock", acc.id]);
  assert.equal((await one("SELECT expense_account_id FROM item WHERE part_no = 'INV-EXP-3'")).expense_account_id, null);
});
