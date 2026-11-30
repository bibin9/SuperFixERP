// Must be imported first: points every test at its own database, never the dev database.
process.env.DB_NAME = process.env.TEST_DB_NAME || "superfix_test";
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { dbConfig } from "../lib/env";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { checkRule, luhnOk, ibanOk, ibanWithCheck, ruleForIdType, type Checked } from "../lib/rules";
import { keptRule } from "../lib/validate";
import * as hr from "../lib/services/hr";
import { createCustomer, updateCustomer, createVehicle } from "../lib/services/customers";
import { saveMaster } from "../lib/services/master-forms";
import { checkData } from "../scripts/check-data";

const rejects = (p: Promise<unknown>, msg: RegExp, field?: string) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === "validation" && msg.test(e.message) && (!field || (e.details as { field?: string })?.field === field));
const okVal = (r: Checked) => { assert.ok(r.ok, !r.ok ? r.error : ""); return r.ok ? r.value : ""; };
const err = (r: Checked) => { assert.ok(!r.ok, "expected the value to be refused"); return r.ok ? "" : r.error; };
/** A real-looking Emirates ID whose last digit is a correct Luhn check digit. */
const eid = (year: string, serial: string) => { const b = `784${year}${serial}`; for (let d = 0; d < 10; d++) if (luhnOk(b + d)) return b + d; throw new Error(); };
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });

before(async () => { await resetTestDb(true); });
after(async () => { await closePool(); });

// ------------------------------------------------------------ the rules themselves (shared by screen and server)
test("Emirates ID: 15 digits, starts 784, year of birth, shown 784-YYYY-NNNNNNN-C; a wrong check digit is only a warning", () => {
  const good = eid("1990", "1234567");
  assert.equal(okVal(checkRule("emirates_id", good)), `784-1990-1234567-${good[14]}`);
  assert.equal(okVal(checkRule("emirates_id", ` 784 1990 1234567 ${good[14]} `)), `784-1990-1234567-${good[14]}`);
  const r = checkRule("emirates_id", good); assert.ok(r.ok && !r.warning);
  assert.match(err(checkRule("emirates_id", "784-1990-1234567")), /15 digits \(you typed 14\)/);
  assert.match(err(checkRule("emirates_id", "7841990123456789")), /15 digits \(you typed 16\)/);
  assert.match(err(checkRule("emirates_id", "123-1990-1234567-1")), /start with 784/);
  assert.match(err(checkRule("emirates_id", "784-19A0-1234567-1")), /digits only/);
  assert.match(err(checkRule("emirates_id", "784-1850-1234567-1")), /year of birth/);
  assert.match(err(checkRule("emirates_id", "784-2999-1234567-1")), /year of birth/);
  const bad = good.slice(0, 14) + String((Number(good[14]) + 1) % 10);
  const w = checkRule("emirates_id", bad);
  assert.ok(w.ok && w.warning && /check digit/.test(w.warning), "a wrong check digit is saved with a warning");
});

test("mobile and phone: UAE numbers typed any local way become +971; mobiles start 5; abroad needs its country code", () => {
  for (const s of ["050 123 4567", "0501234567", "501234567", "+971 50 123 4567", "00971501234567", "971-50-123-4567", "(050) 123-4567"])
    assert.equal(okVal(checkRule("mobile", s)), "+971501234567", s);
  assert.match(err(checkRule("mobile", "02 555 0101")), /not a valid UAE mobile/);
  assert.equal(okVal(checkRule("phone", "02 555 0101")), "+97125550101");
  assert.match(err(checkRule("mobile", "050 123 456")), /UAE mobile/);
  assert.match(err(checkRule("mobile", "050 123 45678")), /UAE mobile/);
  assert.match(err(checkRule("mobile", "05O 123 4567")), /digits only/);
  assert.equal(okVal(checkRule("mobile", "+91 98765 43210")), "+919876543210");
  assert.match(err(checkRule("mobile", "+91 123")), /country code/);
});

test("email, TRN, IBAN, VIN, passport and HR numbers", () => {
  assert.equal(okVal(checkRule("email", " Name.Surname@Example.AE ")), "name.surname@example.ae");
  for (const s of ["name@", "name@example", "name example@x.com", "a@b..com", "@example.com"]) err(checkRule("email", s));

  assert.equal(okVal(checkRule("trn", "100-2345-6780-0003")), "100234567800003");
  assert.match(err(checkRule("trn", "10023456780000")), /15 digits/);
  assert.match(err(checkRule("trn", "200234567800003")), /start with 100/);

  assert.ok(ibanOk("AE070331234567890123456"));
  assert.equal(okVal(checkRule("iban", "ae07 0331 2345 6789 0123 456")), "AE070331234567890123456");
  assert.match(err(checkRule("iban", "AE080331234567890123456")), /check digits/);
  assert.match(err(checkRule("iban", "AE07033123456789012345")), /21 digits/);
  assert.match(err(checkRule("iban", "GB82WEST12345698765432")), /starting with AE/);
  assert.ok(ibanOk(ibanWithCheck("AE", "0331234567890120007")));

  assert.equal(okVal(checkRule("vin", "jtmhv05j604123456")), "JTMHV05J604123456");
  assert.match(err(checkRule("vin", "JTMHV05J60412345")), /17 characters/);
  assert.match(err(checkRule("vin", "JTMHVO5J604123456")), /I, O or Q/);

  assert.equal(okVal(checkRule("passport", "n 4471223")), "N4471223");
  err(checkRule("passport", "ABCDEFG")); err(checkRule("passport", "N12"));
  assert.equal(okVal(checkRule("mohre_person_code", "10000000007919")), "10000000007919");
  assert.match(err(checkRule("mohre_person_code", "1000000000791")), /14 digits/);
  assert.equal(okVal(checkRule("wps_card", "4012 0000 1100 0001")), "4012000011000001");
  assert.equal(okVal(checkRule("visa_file", "201/2024/7712345")), "201/2024/7712345");
  err(checkRule("visa_file", "201-2024-ABC"));
  assert.equal(ruleForIdType("Emirates ID"), "emirates_id");
  assert.equal(ruleForIdType("passport"), "passport");
  assert.equal(ruleForIdType("trade_certificate"), null);
});

test("a stored value that predates the rules is kept while it is not changed", () => {
  assert.equal(keptRule("iban", "AE070331234567890120001", "AE070331234567890120001", "iban"), "AE070331234567890120001");
  assert.throws(() => keptRule("iban", "AE070331234567890120002", "AE070331234567890120001", "iban"), /check digits/);
  assert.equal(keptRule("email", "", "old", "email"), null);
});

// ------------------------------------------------------------ the server refuses what the screen refuses
test("customer: Emirates ID, passport, email and TRN are checked, with the field named; old values survive other edits", async () => {
  const priya = await ctxFor("priya", "YAS");
  const base = { customer_type: "individual", title: "Mr", first_name: "Rashid", last_name: "Al Mansoori", country_code: "AE", mobile: "050 777 1201" };
  await rejects(createCustomer(priya, { ...base, id_type: "Emirates ID", id_number: "784-1990-12345" }), /Emirates ID must be 15 digits/, "id_number");
  await rejects(createCustomer(priya, { ...base, id_type: "Passport", id_number: "AB" }), /Passport number/, "id_number");
  await rejects(createCustomer(priya, { ...base, id_type: "Emirates ID", id_number: eid("1985", "7654321"), email: "rashid@" }), /Email is not valid/, "email");
  await rejects(createCustomer(priya, { ...base, mobile: "050 123", id_type: "Emirates ID", id_number: eid("1985", "7654321") }), /Mobile number is not valid/, "mobile");
  const good = eid("1985", "7654321");
  const { id: cid } = await createCustomer(priya, { ...base, id_type: "Emirates ID", id_number: good.replace(/(\d{3})(\d{4})(\d{7})(\d)/, "$1 $2 $3 $4"), email: "Rashid@Example.com" });
  const row = (await adminQuery("SELECT id_number, email, version FROM customer WHERE id = $1", [cid]))[0];
  assert.equal(row.id_number, `784-1985-7654321-${good[14]}`);
  assert.equal(row.email, "rashid@example.com");

  // A UAT record saved before the rules: a bad email stays while someone edits the name, but cannot be changed to another bad one.
  await adminQuery("UPDATE customer SET email = 'old-bad-email', version = version + 1 WHERE id = $1", [cid]);
  const v = (await adminQuery("SELECT version FROM customer WHERE id = $1", [cid]))[0].version;
  await updateCustomer(priya, cid!, { ...base, first_name: "Rashed", id_type: "Emirates ID", id_number: row.id_number, email: "old-bad-email", version: v });
  assert.equal((await adminQuery("SELECT first_name, email FROM customer WHERE id = $1", [cid]))[0].first_name, "Rashed");
  await rejects(updateCustomer(priya, cid!, { ...base, id_type: "Emirates ID", id_number: row.id_number, email: "still-bad", version: v + 1 }), /Email is not valid/, "email");

  const corp = { customer_type: "corporate", company_name: "Gulf Fleet LLC", country_code: "AE", mobile: "02 555 0199", trade_licence_no: "CN-9981" };
  await rejects(createCustomer(priya, { ...corp, trn: "200234567800003" }), /TRN must start with 100/, "trn");
  await rejects(createCustomer(priya, { ...corp, trn: "100234567800003", contact_phone: "12" }), /Contact phone/, "contact_phone");
});

test("vehicle: VIN of 17 without I, O, Q and a real mulkiya expiry date", async () => {
  const priya = await ctxFor("priya", "YAS");
  const owner = await id("customer", "first_name = $1", ["Fatima"]);
  const v = { owner_customer_id: owner, registered_in: "AUH", plate_code: "1", plate_number: "55123", make: "Toyota", model: "Camry", model_year: "2021" };
  await rejects(createVehicle(priya, { ...v, vin: "JTMHVO5J604123456" }), /I, O or Q/, "vin");
  await rejects(createVehicle(priya, { ...v, vin: "JTMHV05J604123456", mulkiya_expiry: "2027-02-30" }), /Mulkiya expiry is not a valid date/, "mulkiya_expiry");
  assert.ok((await createVehicle(priya, { ...v, vin: "JTMHV05J604123456", mulkiya_expiry: "2027-02-28" })).id);
});

test("employee file: mobile, email, IBAN check digits, WPS numbers and age at joining; old values survive other edits", async () => {
  const fatima = await ctxFor("fatima.hr", "HQ");
  const lk = await hr.hrLookups(fatima);
  const base = { branch_id: lk.branches.find((b) => b.code === "YAS")!.id, first_name: "Test", last_name: "Rules", nationality: "IN", date_of_birth: "1995-04-02", gender: "male",
    mobile: "055 210 3344", department_id: lk.departments[0].id, designation_id: lk.designations[0].id, joining_date: "2026-01-10", pay_method: "iban" };
  await rejects(hr.createEmployee(fatima, { ...base, mobile: "12345" }), /Mobile/, "mobile");
  await rejects(hr.createEmployee(fatima, { ...base, email: "test@rules" }), /Email is not valid/, "email");
  await rejects(hr.createEmployee(fatima, { ...base, iban: "AE080331234567890123456" }), /check digits/, "iban");
  await rejects(hr.createEmployee(fatima, { ...base, iban: "AE0703312345678901234" }), /21 digits/, "iban");
  await rejects(hr.createEmployee(fatima, { ...base, mohre_person_code: "123" }), /14 digits/, "mohre_person_code");
  await rejects(hr.createEmployee(fatima, { ...base, pay_method: "wps_card", wps_card_no: "12AB" }), /WPS card no/, "wps_card_no");
  await rejects(hr.createEmployee(fatima, { ...base, date_of_birth: "2015-01-01" }), /at least 15 years old/, "date_of_birth");
  await rejects(hr.createEmployee(fatima, { ...base, date_of_birth: "2099-01-01" }), /future/, "date_of_birth");
  await rejects(hr.createEmployee(fatima, { ...base, date_of_birth: "1995-02-30" }), /Date of birth is not a valid date/, "date_of_birth");
  const { id: eid1 } = await hr.createEmployee(fatima, { ...base, email: "Test.Rules@Superfix.ae", iban: "AE07 0331 2345 6789 0123 456" });
  const e = (await adminQuery("SELECT mobile, email, iban, version FROM employee WHERE id = $1", [eid1]))[0];
  assert.deepEqual([e.mobile, e.email, e.iban], ["+971552103344", "test.rules@superfix.ae", "AE070331234567890123456"]);

  // Loaded in UAT before the check digits were checked: other edits still save, a new wrong IBAN does not.
  await adminQuery("UPDATE employee SET iban = 'AE070331234567890120001' WHERE id = $1", [eid1]);
  await hr.updateEmployee(fatima, eid1, { ...base, last_name: "Rules-Two", iban: "AE070331234567890120001", version: e.version });
  await rejects(hr.updateEmployee(fatima, eid1, { ...base, iban: "AE070331234567890120002", version: e.version + 1 }), /check digits/, "iban");
});

test("employee documents: the number follows the document type; expiry after issue; issued not in the future", async () => {
  const fatima = await ctxFor("fatima.hr", "HQ");
  const ramesh = await id("employee", "first_name = $1", ["Ramesh"]);
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "emirates_id", number: "78419901234567" }), /Emirates ID must be 15 digits/, "number");
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "emirates_id", number: "785-1990-1234567-1" }), /start with 784/, "number");
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "passport", number: "XX" }), /Passport number/, "number");
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "passport", number: "N4471223", issue_date: "2020-05-01", expiry_date: "2020-04-30" }), /after the issue date/, "expiry_date");
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "passport", number: "N4471223", issue_date: "2099-01-01", expiry_date: "2109-01-01" }), /Issued on cannot be in the future/, "issue_date");
  await rejects(hr.saveRecord(fatima, ramesh, "document", { doc_type: "passport", number: "N4471223", expiry_date: "2030-02-30" }), /not a valid date/, "expiry_date");
  const good = eid("1988", "4471203");
  const rid = await hr.saveRecord(fatima, ramesh, "document", { doc_type: "emirates_id", number: good, issue_date: "2024-03-01", expiry_date: "2029-02-28" });
  assert.equal((await adminQuery("SELECT data->>'number' n FROM employee_record WHERE id = $1", [rid]))[0].n, `784-1988-4471203-${good[14]}`);
  // Insurance may start later, but must still end after it starts.
  await rejects(hr.saveRecord(fatima, ramesh, "insurance", { provider: "Daman", policy_no: "P1", category: "basic", start_date: "2027-01-01", expiry_date: "2026-12-31" }), /after the issue date/, "expiry_date");
  assert.ok(await hr.saveRecord(fatima, ramesh, "insurance", { provider: "Daman", policy_no: "P2", category: "basic", start_date: `${Number(today().slice(0, 4)) + 1}-01-01`, expiry_date: `${Number(today().slice(0, 4)) + 1}-12-31` }));
});

test("supplier and bank account masters: TRN, phone, email and IBAN rules", async () => {
  const admin = await ctxFor("admin", "HQ");
  const sup = { code: "SUP-VAL", name_en: "Rules Supplier", country_code: "AE", payment_terms_days: "30", credit_limit: "0" };
  await rejects(saveMaster(admin, "suppliers", { ...sup, trn: "12345" }), /TRN must be 15 digits/, "trn");
  await rejects(saveMaster(admin, "suppliers", { ...sup, email: "sales@" }), /Email is not valid/, "email");
  await rejects(saveMaster(admin, "suppliers", { ...sup, iban: "AE080331234567890123456" }), /check digits/, "iban");
  await rejects(saveMaster(admin, "suppliers", { ...sup, phone: "123" }), /Phone/, "phone");
  const { key } = await saveMaster(admin, "suppliers", { ...sup, trn: "100 2345 6780 0003", phone: "04 333 2211", email: "Sales@Rules.ae" });
  const s = (await adminQuery("SELECT trn, phone, email FROM supplier WHERE code = 'SUP-VAL'"))[0];
  assert.deepEqual([s.trn, s.phone, s.email], ["100234567800003", "+97143332211", "sales@rules.ae"]);
  // An old supplier TRN saved before the "starts with 100" rule can stay while the name is edited.
  await adminQuery("UPDATE supplier SET trn = '300000000000003' WHERE code = 'SUP-VAL'");
  await saveMaster(admin, "suppliers", { ...sup, name_en: "Rules Supplier LLC", trn: "300000000000003", phone: "+97143332211" }, key);
  await rejects(saveMaster(admin, "bank-accounts", { name: "Bad", bank_name: "X", iban: "AE080331234567890123456", account_id: "" }), /check digits/, "iban");
});

test("data check lists the stored values that fail, without changing them", async () => {
  await adminQuery("UPDATE customer SET email = 'nobody-at-example' WHERE first_name = 'Faisal'");
  const rows = await checkData(dbConfig().adminUrl);
  const f = rows.find((r) => r.area === "Customers" && r.field === "email" && r.value === "nobody-at-example");
  assert.ok(f && f.severity === "error" && /Email is not valid/.test(f.problem));
  assert.ok(rows.some((r) => r.area === "Suppliers" && r.field === "trn" && r.value === "300000000000003"));
  assert.ok(!rows.some((r) => r.area === "Employees" && r.field === "iban" && r.record.includes("Priya")), "seeded IBANs carry real check digits");
  assert.equal((await adminQuery("SELECT email FROM customer WHERE first_name = 'Faisal'"))[0].email, "nobody-at-example");
});
