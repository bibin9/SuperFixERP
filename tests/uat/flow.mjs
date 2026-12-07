// Shared steps that take a car from enquiry to a job card in the workshop with today's screens (UAT 2 to 7 Dec):
// enquiry with the customer's complaint from the list, quotation page with lines added in the table (each linked
// to the complaint), Save quotation, the customer's answer recorded in person (the draft job card opens), check-in
// with Save job card, parts issued by the store, technicians assigned from Next step, and the technician clocks in.
// Used by the older browser scripts whose own steps were written for the earlier screens.

export const dlg = (p) => p.locator("dialog[open]").first();
export const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(500); };
export const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
export const nextStep = async (p) => (await p.locator(".nextstep").first().innerText().catch(() => "")).replace(/\s+/g, " ");
export const nextTitle = (p) => p.locator(".nextstep h2").first().innerText();

/** Adds one line in the empty row of the lines table: `pick` is text of the option (service name or part number), or "outside". */
export async function addLine(p, pick, { qty, price, desc, disc, concern } = {}) {
  const v = pick === "outside" ? "outside" : await p.locator("select[name=pick] option", { hasText: new RegExp("^" + pick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().getAttribute("value");
  if (!v) throw new Error(`no "${pick}" in the work-or-part list`);
  await p.locator("select[name=pick]").selectOption(v);
  if (desc) { await p.locator("#new-line input[name=description]").evaluate((i) => { i.hidden = false; }); await p.fill("#new-line input[name=description]", desc); }
  if (qty) await p.fill("#new-line input[name=qty]", String(qty));
  if (price) await p.fill("#new-line input[name=unit_price]", String(price));
  if (disc) await p.fill("#new-line input[name=discount_amount]", String(disc));
  if (concern) await p.locator("#new-line select[name=for_request]").selectOption(concern).catch(() => {});
  await p.locator("#new-line-form").evaluate((f) => f.requestSubmit()); await settle(p);
  return flash(p);
}

/** Approves every line in the open answer popup and records it with the channel (and note when needed). */
export async function answerAll(p, { channel = "in_person", note, decision = "approved" } = {}) {
  const d = dlg(p);
  for (const r of await d.locator(`input[type=radio][value=${decision}]`).all()) await r.check();
  await d.locator("select[name=channel]").selectOption(channel);
  if (note) await d.locator("input[name=note]").fill(note);
  await d.locator("button:has-text('Record answer')").click(); await settle(p);
}

/** Opens the "#hash" popup with a fresh load (a change of the hash alone would not reload the page). */
export async function openHash(p, url, hash) { await p.goto(`${url.split("#")[0].split("?")[0]}?t=${Date.now()}#${hash}`); await p.waitForTimeout(700); return dlg(p); }

/** The store issues every part on the job from the parts popup. */
export async function issueAll(store, jobUrl) {
  for (let i = 0; i < 12; i++) {
    const d = await openHash(store, jobUrl, "job-parts");
    const btn = d.locator("button", { hasText: "Issue to the job" }).first();
    if (!await d.count() || !await btn.count()) break;
    await btn.click(); await settle(store);
  }
}

/** Assigns the named technician from the Assign technicians popup. */
export async function assign(p, jobUrl, techName) {
  const d = await openHash(p, jobUrl, "assign-all");
  await d.locator("label", { hasText: techName }).locator("input").first().check();
  await d.locator("button", { hasText: /^Assign$/ }).click(); await settle(p);
  return flash(p);
}

/** The technician clocks in on My jobs for the job card. */
export async function clockIn(t, B, docNo) {
  await t.goto(B + "/my-jobs"); await settle(t);
  await t.locator(".techjob").filter({ hasText: docNo }).first().locator("button", { hasText: /Clock in/ }).first().click(); await settle(t);
  return flash(t);
}

/**
 * Enquiry → quotation → customer's yes → checked-in job card with parts issued and the technician assigned.
 * `lines` are picker texts (services or part numbers); `odometer` must be above the car's last reading.
 * Returns { enqUrl, quoteUrl, jobUrl, docNo }.
 */
export async function jobForCar(adv, store, { B, customerId, vehicleId, complaint = "Periodic service due", lines = ["Wheel alignment"], odometer, tech, discount }) {
  await adv.goto(`${B}/enquiries/new?customer=${customerId}${vehicleId ? `&vehicle=${vehicleId}` : ""}`); await settle(adv);
  if (vehicleId) await adv.locator("select[name=vehicle_id]").selectOption(vehicleId).catch(() => {});
  await adv.selectOption("select[aria-label='Choose a complaint']", { label: complaint });
  await adv.fill("input[name=follow_up_at]", "2026-12-25T10:00");
  if (await adv.locator("select[name=source] option").count() > 1) await adv.selectOption("select[name=source]", { index: 1 }).catch(() => {});
  await Promise.all([adv.waitForURL(/\/enquiries\/[0-9a-f-]{36}/), adv.click("button:has-text('Save enquiry')")]); await settle(adv);
  const enqUrl = adv.url().split("?")[0];
  await Promise.all([adv.waitForURL(/\/quotations\/[0-9a-f-]{36}/), adv.click("button:has-text('Create quotation')")]); await settle(adv);
  const quoteUrl = adv.url().split("?")[0];
  for (const [i, l] of lines.entries()) await addLine(adv, l, { concern: complaint, disc: i === 0 ? discount : undefined });
  await adv.click("#save-quote button:has-text('Save quotation')"); await settle(adv);
  if (discount) return { enqUrl, quoteUrl };
  await adv.locator("a[href$='#record-answer']").first().click(); await dlg(adv).waitFor();
  await Promise.all([adv.waitForURL(/\/jobs\/[0-9a-f-]{36}/), answerAll(adv)]); await settle(adv);
  const jobUrl = adv.url().split("?")[0].split("#")[0]; const docNo = (await adv.locator("h1").innerText()).replace("Job card ", "").trim();
  if (odometer) await adv.fill("#checkin-form input[name=odometer_in]", String(odometer));
  await adv.click("button:has-text('Save job card')"); await settle(adv);
  if (store) await issueAll(store, jobUrl);
  if (tech) await assign(adv, jobUrl, tech);
  return { enqUrl, quoteUrl, jobUrl, docNo };
}
