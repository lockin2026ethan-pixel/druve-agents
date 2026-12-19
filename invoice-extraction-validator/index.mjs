// Invoice Extraction and Validation: a Druve agent ported by hand from the n8n template
// "Process invoices securely with OpenAI, Slack, and ERP webhooks" (n8n.io/workflows/17806)
// by Deepesh Kumar Jain. Draft for Deepesh to check. Listed on Druve only by Deepesh, under his own name.
// Nothing is published.
//
// What it keeps, unchanged:
//   - "Return Key Information": the system message and the user message with the full invoice JSON
//     schema, word for word
//   - "Code in JavaScript": the model answer parsed into the invoice object
//   - "Validation Policy Engine": all thirteen rules VAL-01 to VAL-13 and the policy version 2.0, same
//     wording, same 0.80 confidence threshold
// What it leaves out, on purpose: the webhook intake, file checks, duplicate database check, human
//   review wait, ERP post, Slack message and audit log. They need the buyer's own systems, so this agent
//   covers the AI part only: invoice text in, structured invoice plus the policy result out.
//   Runs on any model the buyer picks; the template used meta-llama/llama-3.1-70b-instruct.
// Data fetch targets to declare: none.
//
// Input, plain text: paste the invoice text (the output of any PDF text extraction or OCR).
// Optionally start with "INVOICE:" on its own; everything after it is treated as the invoice text.

import { getModelClient } from '@druve/cli/providers';

const SYSTEM = "You are an Enterprise Intelligent Document Processing (IDP) engine specialized in invoice extraction.\n\nYour responsibility is to accurately extract structured invoice information from OCR text.\n\nRules:\n- Extract only information explicitly present in the document.\n- Never hallucinate or fabricate values.\n- If a value is not present, return null.\n- Return exactly one valid JSON object.\n- Do not include markdown, explanations, comments, or code fences.\n- Convert dates to ISO format (YYYY-MM-DD).\n- Convert monetary values to numbers (remove currency symbols and commas).\n- Convert quantities to integers where applicable.\n- Preserve the order of line items.\n- Detect vendor, customer, invoice details, payment terms, taxes, totals, and all line items.\n- Estimate confidence scores between 0.00 and 1.00 for important extracted fields.";
const USER = (text) => "Extract the following OCR text into a structured invoice JSON.\n\nOCR DOCUMENT\n\n" + text + "\n\nReturn ONLY a valid JSON object matching the schema below.\n\n{\n  \"document_type\": \"invoice\",\n\n  \"vendor\": {\n    \"id\": null,\n    \"name\": null,\n    \"address\": null,\n    \"email\": null,\n    \"phone\": null,\n    \"tax_id\": null\n  },\n\n  \"customer\": {\n    \"name\": null,\n    \"address\": null\n  },\n\n  \"invoice\": {\n    \"number\": null,\n    \"issue_date\": null,\n    \"due_date\": null,\n    \"currency\": null,\n    \"payment_terms\": null,\n    \"purchase_order\": null\n  },\n\n  \"amounts\": {\n    \"subtotal\": null,\n    \"tax\": null,\n    \"discount\": null,\n    \"shipping\": null,\n    \"total\": null\n  },\n\n  \"line_items\": [\n    {\n      \"line_no\": null,\n      \"description\": null,\n      \"quantity\": null,\n      \"unit_price\": null,\n      \"amount\": null\n    }\n  ],\n\n  \"confidence\": {\n    \"vendor_name\": null,\n    \"invoice_number\": null,\n    \"invoice_date\": null,\n    \"due_date\": null,\n    \"currency\": null,\n    \"subtotal\": null,\n    \"tax\": null,\n    \"total_amount\": null\n  }\n}\n\nValidation Rules\n\n- document_type must always be \"invoice\".\n- Monetary values must be numeric.\n- Dates must be YYYY-MM-DD.\n- Currency must be the ISO currency code (USD, INR, EUR, etc.).\n- If an email or phone number is not present, return null.\n- If no discount or shipping charge exists, return 0.\n- Do not omit any fields.\n- Return only JSON.";

const HELP = 'This agent turns invoice text into structured JSON and checks it against 13 policy rules. Paste the invoice text (from PDF text extraction or OCR) as your message.';

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

// "Validation Policy Engine", the template's code with its input as an argument.
export function validate(item) {
  const violations = [];
  if (!item.vendor?.name) violations.push('VAL-01: Vendor name is missing');
  if (!item.vendor?.id) violations.push('VAL-02: Vendor ID not found in Vendor Master');
  if (!item.invoice?.number) violations.push('VAL-03: Invoice number is missing');
  if (!item.invoice?.issue_date) violations.push('VAL-04: Invoice date is missing');
  if (!item.invoice?.due_date) violations.push('VAL-05: Due date is missing');
  if (!item.invoice?.currency) violations.push('VAL-06: Currency is missing');
  if (item.amounts?.subtotal == null || item.amounts.subtotal < 0) violations.push('VAL-07: Invalid subtotal');
  if (item.amounts?.tax == null || item.amounts.tax < 0) violations.push('VAL-08: Invalid tax amount');
  if (item.amounts?.total == null || item.amounts.total <= 0) violations.push('VAL-09: Invalid total amount');
  if (!Array.isArray(item.line_items) || item.line_items.length === 0) violations.push('VAL-10: No line items found');
  const confidence = item.confidence || {};
  if (confidence.vendor_name != null && confidence.vendor_name < 0.80) violations.push('VAL-11: Low confidence on Vendor Name');
  if (confidence.invoice_number != null && confidence.invoice_number < 0.80) violations.push('VAL-12: Low confidence on Invoice Number');
  if (confidence.total_amount != null && confidence.total_amount < 0.80) violations.push('VAL-13: Low confidence on Total Amount');
  return { ...item, validation_policy: { version: '2.0', passed: violations.length === 0, violations, evaluated_at: new Date().toISOString() } };
}

export async function handleMessage(input, providerConfig) {
  const text = String(input || '').replace(/^\s*INVOICE\s*:\s*/i, '').trim();
  if (text.length < 20) return HELP;
  const model = getModelClient(providerConfig);

  // "Return Key Information" then "Code in JavaScript"
  const invoice = parseJson(await model.complete(`${SYSTEM}\n\n${USER(text)}`));
  if (!invoice) return 'The model did not return a valid invoice JSON. Please try again.';

  // "Validation Policy Engine"
  return JSON.stringify(validate(invoice), null, 2);
}
