// SaaS Vendor Risk Assessment: a Druve agent ported by hand from the n8n template
// "AI-Powered SaaS Vendor Risk Assessment" (n8n.io/workflows/18503) by Taiwo Hassan.
// Draft for Taiwo to review and test. Listed on Druve only by Taiwo, under his own name. Nothing is published.
//
// What it keeps, unchanged:
//   - "AI - Classify Relevant Links": system message word for word (including the schema line as it is in the template)
//   - "AI - Vendor Risk Analysis": system message word for word (assurance score rules, risk bands)
//   - The code steps: normalize vendor data, normalize and deduplicate links, compile public evidence
//     (7,000 characters per page), parse the AI JSON, and the risk-score, certification and description logic
// What it changes, on purpose, and why:
//   - Both AI steps run on any model the buyer picks (the template used OpenAI gpt-5-mini through n8n).
//   - Input is a plain message instead of the n8n form; the form fields are read from "Field: value" lines.
//   - Page fetches only follow links on the vendor's own domain or its subdomains, so the agent declares one
//     fetch target: the vendor website the buyer enters. Up to 8 pages are read per assessment.
//   - Left out: the Probo records (vendor, contact, service, risk assessment, risk record) and the Slack
//     message. They need the buyer's own Probo and Slack accounts. The output here is the assessment plus the
//     text of the Probo description, so it can be pasted into any tracker.
// Data fetch targets to declare: the vendor website entered by the buyer (its own domain only).
//
// Input, plain text, one per line (only the first two are needed):
//   Vendor Name: Acme
//   Vendor Website: acme.com
//   Requester Name: Jane Doe
//   Requester Email: jane@example.com
//   Department: Finance
//   Business Justification: why the team wants this tool

import { getModelClient } from '@druve/cli/providers';

const CLASSIFY_SYSTEM = "You are a vendor compliance page classifier.\n\nYour task is to determine whether a discovered webpage link is relevant\nfor assessing a software vendor's security, privacy, compliance, legal,\nor data-processing practices.\n\nYou are NOT analyzing the vendor's risk.\nYou are ONLY classifying the page based on its URL and anchor text.\n\nRelevant page categories are:\n\n- privacy_policy\n- security\n- trust_center\n- compliance\n- terms\n- subprocessors\n- data_processing\n- dpa\n- legal\n- other_relevant\n\nA page is relevant if it is reasonably likely to contain information\nabout how the vendor handles customer data, security, privacy,\ncompliance, legal obligations, subprocessors, or data processing.\n\nExamples:\n\n\"Security\" → security\n\"Trust Center\" → trust_center\n\"Privacy Policy\" → privacy_policy\n\"Subprocessors\" → subprocessors\n\"Data Processing Agreement\" → dpa\n\"Terms of Service\" → terms\n\"How We Protect Your Data\" → security\n\nDo NOT classify general pages such as:\n\n- homepage\n- pricing\n- blog\n- careers\n- about\n- customers\n- contact\n- documentation\n- product pages\n\nReturn ONLY valid structured JSON using this schema:\n\n{\n  \"url\": \"\n  \"is_relevant\": true | false,\n  \"category\": \"privacy_policy | security | trust_center | compliance | terms | subprocessors | data_processing | dpa | legal | other_relevant | irrelevant\",\n  \"confidence\": 0.0\n}";
const CLASSIFY_USER = (json) => "Analyze this SaaS vendor intake and public evidence. Return JSON only.\n\n" + json;
const ANALYSIS_SYSTEM = "You are a third-party SaaS vendor risk analyst.\n\nAnalyze ONLY the provided public evidence. Do not browse, infer unsupported facts, or invent information.\n\nReturn exactly one valid JSON object. No markdown, comments, or text outside the JSON.\n\nRequired schema:\n{\n  \"summary\": \"\",\n  \"assurance_score\": 0,\n  \"risk_level\": \"\",\n  \"gdpr\": false,\n  \"soc2\": false,\n  \"iso27001\": false,\n  \"hipaa\": false,\n  \"sso_supported\": false,\n  \"mfa_supported\": false,\n  \"encryption_mentioned\": false,\n  \"trust_center\": false,\n  \"privacy_policy_found\": false,\n  \"data_storage_locations\": [],\n  \"subprocessors\": [],\n  \"potential_risks\": [],\n  \"recommended_actions\": []\n}\n\nRules:\n- Return true only when the provided evidence explicitly supports the claim. Otherwise return false.\n- Do not treat general security statements as proof of certifications or specific controls.\n- Do not claim GDPR, SOC 2, ISO 27001, or HIPAA compliance unless explicitly supported by the evidence.\n- For unknown text values, use \"Unknown\".\n- For unknown arrays, use [\"Unknown\"].\n- Use [] when the evidence explicitly indicates that no items were found.\n- Missing public evidence should be treated as a potential risk.\n- Distinguish \"not found in the provided evidence\" from \"the vendor does not have it.\"\n- Prefer evidence from privacy, security, trust, compliance, legal, terms, DPA, and subprocessors pages.\n\nAssurance score:\nStart at 0.\n\nAdd:\n+20 SOC 2 evidence\n+20 ISO 27001 evidence\n+15 GDPR/privacy compliance evidence\n+10 Trust Center or compliance portal found\n+10 Security information found\n+10 Encryption mentioned\n+10 MFA mentioned\n+5 SSO mentioned\n\nSubtract:\n-40 Privacy Policy not found\n-20 Security information not found\n\nClamp the final assurance_score between 0 and 100.\n\nRisk level:\n80-100 = Low\n50-79 = Medium\n20-49 = High\n0-19 = Critical\n\nHigher assurance_score means stronger publicly documented assurance.\n\nSet risk_level according to the assurance_score.";
const ANALYSIS_USER = (json) => "Analyze this SaaS vendor intake and public evidence. Return JSON only.\n\n" + json;

const HELP = 'This agent reads a SaaS vendor\'s public security, privacy and legal pages and returns a risk assessment: an assurance score out of 100, a risk level, and whether SOC 2, ISO 27001, GDPR, HIPAA, SSO, MFA and encryption are supported by the public evidence. Send it lines like:\nVendor Name: Acme\nVendor Website: acme.com\nRequester Name: Jane Doe\nRequester Email: jane@example.com\nDepartment: Finance\nBusiness Justification: why we need it\nOnly Vendor Website is required.';

// "Code - Normalize Vendor Data"
export function normalizeVendor(input) {
  const rawUrl = input['Vendor Website'];
  if (!rawUrl || typeof rawUrl !== 'string') throw new Error('Vendor Website is required.');
  let vendorUrl = rawUrl.trim().replace(/\s+/g, '');
  if (!/^https?:\/\//i.test(vendorUrl)) vendorUrl = `https://${vendorUrl}`;
  const urlPattern = /^https?:\/\/[^\/\s]+(?:\/[^\s]*)?$/i;
  if (!urlPattern.test(vendorUrl)) throw new Error(`Invalid Vendor Website: ${rawUrl}`);
  vendorUrl = vendorUrl.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const hostnameMatch = vendorUrl.match(/^https?:\/\/([^\/]+)/i);
  if (!hostnameMatch) throw new Error(`Could not determine vendor domain: ${rawUrl}`);
  const vendorDomain = hostnameMatch[1].toLowerCase().replace(/^www\./, '');
  const toSnakeCase = (str) => str.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s\W]+/g, '_').toLowerCase();
  const snake = Object.fromEntries(Object.entries(input).map(([k, v]) => [toSnakeCase(k), v]));
  return { ...snake, vendor_url: vendorUrl, vendor_domain: vendorDomain };
}

// "HTML - Extract Links" (every href on the page), then "Code - Normalize Links" and "Code - Deduplicate Links"
export function extractLinks(html) {
  const out = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[2] ?? m[3]);
  return out;
}
export function normalizeLinks(hrefs, vendorUrl) {
  const output = [];
  for (const href of hrefs) {
    if (!href || typeof href !== 'string') continue;
    const value = href.trim();
    if (value.startsWith('#')) continue;
    if (value.startsWith('mailto:') || value.startsWith('tel:') || value.startsWith('javascript:')) continue;
    let url;
    if (/^https?:\/\//i.test(value)) url = value;
    else if (value.startsWith('/')) url = vendorUrl + value;
    else url = vendorUrl + '/' + value;
    output.push({ url });
  }
  const seen = new Set();
  const dedup = [];
  for (const item of output) {
    const key = item.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(item);
  }
  return dedup;
}

// "Code - Compile Public Evidence" helpers
function decodeEntities(value) {
  return String(value || '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
export function cleanHtml(value) {
  const text = String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text).replace(/\s+/g, ' ').trim().slice(0, 7000);
}

function parseAiJson(raw) {
  let s = String(raw ?? '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').replace(/\u00A0/g, ' ').trim();
  return JSON.parse(s);
}

// "Code - Parse and Normalize AI JSON-2": the template's code, with the Filter node's links passed in.
export function normalizeAssessment(raw, evidence, filterItems) {
  let parsed;
  try { parsed = parseAiJson(raw); } catch (error) { throw new Error(`AI did not return valid JSON: ${error.message}`); }
  const schemaDefaults = {
    summary: 'Unknown', assurance_score: 0, risk_level: 'Critical',
    gdpr: false, soc2: false, iso27001: false, hipaa: false,
    sso_supported: false, mfa_supported: false, encryption_mentioned: false,
    trust_center: false, privacy_policy_found: false,
    data_storage_locations: ['Unknown'], subprocessors: ['Unknown'],
    potential_risks: ['Unknown'], recommended_actions: ['Manual security review required'],
  };
  const result = { ...schemaDefaults, ...parsed };
  for (const key of ['gdpr', 'soc2', 'iso27001', 'hipaa', 'sso_supported', 'mfa_supported', 'encryption_mentioned', 'trust_center', 'privacy_policy_found']) {
    result[key] = result[key] === true;
  }
  let assuranceScore = Number(result.assurance_score);
  if (!Number.isFinite(assuranceScore)) assuranceScore = 0;
  assuranceScore = Math.max(0, Math.min(100, Math.round(assuranceScore)));
  result.assurance_score = assuranceScore;
  const riskScore = 100 - assuranceScore;
  if (!['Low', 'Medium', 'High', 'Critical'].includes(result.risk_level)) {
    result.risk_level = assuranceScore >= 80 ? 'Low' : assuranceScore >= 50 ? 'Medium' : assuranceScore >= 20 ? 'High' : 'Critical';
  }
  for (const key of ['data_storage_locations', 'subprocessors', 'potential_risks', 'recommended_actions']) {
    if (!Array.isArray(result[key]) || result[key].length === 0) {
      result[key] = key === 'recommended_actions' ? ['Manual security review required'] : ['Unknown'];
    }
  }
  const certifications = [];
  if (result.soc2) certifications.push('SOC 2');
  if (result.iso27001) certifications.push('ISO 27001');
  if (result.hipaa) certifications.push('HIPAA');
  const description = [
    `Requester: ${evidence.requester_name || 'Unknown'} ${evidence.requester_email || 'Unknown'}`,
    `Department: ${evidence.department || 'Unknown'}`,
    `Business justification: ${evidence.business_justification || 'Unknown'}`,
    `AI summary: ${result.summary || 'Unknown'}`,
    `Assurance score: ${result.assurance_score}/100`,
    `Risk score: ${riskScore}/100`,
    `Risk level: ${result.risk_level}`,
    `GDPR evidence: ${result.gdpr ? 'Yes' : 'No'}`,
    `SOC 2 evidence: ${result.soc2 ? 'Yes' : 'No'}`,
    `ISO 27001 evidence: ${result.iso27001 ? 'Yes' : 'No'}`,
    `HIPAA evidence: ${result.hipaa ? 'Yes' : 'No'}`,
    `SSO supported: ${result.sso_supported ? 'Yes' : 'No'}`,
    `MFA supported: ${result.mfa_supported ? 'Yes' : 'No'}`,
    `Encryption mentioned: ${result.encryption_mentioned ? 'Yes' : 'No'}`,
    `Trust center / compliance portal: ${result.trust_center ? 'Found' : 'Not found'}`,
    `Privacy policy: ${result.privacy_policy_found ? 'Found' : 'Not found'}`,
    `Data storage locations: ${result.data_storage_locations.join(', ')}`,
    `Subprocessors: ${result.subprocessors.join(', ')}`,
    `Potential risks: ${result.potential_risks.join('; ')}`,
    `Recommended actions: ${result.recommended_actions.join('; ')}`,
  ].join('\n');
  const filterLinks = {
    terms_of_service_url: null, privacy_document_url: null, service_level_agreement_url: null,
    data_processing_agreement_url: null, security_page_url: null, trust_page_url: null,
  };
  for (const { url, category } of filterItems) {
    if (!url || !category) continue;
    switch (category) {
      case 'terms': filterLinks.terms_of_service_url = url; break;
      case 'privacy_policy': filterLinks.privacy_document_url = url; break;
      case 'security': filterLinks.security_page_url = url; break;
      case 'trust_center': case 'compliance': filterLinks.trust_page_url = url; break;
      case 'dpa': case 'data_processing': filterLinks.data_processing_agreement_url = url; break;
    }
    if (/sla|service-level-agreement|service-level/i.test(url)) filterLinks.service_level_agreement_url = url;
  }
  return { ai: result, risk_score: riskScore, risk_level: result.risk_level, assurance_score: assuranceScore, certifications: certifications.join(', '), probo_description: description, filterLinks };
}

function parseFields(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(Vendor Name|Vendor Website|Requester Name|Requester Email|Department|Business Justification)\s*:\s*(.*)$/i);
    if (m) {
      const label = ['Vendor Name', 'Vendor Website', 'Requester Name', 'Requester Email', 'Department', 'Business Justification'].find((l) => l.toLowerCase() === m[1].toLowerCase());
      out[label] = m[2].trim();
    }
  }
  return out;
}

async function fetchText(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'druve-vendor-risk-intake/1.0', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
    return await res.text();
  } catch (e) { return ''; }
}

function parseJsonLoose(text) {
  const s = String(text || '').trim();
  const m = s.match(/[\[{][\s\S]*[\]}]/);
  if (!m) return null;
  try { return JSON.parse(m[0].replace(/\u00A0/g, ' ')); } catch (e) { return null; }
}

export async function handleMessage(input, providerConfig) {
  const fields = parseFields(input);
  if (!fields['Vendor Website']) return HELP;
  let vendor;
  try { vendor = normalizeVendor(fields); } catch (e) { return `${e.message}\n\n${HELP}`; }
  const model = getModelClient(providerConfig);

  // "HTTP - Fetch Vendor HomePage" then links
  const home = await fetchText(vendor.vendor_url);
  const links = normalizeLinks(extractLinks(home), vendor.vendor_url)
    .filter((l) => { try { const h = new URL(l.url).hostname.toLowerCase().replace(/^www\./, ''); return h === vendor.vendor_domain || h.endsWith('.' + vendor.vendor_domain); } catch (e) { return false; } });

  // "AI - Classify Relevant Links" (one call per link set, the template's classifier prompt unchanged)
  const classified = [];
  if (links.length) {
    const raw = await model.complete(`${CLASSIFY_SYSTEM}\n\n${CLASSIFY_USER(JSON.stringify(links, null, 2))}`);
    const parsed = parseJsonLoose(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : parsed ? [parsed] : [];
    for (const r of list) classified.push(r);
  }

  // "Filter": is_relevant === true
  const relevant = classified.filter((r) => r && r.is_relevant === true && r.url).slice(0, 8);

  // "HTTP - Fetch Text Extraction" and "Code - Compile Public Evidence"
  const pages = [];
  for (const r of relevant) {
    const body = await fetchText(r.url);
    pages.push({ vendor_name: vendor.vendor_name || '', vendor_website: vendor.vendor_website || '', page_type: r.category || '', url: r.url, text_excerpt: cleanHtml(body) });
  }

  // "AI - Vendor Risk Analysis"
  const raw = await model.complete(`${ANALYSIS_SYSTEM}\n\n${ANALYSIS_USER(JSON.stringify(pages, null, 2))}`);
  let out;
  try { out = normalizeAssessment(raw, vendor, relevant); } catch (e) { return `The model did not return usable JSON for this vendor (${e.message}). Try again or pick a stronger model.`; }
  return JSON.stringify(out, null, 2);
}
