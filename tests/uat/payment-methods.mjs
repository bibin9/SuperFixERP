// Client, 5 Dec: payment methods on the payment record. Browser check against a running app with open invoices.
// Run: JOBS='[{"jobId":..,"invoiceId":..} x4]' node tests/uat/payment-methods.mjs <outdir>   (tests/uat/seed-payment-jobs.ts makes the 4 jobs)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.argv[2] || "shots";
const PW = "Superfix@2026";
const J = JSON.parse(process.env.JOBS);
const browser = await chromium.launch();
let fails = 0;
const must = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok:", m); };
async function as(user, vp = { width: 1366, height: 900 }) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("input[name=username]", user); await page.fill("input[name=password]", PW);
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login")), page.click("button:has-text('Sign in')")]);
  return page;
}
const shot = (p, n, full = true) => p.screenshot({ path: `${OUT}/${n}.png`, fullPage: full });
const settle = (p) => p.waitForLoadState("networkidle");
/** Presses a save button and waits for the page to come back with the saved or refused message. */
async function submit(p, btn) {
  const before = p.url();
  await btn.click();
  await p.waitForURL((u) => u.href !== before && /[?&](ok|err)=/.test(u.href), { timeout: 30000 });
  await settle(p);
}
const flash = async (p) => ((await p.locator(".flash").allInnerTexts()).join(" | "));
const card = (p) => p.locator(".card:has(h2:text-is('Payments'))");

// 1. Invoice page, advisor: the methods, card fields, a split part cash part card.
const priya = await as("priya");
await priya.goto(`${BASE}/invoices/${J[0].invoiceId}`); await settle(priya);
const opts = await priya.locator("select[name=method] option").allInnerTexts();
must(["Cash", "Card", "Bank transfer", "Cheque"].every((m) => opts.some((o) => o.startsWith(m))), "four methods offered: " + opts.join(", "));
must(!(await priya.locator("select[name=card_type]").count()), "no card fields for cash");
await card(priya).screenshot({ path: `${OUT}/01-invoice-payment-cash.png` });
await priya.selectOption("select[name=method]", "card");
must(await priya.locator("select[name=card_type]").isVisible(), "card type shown for card");
must(await priya.locator("label:text-is('Approval code')").isVisible(), "reference becomes the approval code for card");
await card(priya).screenshot({ path: `${OUT}/02-invoice-card-fields.png` });
const open0 = Number(await priya.inputValue("input[name=amount]"));
// split: cash 100 + card for the rest
await priya.selectOption("select[name=method]", "cash"); await priya.fill("input[name=amount]", "100");
await priya.click("button:has-text('Split the payment')");
must(await priya.inputValue("input[name=p2_amount]") === (open0 - 100).toFixed(2), "second line takes what is left");
must(await priya.inputValue("select[name=p2_method]") === "card", "second line offers the next method (card)");
await priya.selectOption("select[name=p2_card_type]", "visa"); await priya.fill("input[name=p2_card_last4]", "4821");
const tot = await priya.locator("[data-testid=split-total]").innerText();
must(/settles the invoice/.test(tot), "summary: " + tot);
// error first: card without approval code
await card(priya).screenshot({ path: `${OUT}/03-invoice-split-filled-no-approval.png` });
await submit(priya, priya.locator("form#payment-form button:has-text('Record payment')"));
const e1 = await flash(priya);
must(/Payment line 2: .*reference/i.test(e1), "missing approval code refused with the line number: " + e1);
await shot(priya, "04-invoice-split-refused");
must(/No payments yet/.test(await card(priya).innerText()), "nothing saved: no receipt on the invoice");
await priya.fill("input[name=amount]", "100"); await priya.click("button:has-text('Split the payment')");
await priya.selectOption("select[name=p2_card_type]", "visa"); await priya.fill("input[name=p2_card_last4]", "4821"); await priya.fill("input[name=p2_reference]", "AP-778812");
await submit(priya, priya.locator("form#payment-form button:has-text('Record payment')"));
const f1 = await flash(priya);
must(/Split payment posted: receipts .*AED 100.00.*AED/.test(f1), "split posted: " + f1);
const rows = await card(priya).locator("tr").allInnerTexts();
must(rows.some((r) => /Cash/.test(r) && /split/.test(r)) && rows.some((r) => /Card · Visa •••• 4821/.test(r) && /split/.test(r)), "two receipts listed: " + rows.join(" / "));
must(!(await priya.locator("button:has-text('Record payment')").count()), "Record payment gone once paid");
must(/hand the car over/i.test(await priya.locator("#move").innerText()), "next step is hand the car over");
await shot(priya, "05-invoice-split-posted");
// receipt print shows the card
await priya.locator(".card:has(h2:text-is('Payments')) tr:has-text('Visa') a").first().click(); await settle(priya);
must(/Visa •••• 4821/.test(await priya.locator("body").innerText()), "receipt print shows card type and last 4");
await shot(priya, "06-receipt-print-card");

// 2. Job card, advisor: Take payment in a popup, single card payment, back on the job card.
await priya.goto(`${BASE}/jobs/${J[1].jobId}`); await settle(priya);
must(/Take payment/.test(await priya.locator("#move").innerText()), "job card next step: Take payment");
await priya.locator("#move button:has-text('Take payment')").click();
const dlg = priya.locator("dialog[open]");
await dlg.waitFor();
await dlg.locator("select[name=method]").selectOption("card");
await dlg.locator("select[name=card_type]").selectOption("mastercard"); await dlg.locator("input[name=card_last4]").fill("9034"); await dlg.locator("input[name=reference]").fill("AP-5501");
await priya.screenshot({ path: `${OUT}/07-jobcard-take-payment-popup.png` });
await submit(priya, dlg.locator("button:has-text('Record payment')"));
must(new URL(priya.url()).pathname === `/jobs/${J[1].jobId}`, "stays on the job card");
must(/Receipt .* posted/.test(await flash(priya)), "receipt posted from the job card: " + (await flash(priya)));
must(!(await priya.locator("#move button:has-text('Take payment')").count()), "Take payment gone once paid");
must(/Hand the car over/.test(await priya.locator("#move").innerText()), "next step: hand the car over");
await shot(priya, "08-jobcard-paid-next-handover");

// 3. Job card, branch manager: split cash + cheque in the popup.
const yousef = await as("yousef");
await yousef.goto(`${BASE}/jobs/${J[2].jobId}`); await settle(yousef);
await yousef.locator("#move button:has-text('Take payment')").click();
const d2 = yousef.locator("dialog[open]"); await d2.waitFor();
const open2 = Number(await d2.locator("input[name=amount]").inputValue());
await d2.locator("input[name=amount]").fill("50");
await d2.locator("button:has-text('Split the payment')").click();
await d2.locator("select[name=p2_method]").selectOption("cheque");
await d2.locator("input[name=p2_cheque_no]").fill("000123"); await d2.locator("input[name=p2_cheque_bank]").fill("Emirates NBD"); await d2.locator("input[name=p2_cheque_date]").fill("2026-12-20");
await yousef.screenshot({ path: `${OUT}/09-manager-popup-split-cash-cheque.png` });
await submit(yousef, d2.locator("button:has-text('Record payment')"));
must(/Split payment posted/.test(await flash(yousef)), "manager split posted: " + (await flash(yousef)));
must(open2 > 50, "invoice was more than 50");
await shot(yousef, "10-manager-after-split");

// 4. Admin sees the popup too; technician and store keeper never see Take payment.
const admin = await as("admin");
await admin.goto(`${BASE}/jobs/${J[3].jobId}`); await settle(admin);
must(await admin.locator("#move button:has-text('Take payment')").count() > 0, "admin: Take payment offered");
await shot(admin, "11-admin-take-payment-offered");
for (const u of ["ramesh", "anil"]) {
  const p = await as(u);
  const r = await p.goto(`${BASE}/jobs/${J[3].jobId}`); await settle(p);
  const has = await p.locator("button:has-text('Take payment'), select[name=method]").count();
  must(!has, `${u}: no Take payment or payment form (status ${r?.status()})`);
  await shot(p, `12-${u}-no-payment`);
}
// 5. Phone: the popup fits a phone screen.
const phone = await as("priya", { width: 390, height: 844 });
await phone.goto(`${BASE}/jobs/${J[3].jobId}`); await settle(phone);
await phone.locator("#move button:has-text('Take payment')").click();
await phone.locator("dialog[open]").waitFor();
await phone.locator("dialog[open] select[name=method]").selectOption("card");
await phone.screenshot({ path: `${OUT}/13-phone-popup-card.png` });

await browser.close();
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exitCode = fails ? 1 : 0;
