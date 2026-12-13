// Lead Intake Scorer: a Druve agent ported by hand from the n8n template
// "Score and log form leads with Google Gemini, Google Sheets and Gmail"
// by Muhammad Tayyab (https://n8n.io/workflows/22747). Draft for Muhammad to check.
// Credit: Muhammad Tayyab, GitHub https://github.com/motayyabautomation ; LeadPilot case study:
// https://github.com/motayyabautomation/Leadpilot-CaseStudy
// Listed on Druve only by Muhammad, under his own name. Nothing is published.
//
// What it keeps, unchanged:
//   - "Clean Lead & Spam Check": the same cleaning, the same email check, and the same
//     spam rule (more than 2 links in the message is spam; the hidden honeypot field still
//     counts if a buyer passes it in). Changed at Muhammad's request (12 Dec): https://www.
//     counts as one link; a failed model call is retried once, then that enquiry is marked
//     Needs review and the rest carry on; enquiries beyond 25 are named so the buyer can resend
//   - "Settings": business name, business type, services, service area, hot score (default 70)
//   - "AI: Score Lead": the system prompt and the enquiry prompt, word for word
//   - "Lead Score Format": category, score, urgency, reason, missing_info, reply_draft
//   - "Prepare Row": score clamped to 0-100, defaults Needs review / Medium, status New
//   - "Hot Lead?" (score >= hot score) and the hot-lead alert text from "Email Hot Lead Alert"
// What changes: no n8n Form, no Google Sheets row and no Gmail send. The buyer pastes one or
//   more enquiries and gets the scored rows, the drafted replies and the hot-lead alerts back.
//   The template's structured output parser becomes a JSON instruction at the end of the prompt.
//   Runs on any model the buyer picks; the template used Gemini Flash Lite at temperature 0.2.
// Data fetch targets to declare: none.
//
// Input, plain text (settings lines are optional, enquiries are separated by a line of ---):
//   BUSINESS: Bright Build Co
//   TYPE: home repair and remodeling company
//   SERVICES: kitchen and bathroom remodels, repairs, painting, flooring
//   AREA: Springfield and nearby towns
//   HOT SCORE: 70
//   ---
//   Name: Jane Smith
//   Email: jane@example.com
//   Phone: 555 0100
//   Service: Kitchen remodel
//   Location: Springfield 12345
//   Message: We want to redo our kitchen this spring, about 12 square metres.
// Or JSON: {"settings": {...}, "enquiries": [{"name": "...", "email": "...", ...}]}

import { getModelClient } from '@druve/cli/providers';

const DEFAULT_SETTINGS = {
  business_name: 'Your Business Name',
  business_type: 'home repair and remodeling company',
  services: 'kitchen and bathroom remodels, repairs, painting, flooring',
  service_area: 'Springfield and nearby towns',
  hot_score: 70,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const clean = (v) => (v === undefined || v === null ? '' : String(v).replace(/\s+/g, ' ').trim());

const SETTING_KEYS = {
  business: 'business_name', 'business name': 'business_name', type: 'business_type',
  'business type': 'business_type', services: 'services', area: 'service_area',
  'service area': 'service_area', 'hot score': 'hot_score',
};
const LEAD_KEYS = {
  name: 'name', 'full name': 'name', email: 'email', phone: 'phone', 'phone number': 'phone',
  service: 'service', 'service needed': 'service', location: 'location', 'city or zip code': 'location',
  city: 'location', message: 'message', 'project details': 'message', details: 'message',
  'leave this field empty': 'honeypot', honeypot: 'honeypot',
};

function parseBlock(text, keys) {
  const out = {};
  let last = null;
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*([A-Za-z ]{2,24})\s*:\s*(.*)$/);
    const key = m ? keys[m[1].trim().toLowerCase()] : undefined;
    if (key) { out[key] = m[2]; last = key; }
    else if (last === 'message' && line.trim()) out.message += ' ' + line.trim();
  }
  return out;
}

export function readInput(input) {
  const raw = String(input || '').trim();
  let settings = { ...DEFAULT_SETTINGS };
  let enquiries = [];
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      settings = { ...settings, ...(j.settings || {}) };
      enquiries = Array.isArray(j.enquiries) ? j.enquiries : j.enquiry ? [j.enquiry] : [];
    } catch (e) { /* fall through to plain text */ }
  }
  if (!enquiries.length) {
    for (const block of raw.split(/\n\s*-{3,}\s*\n/)) {
      const s = parseBlock(block, SETTING_KEYS);
      const l = parseBlock(block, LEAD_KEYS);
      Object.assign(settings, s);
      if (l.message || l.name || l.email) enquiries.push(l);
    }
  }
  const hs = Number(settings.hot_score);
  settings.hot_score = Number.isFinite(hs) ? Math.max(0, Math.min(100, hs)) : 70;
  return { settings, enquiries: enquiries.slice(0, MAX_ENQUIRIES), skipped: enquiries.slice(MAX_ENQUIRIES) };
}

const MAX_ENQUIRIES = 25;

// "Clean Lead & Spam Check", same rules as the template, except that https://www. now counts
// as one link, not two (Muhammad's fix, 12 Dec).
export function cleanLead(f) {
  const email = clean(f.email).toLowerCase();
  const message = clean(f.message);
  const links = (message.match(/(?:https?:\/\/)?www\.|https?:\/\//g) || []).length;
  const honeypot = clean(f.honeypot);
  return {
    received_at: new Date().toISOString(),
    name: clean(f.name),
    email: EMAIL_RE.test(email) ? email : '',
    phone: clean(f.phone),
    service: clean(f.service),
    location: clean(f.location),
    message,
    is_spam: honeypot !== '' || links > 2,
  };
}

const SYSTEM = (s) => `You are the lead-intake assistant for ${s.business_name}, a ${s.business_type}.
Services offered: ${s.services}.
Service area: ${s.service_area}.
Judge ONLY from the enquiry text. Never invent details.
category: "Qualified" (clear job we do, in our area, reachable), "Needs review" (unclear scope, location or contact), or "Not a fit" (service we don't offer, outside area, or spam).
score: 0-100, how likely this is a good-fit, ready-to-buy lead.
urgency: High, Medium or Low.
reason: one short sentence explaining the score.
missing_info: what we still need to know (empty string if nothing).
reply_draft: a short, friendly first reply (max 100 words) that asks for any missing info. Never quote prices or promise dates.`;

const ENQUIRY = (l) => `Classify this enquiry:

Name: ${l.name}
Email provided: ${l.email ? 'yes' : 'no'}
Phone provided: ${l.phone ? 'yes' : 'no'}
Service requested: ${l.service || '(not given)'}
Location: ${l.location || '(not given)'}
Message: ${l.message || '(empty)'}`;

const FORMAT = `Answer with one JSON object only, in this shape:
{
  "category": "Qualified",
  "score": 85,
  "urgency": "High",
  "reason": "Clear kitchen remodel request in our service area with phone and email.",
  "missing_info": "Preferred start date",
  "reply_draft": "Hi Jane, thanks for reaching out about your kitchen remodel..."
}`;

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return {};
  try { return JSON.parse(m[0]); } catch (e) { return {}; }
}

// "Prepare Row", same defaults and clamp as the template.
export function prepareRow(lead, ai) {
  const score = Math.max(0, Math.min(100, parseInt(ai.score, 10) || 0));
  return {
    ...lead,
    category: ai.category || 'Needs review',
    score,
    urgency: ai.urgency || 'Medium',
    ai_reason: ai.reason || '',
    missing_info: ai.missing_info || '',
    reply_draft: ai.reply_draft || '',
    status: 'New',
  };
}

// Body of "Email Hot Lead Alert", as text.
function hotAlert(r) {
  return [
    `Hot lead: ${r.name} - ${r.service} (${r.score}/100)`,
    `New hot lead (${r.score}/100, ${r.urgency} urgency)`,
    '',
    `Name: ${r.name}`,
    `Phone: ${r.phone || '-'}`,
    `Email: ${r.email || '-'}`,
    `Service: ${r.service}`,
    `Location: ${r.location || '-'}`,
    '',
    'Message:',
    r.message,
    '',
    `Why it scored high: ${r.ai_reason}`,
    `Still need: ${r.missing_info || 'nothing'}`,
    '',
    'Suggested reply (edit before sending):',
    r.reply_draft,
  ].join('\n');
}

export async function handleMessage(input, providerConfig) {
  const { settings, enquiries, skipped } = readInput(input);
  if (!enquiries.length) {
    return [
      'Paste one or more enquiries (separate them with a line of ---). Business settings are optional:',
      '',
      'BUSINESS: Bright Build Co',
      'TYPE: home repair and remodeling company',
      'SERVICES: kitchen and bathroom remodels, repairs, painting, flooring',
      'AREA: Springfield and nearby towns',
      'HOT SCORE: 70',
      '---',
      'Name: Jane Smith',
      'Email: jane@example.com',
      'Phone: 555 0100',
      'Service: Kitchen remodel',
      'Location: Springfield 12345',
      'Message: We want to redo our kitchen this spring.',
    ].join('\n');
  }

  const model = getModelClient(providerConfig);
  const rows = [];
  const spam = [];
  for (const raw of enquiries) {
    const lead = cleanLead(raw);
    if (lead.is_spam) { spam.push(lead); continue; }
    // One retry per enquiry; if it still fails, mark it Needs review and carry on with the rest.
    let ai = {};
    let failed = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        ai = parseJson(await model.complete(`${SYSTEM(settings)}\n\n${ENQUIRY(lead)}\n\n${FORMAT}`));
        failed = false;
        if (Object.keys(ai).length) break;
      } catch (e) {
        failed = true;
      }
    }
    const row = prepareRow(lead, ai);
    if (!Object.keys(ai).length) {
      row.category = 'Needs review';
      row.ai_reason = failed
        ? 'The model call failed twice, so this lead was left for review.'
        : 'The model did not return a readable answer, so this lead was left for review.';
    }
    rows.push(row);
  }

  const hot = rows.filter((r) => r.score >= settings.hot_score);
  const out = [`Scored ${rows.length} enquir${rows.length === 1 ? 'y' : 'ies'} for ${settings.business_name}. Hot score: ${settings.hot_score}.`];
  if (skipped.length) out.push(`Not scored: ${skipped.length} enquir${skipped.length === 1 ? 'y' : 'ies'} beyond the first ${MAX_ENQUIRIES} (${skipped.map((l) => clean(l.name) || clean(l.email) || '(no name)').join(', ')}). Send them in another run.`);
  if (spam.length) out.push(`Skipped as spam (honeypot filled or more than 2 links): ${spam.map((s) => s.name || s.email || '(no name)').join(', ')}`);
  for (const r of rows) {
    out.push(
      `\n## ${r.name || '(no name)'}: ${r.category}, ${r.score}/100, ${r.urgency} urgency`,
      `Service: ${r.service || '-'} | Location: ${r.location || '-'} | Email: ${r.email || '-'} | Phone: ${r.phone || '-'}`,
      `Reason: ${r.ai_reason}`,
      `Still need: ${r.missing_info || 'nothing'}`,
      `Draft reply: ${r.reply_draft}`,
    );
  }
  if (hot.length) out.push('\n# Hot lead alerts', ...hot.map((r) => '\n' + hotAlert(r)));
  out.push('\nRows (JSON, ready for a sheet):', JSON.stringify(rows, null, 2));
  return out.join('\n');
}
