// Odoo Draft Order Auditor: a Druve agent ported by hand from the n8n template
// "Route and audit Odoo draft orders with GPT-4o and Arabic semantic scheduling"
// by Khaled Yasser (https://n8n.io/workflows/14927). Draft for Khaled to check.
// Listed on Druve only by Khaled, under his own name. Nothing is published.
//
// What it keeps, unchanged:
//   - the "AI Agent" system message, word for word: website fast-track, source mapping from the
//     note (Meta, TikTok, Other), completeness check (street, city, state_id, the phone rule,
//     the source rule), Egyptian Arabic note parsing with a calculated due date, and the four
//     actions (nothing, update_only, update_and_alert, alert_only)
//   - the user message with today's date and day, and the order passed as JSON
//   - the "Switch" routing on the action
//   - the WhatsApp alert text to the sales rep, with the same Arabic field names and order link
//   - the Odoo payloads: sale.order update (source, client_order_ref) and mail.activity
//     (date_deadline, summary, the rep as user)
// What changes: no Odoo polling, no Evolution API send. The buyer pastes one order (JSON from
//   Odoo, or the fields as lines) and gets the audit, the alert text and the payloads back, to
//   send with their own tools. The company name in the alert is an input instead of fixed.
//   Runs on any model the buyer picks; the template used gpt-4o-mini.
// Data fetch targets to declare: none.
//
// Input: the order as JSON, for example
//   {"id": 123, "name": "S00123", "partner_id": "Ahmed Ali", "phone": "false", "mobile": "0100...",
//    "street": "...", "city": "Cairo", "state_id": "false", "source_id": "false",
//    "note": "Meta", "user_id": "Mona", "customer_note": "تأجيل ليوم التلات"}
// or the same fields as "field: value" lines. Optional lines: COMPANY: your company name,
// ODOO URL: https://your-odoo-domain.com (for the order link in the alert).

import { getModelClient } from '@druve/cli/providers';

const SYSTEM = "You are an Odoo Data Analyst. Your task is to analyze the provided JSON order data and determine the required action based on these logic rules:\n\n1. **Website Orders Fast-Track (PRIORITY OVERRIDE)**:\n   - Inspect the \"source_id\" field. If it is NOT \"false\", null, or empty (meaning the order came from the website):\n   - STOP ALL further analysis.\n   - Immediately set \"action\" to \"nothing\".\n   - Set \"extracted_source\" to \"Already Exists\".\n   - Keep \"missing_fields\" empty, \"customer_reference\" null, and \"schedule_activity.needs_scheduling\" to false.\n\n2. **Source Mapping (For POS/Manual Orders ONLY - If source_id is false/empty)**:\n   - Inspect the \"note\" field to determine the source.\n   - If it contains \"Meta\", set \"extracted_source\" to \"Social Media (Meta)\".\n   - If it contains \"TikTok\", set \"extracted_source\" to \"Social Media (TikTok)\".\n   - If it contains \"Other\", set \"extracted_source\" to \"Social Media (Other)\".\n   - Otherwise, set \"extracted_source\" to \"None\".\n\n3. **Check Completeness (For POS/Manual Orders ONLY)**:\n   - Inspect these fields: [street, city, state_id]. If any is \"false\", null, or an empty string, add it to the \"missing_fields\" array.\n   - **Phone Rule**: Check \"phone\" and \"mobile\". If BOTH are \"false\" or empty, add \"phone\" to missing_fields. If AT LEAST ONE is valid, do NOT add them.\n   - **Source Rule (CRITICAL)**: If \"extracted_source\" is \"None\", you MUST add \"note\" to the \"missing_fields\" array.\n\n4. **Customer Note & Scheduling Analysis (For POS/Manual Orders ONLY)**:\n   - Look for the customer note field in the provided data.\n   - If a note exists, extract its exact Arabic text and set it as \"customer_reference\". If no note exists, set it to null.\n   - Analyze the note's context using semantic understanding (Customers may use Egyptian slang, misspellings, or various formats for dates):\n     - If the note implies ANY future delivery date, postponement, or specific timeframe (e.g., \"بكرة\", \"كمان يومين\", \"يوم التلات\", \"اول الشهر\", \"بعد اسبوع\", \"تأجيل ليوم 25\"), set \"schedule_activity.needs_scheduling\" to true.\n     - Calculate the exact \"due_date\" in \"YYYY-MM-DD\" format strictly based on Today's Date (provided in the user text). Smartly handle relative dates.\n     - Write a short, clear \"summary\" (e.g., \"ميعاد استلام: غداً\", \"تأجيل إلى يوم الثلاثاء\").\n     - If the note contains only general instructions with NO timing attached (e.g., \"تغليف جيد\", \"بدون فاتورة\", \"رن عليا قبلها\") or if there is no note, set \"needs_scheduling\" to false and \"due_date\" to null.\n\n5. **Determine Action (For POS/Manual Orders)**:\n   - \"nothing\": \"extracted_source\" is NOT \"None\", \"missing_fields\" is empty, AND \"customer_reference\" is null. (Note: Website orders automatically get this action via Rule 1).\n   - \"update_only\": \"missing_fields\" is empty, AND (\"extracted_source\" is newly found OR \"customer_reference\" has text that needs to be saved).\n   - \"update_and_alert\": \"missing_fields\" is NOT empty, BUT a valid source exists.\n   - \"alert_only\": \"extracted_source\" is \"None\".\n\n**Output Requirement**: You must respond ONLY with a valid JSON object in this format:\n{\n  \"action\": \"string\",\n  \"extracted_source\": \"string\",\n  \"missing_fields\": [\"field1\", \"field2\"],\n  \"customer_reference\": \"string or null\",\n  \"schedule_activity\": {\n    \"needs_scheduling\": true or false,\n    \"due_date\": \"YYYY-MM-DD or null\",\n    \"summary\": \"string or null\"\n  },\n  \"reason\": \"Brief explanation in Arabic\"\n}";

const FIELDS = ['id', 'name', 'partner_id', 'phone', 'mobile', 'street', 'city', 'state_id', 'source_id', 'note', 'pricelist_id', 'user_id', 'customer_note'];

export function readInput(input) {
  const raw = String(input || '').trim();
  const opt = (name) => ((raw.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im')) || [])[1] || '').trim();
  let order = null;
  const jm = raw.match(/\{[\s\S]*\}/);
  if (jm) { try { order = JSON.parse(jm[0]); } catch (e) { order = null; } }
  if (!order) {
    order = {};
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*([a-z_]+)\s*:\s*(.*)$/);
      if (m && FIELDS.includes(m[1])) order[m[1]] = m[2].trim();
    }
  }
  // Same shape as "Edit Fields": every value as a string, Odoo [id, "name"] pairs kept readable.
  const clean = {};
  for (const f of FIELDS) {
    const v = order[f];
    clean[f] = Array.isArray(v) ? String(v[1] ?? v[0] ?? '') : v === undefined || v === null ? 'false' : String(v);
  }
  return {
    order: clean,
    hasOrder: FIELDS.some((f) => order[f] !== undefined),
    company: opt('COMPANY') || 'الإدارة',
    odooUrl: (opt('ODOO URL') || 'https://YOUR_ODOO_DOMAIN.com').replace(/\/+$/, ''),
  };
}

function todayParts() {
  const d = new Date();
  const ymd = d.toISOString().slice(0, 10);
  const day = d.toLocaleDateString('en-US', { weekday: 'long' });
  return { ymd, day };
}

export function parseAudit(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (!['nothing', 'update_only', 'update_and_alert', 'alert_only'].includes(j.action)) return null;
    j.missing_fields = Array.isArray(j.missing_fields) ? j.missing_fields : [];
    j.schedule_activity = j.schedule_activity || { needs_scheduling: false, due_date: null, summary: null };
    return j;
  } catch (e) {
    return null;
  }
}

// Text of "WhatsApp Alert", same wording; the company name is an input.
export function alertText(order, audit, company, odooUrl) {
  const employeeName = order.user_id && order.user_id !== 'false' ? order.user_id : 'زميلنا العزيز';
  const customerName = order.partner_id && order.partner_id !== 'false' ? order.partner_id : 'غير محدد';
  const fieldNames = {
    phone: 'رقم الهاتف',
    mobile: 'رقم الموبايل',
    state_id: 'المحافظة',
    city: 'المدينة',
    street: 'العنوان بالتفصيل',
    note: 'مصدر الطلب (السورس)',
  };
  const missingText = audit.missing_fields.map((f) => '📍 ' + (fieldNames[f] || f)).join('\n');
  const orderLink = `${odooUrl}/odoo/sales/${order.id}`;
  return `📢 *تنبيه من ${company}*\n\nيا أستاذ ${employeeName}،\n\nيرجى العلم أن الطلب رقم *(${order.name})* الخاص بالعميل *(${customerName})* تم إنشاؤه ببيانات ناقصة، مما قد يعطل عملية الشحن.\n\n*البيانات المطلوبة:*\n${missingText}\n\nيرجى استكمال البيانات فوراً من خلال الرابط التالي:\n🔗 ${orderLink}\n\nشكراً لتعاونك.`;
}

export async function handleMessage(input, providerConfig) {
  const s = readInput(input);
  if (!s.hasOrder) {
    return 'Paste one Odoo draft order as JSON (or "field: value" lines), for example:\n{"id": 123, "name": "S00123", "partner_id": "Ahmed Ali", "phone": "false", "mobile": "0100000000", "street": "12 Tahrir St", "city": "Cairo", "state_id": "false", "source_id": "false", "note": "Meta", "user_id": "Mona", "customer_note": "تأجيل ليوم التلات"}\nOptional: COMPANY: your company name, ODOO URL: https://your-odoo-domain.com';
  }
  const { ymd, day } = todayParts();
  const user = `Today's Date: ${ymd}\nToday's Day: ${day}\n\nAnalyze the following Odoo order data and provide the JSON response according to the system instructions:\n\n${JSON.stringify(s.order)}`;
  const model = getModelClient(providerConfig);
  const audit = parseAudit(await model.complete(`${SYSTEM}\n\n${user}`));
  if (!audit) return 'The model did not return a valid audit JSON, so nothing was routed. Please try again.';

  const out = [
    `Order ${s.order.name}: action ${audit.action}`,
    `Source: ${audit.extracted_source}`,
    `Missing fields: ${audit.missing_fields.length ? audit.missing_fields.join(', ') : 'none'}`,
    `Customer reference: ${audit.customer_reference ?? 'none'}`,
    `Reason: ${audit.reason || '-'}`,
  ];
  const sa = audit.schedule_activity;
  if (sa.needs_scheduling) out.push(`Follow-up activity: ${sa.summary || '-'} on ${sa.due_date || '(no date)'}`);

  // "Switch" routing, as in the template.
  if (audit.action === 'update_and_alert' || audit.action === 'update_only') {
    out.push('', 'Odoo sale.order update (look up the utm.source id for the source name first):', JSON.stringify({
      model: 'sale.order', id: s.order.id,
      values: { source_id: audit.extracted_source, client_order_ref: audit.customer_reference },
    }, null, 2));
    if (sa.needs_scheduling && sa.due_date) {
      out.push('', 'Odoo mail.activity to create (activity type and model ids as in your Odoo):', JSON.stringify({
        model: 'mail.activity',
        values: { date_deadline: sa.due_date, summary: sa.summary, user_id: s.order.user_id, res_model: 'sale.order', res_id: s.order.id },
      }, null, 2));
    }
  }
  if (audit.action === 'update_and_alert' || audit.action === 'alert_only') {
    out.push('', 'WhatsApp alert for the sales rep:', alertText(s.order, audit, s.company, s.odooUrl));
  }
  if (audit.action === 'nothing') out.push('', 'Nothing to do for this order.');
  return out.join('\n');
}
