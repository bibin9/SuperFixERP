import { Ctx, canAnywhere, suppOk } from "../access";
import { withTx } from "../db";
import { displayName } from "./customers";
import { TX_TYPES, seesType, typesMatching } from "./doc-links";

/**
 * One search box (CV-05, OT-11): plate (any part), mobile (6+ digits), VIN (last 6+), name, job card,
 * invoice and part number. Shared customers and vehicles from all branches; documents from the user's
 * branches only (row security).
 */
export async function globalSearch(ctx: Ctx, raw: string) {
  const q = raw.trim();
  if (q.length < 2) return [];
  const digits = q.replace(/\D/g, "");
  return withTx(ctx, async (c) => {
    // Client, 7 Dec: the customer or supplier named in a result's details opens its profile.
    const out: { type: string; label: string; sub: string; href: string; party?: { text: string; href: string } | null }[] = [];
    const custOk = canAnywhere(ctx, "customers", "view"), sOk = suppOk(ctx);
    const cust = (id: string | null | undefined, text: string | null | undefined) => (id && text && custOk ? { text, href: `/customers/${id}` } : null);
    const supp = (id: string | null | undefined, text: string | null | undefined) => (id && text && sOk ? { text, href: `/purchasing/suppliers/${id}` } : null);
    if (canAnywhere(ctx, "customers", "view")) {
      for (const r of (await c.query(
        `SELECT * FROM customer WHERE active AND (first_name ILIKE $1 OR last_name ILIKE $1 OR company_name ILIKE $1 OR customer_no ILIKE $1 OR ($2 <> '' AND length($2) >= 4 AND mobile LIKE '%'||$2||'%'))
          ORDER BY (customer_no ILIKE $3) DESC, created_at DESC LIMIT 8`, [`%${q}%`, digits, q])).rows)
        out.push({ type: "Customer", label: displayName(r), sub: `${r.customer_no} · ${r.mobile}`, href: `/customers/${r.id}` });
      for (const r of (await c.query(
        `SELECT * FROM vehicle WHERE active AND (plate_number ILIKE $1 OR (registered_in || ' ' || coalesce(plate_code,'') || ' ' || plate_number) ILIKE $1 OR (length($2) >= 6 AND vin LIKE '%'||upper($2)) OR make ILIKE $1 OR model ILIKE $1)
          LIMIT 8`, [`%${q}%`, q.replace(/\s/g, "")])).rows)
        out.push({ type: "Vehicle", label: `${r.registered_in} ${r.plate_code ?? ""} ${r.plate_number}`, sub: `${r.make} ${r.model} ${r.model_year ?? ""} · VIN ${r.vin ?? "n/a"}`, href: `/vehicles/${r.id}` });
    }
    // Documents are found by their number, the customer's name or mobile, or the car's plate (UAT, 3 Dec: one search for everything).
    const who = `concat_ws(' ', c.first_name, c.last_name, c.company_name, v.registered_in, v.plate_code, v.plate_number, v.plate_number, v.make, v.model)`;
    const mob = `($2 <> '' AND length($2) >= 4 AND c.mobile LIKE '%'||$2||'%')`;
    const plateQ = q.replace(/\s/g, "");
    if (canAnywhere(ctx, "customers", "view") || canAnywhere(ctx, "jobs", "view")) {
      for (const r of (await c.query(
        `SELECT e.id, e.doc_no, e.status, e.service_asked, c.id cust_id, c.customer_type, c.title, c.first_name, c.last_name, c.company_name, e.contact_name, v.plate_code, v.plate_number
           FROM enquiry e LEFT JOIN customer c ON c.id = e.customer_id LEFT JOIN vehicle v ON v.id = e.vehicle_id
          WHERE e.doc_no NOT LIKE 'LEGACY-%' AND (e.doc_no ILIKE $1 OR e.contact_name ILIKE $1 OR ${who} ILIKE $1 OR replace(coalesce(v.plate_number,''),' ','') ILIKE $3 OR ${mob} OR ($2 <> '' AND length($2) >= 4 AND e.contact_mobile LIKE '%'||$2||'%'))
          ORDER BY e.created_at DESC LIMIT 8`, [`%${q}%`, digits, `%${plateQ}%`])).rows)
        out.push({ type: "Enquiry", label: r.doc_no, sub: [r.first_name || r.company_name ? displayName(r) : r.contact_name, r.plate_number && `${r.plate_code ?? ""} ${r.plate_number}`.trim(), r.service_asked, r.status].filter(Boolean).join(" · "), href: `/enquiries/${r.id}`, party: r.first_name || r.company_name ? cust(r.cust_id, displayName(r)) : null });
      for (const r of (await c.query(
        `SELECT DISTINCT ON (q.enquiry_id) q.id, q.doc_no, q.status, c.id cust_id, c.customer_type, c.title, c.first_name, c.last_name, c.company_name, v.plate_code, v.plate_number
           FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id LEFT JOIN customer c ON c.id = e.customer_id LEFT JOIN vehicle v ON v.id = e.vehicle_id
          WHERE q.doc_no ILIKE $1 OR ${who} ILIKE $1 OR replace(coalesce(v.plate_number,''),' ','') ILIKE $3 OR ${mob}
          ORDER BY q.enquiry_id, q.revision DESC LIMIT 8`, [`%${q}%`, digits, `%${plateQ}%`])).rows)
        out.push({ type: "Quotation", label: r.doc_no, sub: [displayName(r), r.plate_number && `${r.plate_code ?? ""} ${r.plate_number}`.trim(), r.status].filter(Boolean).join(" · "), href: `/quotations/${r.id}`, party: cust(r.cust_id, displayName(r)) });
    }
    for (const r of (await c.query(
      `SELECT j.id, j.doc_no, j.status, c.id cust_id, c.customer_type, c.title, c.first_name, c.last_name, c.company_name, v.plate_code, v.plate_number, v.make, v.model
         FROM job_card j JOIN customer c ON c.id = j.customer_id JOIN vehicle v ON v.id = j.vehicle_id
        WHERE j.doc_no ILIKE $1 OR ${who} ILIKE $1 OR replace(v.plate_number,' ','') ILIKE $3 OR ${mob}
        ORDER BY j.created_at DESC LIMIT 8`, [`%${q}%`, digits, `%${plateQ}%`])).rows)
      out.push({ type: "Job card", label: r.doc_no, sub: [displayName(r), `${r.plate_code ?? ""} ${r.plate_number}`.trim(), `${r.make} ${r.model}`, r.status.replace(/_/g, " ")].join(" · "), href: `/jobs/${r.id}`, party: cust(r.cust_id, displayName(r)) });
    if (canAnywhere(ctx, "invoices", "view"))
      for (const r of (await c.query("SELECT id, doc_no, bill_to_name, customer_id FROM sales_invoice WHERE doc_no ILIKE $1 OR bill_to_name ILIKE $1 ORDER BY doc_date DESC, doc_no DESC LIMIT 8", [`%${q}%`])).rows)
        out.push({ type: "Invoice", label: r.doc_no, sub: r.bill_to_name, href: `/invoices/${r.id}`, party: cust(r.customer_id, r.bill_to_name) });
    if (canAnywhere(ctx, "stock", "view") || canAnywhere(ctx, "jobs", "view"))
      for (const r of (await c.query(`SELECT id, part_no, description, oem_part_no, (upper(btrim(barcode)) = upper($2)) by_barcode FROM item WHERE active
          AND (part_no ILIKE $1 OR description ILIKE $1 OR search_codes LIKE '%'||upper($2)||'%' OR fits_vehicles ILIKE $1)
        ORDER BY (upper(btrim(barcode)) = upper($2)) DESC NULLS LAST, part_no LIMIT 8`, [`%${q}%`, q.trim()])).rows)
        out.push({ type: "Part", label: r.part_no, sub: [r.description, r.oem_part_no && `OEM ${r.oem_part_no}`].filter(Boolean).join(" · "), href: canAnywhere(ctx, "stock", "view") ? `/stock/items/${r.id}` : `/stock?q=${encodeURIComponent(r.part_no)}` }); // client, 4 Dec: a part opens its item profile
    if ((canAnywhere(ctx, "stock", "view") || canAnywhere(ctx, "jobs", "view")) && q.length >= 3)
      for (const r of (await c.query(`SELECT ps.serial_no, ps.warranty_until, ps.warranty_until >= current_date ok, i.part_no, j.id job_id, j.doc_no FROM part_serial ps
          JOIN item i ON i.id = ps.item_id LEFT JOIN job_card j ON j.id = ps.job_card_id WHERE upper(ps.serial_no) LIKE upper($1) || '%' LIMIT 8`, [q])).rows)
        out.push({ type: "Serial", label: r.serial_no, sub: `${r.part_no} · ${r.doc_no ?? ""} · ${r.warranty_until ? (r.ok ? `under warranty to ${new Date(r.warranty_until).toISOString().slice(0, 10)}` : "warranty ended") : "no warranty"}`, href: `/stock/tyres?serial=${encodeURIComponent(r.serial_no)}` });
    // Client, 4 Dec (Section A #2): a supplier (vendor) is found by its name, Arabic name, code, TRN or phone, and
    // opens the screen this user has for it: the supplier master, its purchase orders, or its statement.
    const supHref = (id: string) => canAnywhere(ctx, "settings", "view") ? `/admin/masters/suppliers?edit=${encodeURIComponent(JSON.stringify([id]))}`
      : canAnywhere(ctx, "purchasing", "view") ? `/purchasing?supplier=${id}` : `/accounts/statement?party=supplier&id=${id}`;
    if (canAnywhere(ctx, "purchasing", "view") || canAnywhere(ctx, "accounting", "view") || canAnywhere(ctx, "settings", "view"))
      for (const r of (await c.query(
        `SELECT id::text, code, name_en, name_ar, trn, phone, country_code, active FROM supplier
          WHERE name_en ILIKE $1 OR name_ar ILIKE $1 OR code ILIKE $1 OR trn ILIKE $1 OR ($2 <> '' AND length($2) >= 4 AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE '%'||$2||'%')
          ORDER BY active DESC, (name_en ILIKE $3) DESC, name_en LIMIT 8`, [`%${q}%`, digits, `${q}%`])).rows)
        out.push({ type: "Supplier", label: r.name_en, sub: [r.code, r.name_ar, r.trn && `TRN ${r.trn}`, r.phone, r.country_code !== "AE" ? r.country_code : null, r.active ? null : "inactive"].filter(Boolean).join(" · "), href: supHref(r.id) });
    if (canAnywhere(ctx, "purchasing", "view")) {
      for (const r of (await c.query("SELECT p.id, p.doc_no, p.status, s.name_en, s.id::text supplier_id FROM purchase_order p JOIN supplier s ON s.id = p.supplier_id WHERE p.doc_no ILIKE $1 OR s.name_en ILIKE $1 ORDER BY p.created_at DESC LIMIT 8", [`%${q}%`])).rows)
        out.push({ type: "Purchase order", label: r.doc_no, sub: `${r.name_en} · ${r.status}`, href: `/purchasing/${r.id}`, party: supp(r.supplier_id, r.name_en) });
    }
    if (canAnywhere(ctx, "hr", "view"))
      for (const r of (await c.query(
        `SELECT id, emp_no, first_name, last_name, mobile FROM employee WHERE emp_no ILIKE $1 OR concat_ws(' ', first_name, last_name) ILIKE $1 OR ($2 <> '' AND length($2) >= 4 AND mobile LIKE '%'||$2||'%') ORDER BY first_name LIMIT 8`, [`%${q}%`, digits])).rows)
        out.push({ type: "Employee", label: `${r.first_name} ${r.last_name ?? ""}`.trim(), sub: [r.emp_no, r.mobile].filter(Boolean).join(" · "), href: `/hr/employees/${r.id}` });
    // Client list, 4 Dec: every voucher and transaction type is found too, each under its own type name
    // (receipts, credit notes, GRNs, purchase invoices, transfer orders, payment and journal vouchers...).
    for (const t of TX_TYPES) {
      if (!t.search || !seesType(ctx, t)) continue;
      for (const r of (await c.query(t.search, [`%${q}%`])).rows)
        out.push({ type: t.name, label: r.doc_no, sub: r.sub ?? "", href: r.href, party: r.party_kind === "c" ? cust(r.party_id, r.party) : r.party_kind === "s" ? supp(r.party_id, r.party) : null });
    }
    // Typing a type's name ("payment voucher", "GRN", "receipt") offers the screen that lists that type.
    for (const t of typesMatching(ctx, q))
      out.push({ type: "Transaction types", label: t.name, sub: `Open the ${t.name.toLowerCase()} list`, href: t.list });
    return out;
  });
}
