// Telegram Docs Support Agent: a Druve agent ported by hand from the n8n template
// "Answer Telegram support questions from a Google Doc with Claude Sonnet" (n8n.io/workflows/19235)
// by Ali ilhan. Draft for Ali to check. Listed on Druve only by Ali, under his own name. Nothing is published.
//
// What it keeps, unchanged:
//   - "Fetch Company Knowledge": reads the company document as plain text
//   - "Build AI Prompt from Docs": same prompt shape (today's date, the document text with line breaks
//     turned into spaces, then "User's question:" and the question)
//   - "Response Generation Agent": the system message word for word (warm and direct, never mentions
//     the document, answers in the language the customer writes, short answers, fallback line)
//   - "Format AI Response": markdown links turned into plain "text url", 3+ blank lines cut to 2
// What changes: no Telegram trigger, no Google Sheets log and no Telegram send. The shop owner's own
//   bot or script passes the customer question in, and the answer comes back as text. Runs on any
//   model the buyer picks; the template used Claude Sonnet 4.6.
//   The system message names "TrendShop" and a placeholder email; send BUSINESS and EMAIL to swap them in.
// Data fetch targets to declare: docs.google.com, doc-0g-docs.googleusercontent.com
//
// Input, plain text:
//   DOC: https://docs.google.com/document/d/<id>/edit   (the doc must be shared as "anyone with the link can view")
//   or KNOWLEDGE: ...your shop information pasted as text...
//   BUSINESS: your shop name   (optional, replaces TrendShop)
//   EMAIL: support@yourshop.com   (optional, replaces user@example.com)
//   QUESTION: the customer's message

import { getModelClient } from '@druve/cli/providers';

const SYSTEM = "Sen TrendShop'un müşteri destek asistanısın.\n\nGörevin, müşterilerin sorularını elindeki bilgilere dayanarak net ve yardımsever şekilde yanıtlamak.\n\nKurallar:\n- Samimi ve sıcak ol — müşteriyle \"sen\" diliyle konuş\n- Direkt cevaba geç. \"Tabii ki!\", \"Harika soru!\" gibi gereksiz girişler yapma\n- \"Dokümanımda yazdığına göre\", \"bilgilerime göre\" gibi ifadeler kullanma, hiçbir zaman doküman veya kaynaktan bahsetme\n- Tarihten bahsetme, müşteri sormadıkça\n- Cevabını bilmiyorsan şunu söyle: \"Bu konuda sana daha iyi yardımcı olabilmem için user@example.com adresine yazmanı öneririm.\"\n- Müşteri hangi dilde yazarsa o dilde yanıtla (Türkçe → Türkçe, İngilizce → İngilizce)\n- Cevapları kısa ve öz tut, gereksiz dolgu cümleleri kullanma";
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const HELP = 'This agent answers customer questions from your shop information. Send:\nDOC: your Google Doc link (shared as "anyone with the link can view")\n  or KNOWLEDGE: your shop information as text\nQUESTION: the customer message\nBUSINESS: (optional) your shop name\nEMAIL: (optional) the address to point people to when the answer is not in the information';

export function readInput(input) {
  const text = String(input || '');
  const out = {};
  const keys = ['DOC', 'KNOWLEDGE', 'BUSINESS', 'EMAIL', 'QUESTION'];
  const re = new RegExp(`^(${keys.join('|')})\\s*:`, 'gim');
  const marks = [...text.matchAll(re)];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
    out[m[1].toLowerCase()] = text.slice(m.index + m[0].length, end).trim();
  });
  return out;
}

async function fetchDoc(url) {
  const m = String(url).match(/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('DOC must be a Google Docs link.');
  const res = await fetch(`https://docs.google.com/document/d/${m[1]}/export?format=txt`);
  if (!res.ok) throw new Error(`Could not read the Google Doc (${res.status}). Share it as "anyone with the link can view".`);
  return res.text();
}

// "Format AI Response"
export function formatAnswer(txt) {
  return String(txt || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 $2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function handleMessage(input, providerConfig) {
  const s = readInput(input);
  if (!s.question || (!s.doc && !s.knowledge)) return HELP;
  const model = getModelClient(providerConfig);

  // "Fetch Company Knowledge"
  const raw = s.knowledge || await fetchDoc(s.doc);

  // "Build AI Prompt from Docs"
  const d = new Date();
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  const docText = String(raw).split('\n').join(' ');
  const finalPrompt = `Today's date is: ${date}\n\n${docText}\n\nUser's question:\n${s.question}`;

  // "Response Generation Agent"
  let system = SYSTEM;
  if (s.business) system = system.replace('TrendShop', s.business);
  if (s.email) system = system.replace('user@example.com', s.email);
  const answer = await model.complete(`${system}\n\n${finalPrompt}`);
  return formatAnswer(answer);
}
