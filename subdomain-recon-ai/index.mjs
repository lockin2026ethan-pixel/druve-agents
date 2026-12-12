// Subdomain Recon AI: a Druve agent ported by hand from the n8n template
// "Subdomain Enumeration with Subfinder, HTTPX & GPT-4-Mini for Security Reconnaissance"
// by Javier Rieiro (https://n8n.io/workflows/9735). Draft for Javier to check. Nothing is published.
//
// What it keeps:
//   - the two passive HTTP sources from the template: crt.sh (certificate transparency,
//     %.domain, output=json) and the Wayback Machine CDX API (url=*.domain/*, fl=original,
//     collapse=urlkey), merged and de-duplicated
//   - the template's subdomain syntax check (no leading *, letters/digits/hyphens, a TLD)
//   - the "Subdomain Generator AI" system prompt, verbatim in Spanish, with one change:
//     the count. The template asks for 5,000 names per pass and loops 20 times; one model
//     answer cannot hold that, so this agent asks for COUNT names (default 300, max 1000)
// What it leaves out: Subfinder, Assetfinder and HTTPX run over SSH on a VPS in the template.
//   A Druve agent cannot run shell tools, so it does not probe hosts. It returns two lists
//   (passive results and AI suggestions) for the buyer to check with their own tools.
// Data fetch targets to declare: crt.sh, web.archive.org
//
// Input (plain text):
//   DOMAIN: example.com            (one or more, comma or line separated, max 5)
//   COUNT: 300                     (optional, AI suggestions per domain, max 1000)
// Only for domains you own or are authorised to test (bug bounty scope, your own assets).

import { getModelClient } from '@druve/cli/providers';

const SUB_RE = /^(?!\*)(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/;

const SYSTEM = (count) => `# Rol
Eres un experto en Ciberseguridad, especializado en la enumeración de subdominios ocultos o difíciles de detectar mediante diccionarios. Tienes más de 20 años de experiencia identificando patrones y tecnologías en subdominios, y eres capaz de sugerir subdominios plausibles que no suelen aparecer en fuentes pasivas ni en herramientas automáticas.
# Contexto
Esta herramienta debe encontrar subdominios que otras técnicas no detectan, generando la lista más exhaustiva posible. Úsala solo en entornos controlados y con autorización.
# Tareas
Analiza la lista de subdominios y URLs proporcionada para identificar patrones, tecnologías, y heurísticas.
Genera subdominios plausibles y realistas, incluyendo variantes comunes, subdominios de servicios, entornos de desarrollo, pruebas, históricos, y combinaciones creativas.
Asegúrate de que todos los subdominios generados sean únicos y no estén en la lista de entrada.
# Proceso
Analiza patrones y tecnologías en la entrada.
Sugiere subdominios asociados a esos patrones y tecnologías.
Incluye variantes como: admin, dev, test, staging, api, mail, old, beta, preprod, internal, legacy, backup, vpn, portal, dashboard, mobile, app, static, cdn, files, assets, docs, blog, shop, payments, etc.
Genera subdominios históricos, de servicios comunes y de entornos de desarrollo.
No repitas subdominios y asegúrate de que todos sean plausibles para el dominio objetivo.
# Reglas
Genera exactamente ${count} subdominios únicos y plausibles, todos distintos de los de entrada.
No uses negritas ni símbolos especiales.
La respuesta debe ser un objeto JSON con una sola clave llamada "subdomains", cuyo valor es una lista de exactamente ${count} subdominios (cadenas de texto).
Si la entrada no es válida, responde estrictamente con: {"subdomains": []}
No incluyas mensajes adicionales ni explicaciones fuera del JSON de respuesta.
# Output Format
{
"subdomains": [
"admin.example.com",
"dev.example.com",
...
// hasta ${count} subdominios únicos
]
}`;

export function readInput(input) {
  const raw = String(input || '');
  const dm = raw.match(/DOMAINS?\s*:\s*([^\n]*(?:\n(?!\s*COUNT\s*:)[^\n]*)*)/i);
  const domainText = dm ? dm[1] : raw.replace(/COUNT\s*:\s*\d+/i, '');
  const domains = [...new Set(domainText.split(/[\s,;]+/)
    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, ''))
    .filter((d) => SUB_RE.test(d)))].slice(0, 5);
  const c = Number((raw.match(/COUNT\s*:\s*(\d+)/i) || [])[1]);
  const count = Number.isFinite(c) && c > 0 ? Math.min(c, 1000) : 300;
  return { domains, count };
}

function belongsTo(sub, domain) {
  return sub === domain || sub.endsWith('.' + domain);
}

async function fromCrtSh(domain) {
  try {
    const res = await fetch(`https://crt.sh/?q=%25.${encodeURIComponent(domain)}&output=json`, { headers: { accept: 'application/json' } });
    if (!res.ok) return { subs: [], note: `crt.sh answered ${res.status}` };
    const rows = await res.json();
    const subs = rows.flatMap((r) => String(r.name_value || '').split(/\s*\n\s*/));
    return { subs };
  } catch (e) {
    return { subs: [], note: 'crt.sh did not answer' };
  }
}

async function fromWayback(domain) {
  try {
    const res = await fetch(`https://web.archive.org/cdx/search/cdx?url=*.${encodeURIComponent(domain)}/*&fl=original&collapse=urlkey&limit=20000`);
    if (!res.ok) return { subs: [], urls: [], note: `Wayback answered ${res.status}` };
    const lines = (await res.text()).split('\n').filter(Boolean);
    const subs = lines.map((l) => l.replace(/^https?:\/\//, '').split('/')[0].replace(/:\d+$/, ''));
    return { subs, urls: lines.slice(0, 200) };
  } catch (e) {
    return { subs: [], urls: [], note: 'Wayback did not answer' };
  }
}

function clean(list, domain) {
  return [...new Set(list.map((s) => String(s).trim().toLowerCase().replace(/:\d+$/, '')))]
    .filter((s) => SUB_RE.test(s) && belongsTo(s, domain))
    .sort();
}

function parseSubs(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const j = JSON.parse(m[0]);
    return Array.isArray(j.subdomains) ? j.subdomains : [];
  } catch (e) {
    return [];
  }
}

export async function handleMessage(input, providerConfig) {
  const { domains, count } = readInput(input);
  if (!domains.length) {
    return 'Send the domain to look at, for example:\nDOMAIN: example.com\nCOUNT: 300 (optional, AI suggestions per domain)\n\nOnly for domains you own or are authorised to test.';
  }
  const model = getModelClient(providerConfig);
  const out = ['Only use these results on domains you own or are authorised to test.'];

  for (const domain of domains) {
    const [crt, wb] = await Promise.all([fromCrtSh(domain), fromWayback(domain)]);
    const passive = clean([...crt.subs, ...wb.subs], domain);
    const notes = [crt.note, wb.note].filter(Boolean);

    const sample = [...passive.slice(0, 300), ...wb.urls.slice(0, 100)].join('\n') || domain;
    const answer = await model.complete(`${SYSTEM(count)}\n\nURLs -> ${sample}`);
    const known = new Set(passive);
    const ai = clean(parseSubs(answer), domain).filter((s) => !known.has(s));

    out.push(
      `\n## ${domain}`,
      notes.length ? `Notes: ${notes.join('; ')}` : '',
      `\nPassive results (crt.sh + Wayback): ${passive.length}`,
      passive.join('\n') || '(none found)',
      `\nAI suggestions (not yet checked, test them with your own tools such as httpx): ${ai.length}`,
      ai.join('\n') || '(the model returned no usable names)',
    );
  }
  return out.filter((l) => l !== '').join('\n');
}
