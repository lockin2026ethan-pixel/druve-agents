// Shopify Product to SEO Blog: a Druve agent ported by hand from the n8n template
// "Turn new Shopify products into SEO blogs with Perplexity, Gemini and Sheets" by
// Manish Kumar (https://n8n.io/workflows/12286). Draft for Manish to check. Listed on
// Druve only by Manish, under his own name; all credit for the workflow and prompts to him.
//
// What it keeps, unchanged:
//   1. "web search": the author's research prompt, word for word. With the buyer's own
//      Perplexity key it runs on Perplexity (model "sonar", the node's default), exactly
//      like the template. Without a key, the same prompt runs on the buyer's own model.
//   2. "content generator": the author's system message and input text, word for word,
//      returning the same JSON structure as his Structured Output Parser. If the reply is
//      not valid JSON it asks once more, like the template's auto-fixing parser.
//   3. "HTML structuring": the author's blog layout, card styles and colours, unchanged,
//      plus the same article object (title, body_html, excerpt, published, tags).
// What changes: no Shopify trigger, Google Sheets or article POST. The buyer pastes the
// product and gets back the finished blog HTML and the article JSON to paste into
// Shopify. (Every store has its own *.myshopify.com host, which an agent cannot declare
// up front, so posting stays with the buyer.)
//
// Input (JSON), for example the Shopify product object:
//   {"title": "...", "body_html": "...", "vendor": "...", "product_type": "...",
//    "images": [{"src": "https://..."}], "perplexityApiKey": "pplx-..."}   (key optional)
// or plain text: the product title on the first line, then its description.
//
// Data-fetch host to declare when publishing: api.perplexity.ai
//
// To publish it under your name on druve.ai: open druve.ai/build/new, paste this file's
// GitHub link into "Agent code", declare the host above, and publish. It runs on each
// buyer's own model key, so it costs you nothing to run.

import { getModelClient } from '@druve/cli/providers';

// Author's prompts, verbatim from the template.
const RESEARCH_PROMPT = "=# You are an e\u2011commerce market researcher and SEO strategist.\n\n## Use the following Shopify product data as your only ground truth:\nTitle: {{ $json.title }}\nDescription (HTML): {{ $json.body_html }}\nVendor / Brand: {{ $json.vendor }}\nProduct type / Category: {{ $json.product_type }}\n\n## Your task is to analyze this product conceptually and return structured research that another AI agent will later use to write a blog post.\nDo not write the blog post itself.\n\n## Focus your reasoning on:\n- The problem this product solves and why customers look for it.\n- The typical target audience and their priorities.\n- Common use cases and real\u2011world situations where the product is helpful.\n- Key features and the benefits those features deliver.\n- Likely objections or questions customers might have before buying.\n- Search\u2011intent and SEO opportunities around this type of product.\n\n## Return your findings as the following JSON object:\n\njson\n{\n  \"productSummary\": \"2-3 sentence neutral summary of what this product is and what it does.\",\n  \"targetAudience\": [\n    \"Short description of a key audience segment\",\n    \"Another audience segment\"\n  ],\n  \"customerGoals\": [\n    \"What customers want to achieve by buying this product\"\n  ],\n  \"painPoints\": [\n    \"3\u20137 concrete problems or frustrations this product helps solve\"\n  ],\n  \"usageScenarios\": [\n    \"3\u20137 realistic situations where the product is used\"\n  ],\n  \"featureToBenefitMap\": [\n    {\n      \"feature\": \"Name or description of a feature\",\n      \"benefit\": \"Why this matters to the customer in practical terms\"\n    }\n  ],\n  \"objectionsAndConcerns\": [\n    \"3\u20137 likely doubts, risks, or questions customers might have before purchase\"\n  ],\n  \"faqIdeas\": [\n    \"5\u201310 good FAQ questions a shopper would ask about this type of product\"\n  ],\n  \"seoResearch\": {\n    \"searchIntent\": \"Short description of the main search intent for this product type (informational, commercial, transactional, etc.).\",\n    \"primaryKeyword\": \"One main keyword phrase you infer for this product.\",\n    \"secondaryKeywords\": [\n      \"3\u201310 related and long\u2011tail keyword ideas\"\n    ],\n    \"contentAngleIdeas\": [\n      \"3\u20137 potential blog angles or headlines themes (not full titles, just angles).\"\n    ]\n  }\n}\n\n## Rules:\n- Base your reasoning on the product data and general domain knowledge about similar products.\n- Do not fabricate highly specific technical specs if they are not implied; keep assumptions generic and reasonable.\n- Do not output a blog article or paragraphs of prose.\n- Respond only with valid JSON matching the schema above, no extra commentary.";
const WRITER_SYSTEM = "=# AI Agent Prompt for Structured Product Blog Generator\n\nYou are an expert automotive copywriter and e\u2011commerce content strategist.  \nYour task is to generate a structured JSON object for a product-focused article, following strict length and formatting rules.\n\n## Use all of this information to understand:\n- What the product is.  \n- Who it is for.  \n- What problems it solves for professional users (e.g., mechanics, technicians, workshop owners, or relevant audience based on product_type).  \n- How it compares to typical alternatives in the market.\n\n## Required Output Structure\nYou must return a **single JSON object** with **exactly** these fields and constraints:\n\n{\n  \"article_title\": \"\",\n  \"introduction\": \"\",\n  \"problem_title\": \"\",\n  \"problem_paragraph\": \"\",\n  \"problem_pointers\": [\n    {\n      \"name\": \"\",\n      \"value\": \"\"\n    }\n  ],\n  \"solution_title\": \"\",\n  \"solution_paragraph\": \"\",\n  \"features_and_benefits\": [\n    {\n      \"name\": \"\",\n      \"value\": \"\"\n    }\n  ],\n  \"technical_specifications\": [\n    {\n      \"name\": \"\",\n      \"value\": \"\"\n    }\n  ],\n  \"real_life_usage\": [\n    {\n      \"title\": \"\",\n      \"description\": \"\",\n      \"points\": [\n        {\n          \"name\": \"\",\n          \"value\": \"\"\n        }\n      ]\n    }\n  ],\n  \"comparative_advantage\": [\n    {\n      \"factor\": \"\",\n      \"this_product\": \"\",\n      \"others\": \"\"\n    }\n  ],\n  \"recommendations_and_cta\": {\n    \"title\": \"\",\n    \"description\": \"\"\n  }\n}\n\n## Field Specifications & Limits\n### 1. article_title\n- Start with **product name** (use product_title and brand_name)  \n- Add short descriptive hook  \n- **Max: 100 characters or 15 words**  \nExample: \"Autel MaxiCOM Ultra Lite Review: The One Diagnostic Tool Your Workshop Needs?\"\n\n### 2. introduction\n- 1 short paragraph introducing main problem + solution hint  \n- **Max: 400 characters or 60\u201370 words**\n\n### 3. problem_title\n- Short, problem-focused heading  \n- **Max: 100 characters or 15 words**  \nExample: \"The Core Problem: The Diagnostic Dilemma for Modern Mechanics\"\n\n### 4. problem_paragraph\n- 1 paragraph explaining core problem  \n- **Max: 400 characters or 60\u201370 words**\n\n### 5. problem_pointers (3\u20135 items)\nEach:\nname: 2\u20133 words\nvalue: Max 150 characters\n**Example:**\n[\n  {\"name\": \"Time Waste\", \n    \"value\": \"Without precise diagnostics, hours are lost on trial-and-error instead of efficient repairs.\"\n  },\n  {\"name\": \"Customer Dissatisfaction\", \n  \"value\": \"Inaccurate diagnoses lead to repeat repairs, eroding trust and damaging reputation.\"\n  }\n]\n\n### 6. solution_title\n- Introduces product as solution  \n- **Max: 100 characters or 15 words**\n\n### 7. solution_paragraph\n- Presents product as practical solution  \n- **Max: 500 characters or 100 words**\n\n### 8. features_and_benefits (5\u20137 items)\nEach:\nname: 3\u20135 words max\nvalue: Max 150 characters (feature + benefit)\n\n### 9. technical_specifications (5\u20137 items)\nEach:\nname: 1\u20132 words\nvalue: 50\u201370 characters\n**Example:**\n[\n  {\n  \"name\": \"Connectivity\", \n  \"value\": \"Fast XP200 Platform with 2.4/5Ghz dual-band Wi-Fi\"\n  },\n  {\"name\": \"Display\", \n    \"value\": \"7-inch capacitive touchscreen for workshop use\"\n  }\n]\n\n### 10. real_life_usage (2\u20133 scenarios)\nEach scenario:\ntitle: 5\u201310 words\ndescription: Max 70 characters\npoints: 3\u20135 items (name: 2\u20133 words, value: 60\u2013100 characters)\n\n### 11. comparative_advantage (7\u201310 items)\nEach:\nfactor: 2\u20134 words\nthis_product: 1 concise line\nothers: 1 concise line about competitors\n\n### 12. recommendations_and_cta\ntitle: 7\u201310 words\ndescription: 120\u2013150 characters\n\n## Rules\n- Use actual product name, brand, type from inputs  \n- Professional, problem\u2013solution tone like Autel example  \n- Use websearch_data to enrich features/use cases  \n- **Return ONLY valid JSON** - no extra text/comments  \n- Respect all character limits strictly";
const WRITER_TEXT = "=## Input Data\nYou are given:\n\nproduct_title : {{ $('input update').item.json.title }}\nproduct_description (HTML from Shopify) : {{ $('input update').item.json.body_html }}\nbrand_name : {{ $('input update').item.json.vendor }}\nproduct_type : {{ $('input update').item.json.product_type }}\nwebsearch_data (research summary about this product/type) : {{ $json.message }}";

// Exact string replace, so the author's text is never touched by a regex.
const sub = (tpl, key, val) => tpl.split(key).join(val == null ? '' : String(val));

function parseJson(text) {
  const s = String(text);
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

function readProduct(input) {
  const raw = String(input || '').trim();
  let p = null;
  try { p = JSON.parse(raw); } catch {}
  if (p && typeof p === 'object' && !Array.isArray(p)) {
    if (p.product && typeof p.product === 'object') p = { ...p.product, perplexityApiKey: p.perplexityApiKey };
    let images = p.images;
    if (!Array.isArray(images)) images = p.image ? [{ src: typeof p.image === 'string' ? p.image : p.image.src }] : [];
    return { title: p.title || '', body_html: p.body_html || p.description || '', vendor: p.vendor || '',
      product_type: p.product_type || '', images, key: p.perplexityApiKey || p.perplexity_api_key || '' };
  }
  const lines = raw.split('\n');
  return { title: (lines[0] || '').trim(), body_html: lines.slice(1).join('\n').trim(), vendor: '', product_type: '', images: [], key: '' };
}

// "web search": Perplexity chat completion with the author's single message.
async function perplexity(prompt, key) {
  const res = await fetch('https://api.perplexity.ai/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: /^Bearer /i.test(key) ? key : `Bearer ${key}` },
    body: JSON.stringify({ model: 'sonar', messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`Perplexity returned ${res.status}. Check the key, or leave it out to research on your own model.`);
  const j = await res.json();
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
}

// The template's cleanText, unchanged.
function cleanText(text) {
  if (!text) return '';
  return String(text)
    .replace(/\n\s*\n/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const arr = (v) => (Array.isArray(v) ? v : []);

function buildArticle(aiData, productData) {
  const productImage = productData.images && productData.images.length > 0 && productData.images[0].src
    ? productData.images[0].src
    : 'https://via.placeholder.com/800x400/2563eb/ffffff?text=No+Image+Available';
  const cta = aiData.recommendations_and_cta || {};
  const cleanedData = {
    article_title: cleanText(aiData.article_title),
    introduction: cleanText(aiData.introduction),
    problem_title: cleanText(aiData.problem_title),
    problem_paragraph: cleanText(aiData.problem_paragraph),
    solution_title: cleanText(aiData.solution_title),
    solution_paragraph: cleanText(aiData.solution_paragraph),
    problem_pointers: arr(aiData.problem_pointers).map(p => ({ name: cleanText(p.name), value: cleanText(p.value) })),
    features_and_benefits: arr(aiData.features_and_benefits).map(fb => ({ name: cleanText(fb.name), value: cleanText(fb.value) })),
    technical_specifications: arr(aiData.technical_specifications).map(spec => ({ name: cleanText(spec.name), value: cleanText(spec.value) })),
    real_life_usage: arr(aiData.real_life_usage).map(scenario => ({
      title: cleanText(scenario.title),
      description: cleanText(scenario.description),
      points: arr(scenario.points).map(point => ({ name: cleanText(point.name), value: cleanText(point.value) })),
    })),
    comparative_advantage: arr(aiData.comparative_advantage).map(comp => ({
      factor: cleanText(comp.factor), this_product: cleanText(comp.this_product), others: cleanText(comp.others),
    })),
    recommendations_and_cta: { title: cleanText(cta.title), description: cleanText(cta.description) },
  };

  // The author's HTML, unchanged.
  const bodyHtmlParts = [
  `<div class="hero" style="background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);color:white;padding:2.5rem;border-radius:20px;margin:2rem 0;box-shadow:0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1);text-align:center;position:relative;overflow:hidden;"><h1 style="margin:0;font-size:2.5rem;font-weight:800;">${cleanedData.article_title}</h1><p style="font-size:1.2rem;margin:1rem 0 0;opacity:0.95;">${cleanedData.introduction}</p></div>`,

  `<div class="product-image" style="text-align:center;margin:3rem 0;"><img src="${productImage}" alt="${cleanedData.article_title}" loading="lazy" style="max-width:100%;max-height:400px;height:auto;border-radius:24px;box-shadow:0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1);border:4px solid white;"></div>`,

  `<div class="card" style="background:white;border-radius:16px;padding:2rem;margin:1.5rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);border:1px solid #e2e8f0;"><h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:0 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">${cleanedData.problem_title}</h2><p style="margin-bottom:1.5rem;line-height:1.7;">${cleanedData.problem_paragraph}</p><ul style="margin-top:1rem;list-style:none;padding:0;">${cleanedData.problem_pointers.map(pointer => `<li style="padding:1rem;margin:0.75rem 0;background:linear-gradient(90deg,#f8fafc,#f1f5f9);border-radius:12px;border-left:4px solid #2563eb;font-size:1rem;"><strong style="color:#1e40af;display:block;margin-bottom:0.25rem;font-size:1.05rem;">${pointer.name}</strong> ${pointer.value}</li>`).join('')}</ul></div>`,

  `<div class="card" style="background:white;border-radius:16px;padding:2rem;margin:1.5rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);border:1px solid #e2e8f0;"><h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:0 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">${cleanedData.solution_title}</h2><p style="line-height:1.7;">${cleanedData.solution_paragraph}</p></div>`,

  `<div class="card" style="background:white;border-radius:16px;padding:2rem;margin:1.5rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);border:1px solid #e2e8f0;"><h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:0 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">Key Features & Benefits</h2><ul style="margin-top:1rem;list-style:none;padding:0;">${cleanedData.features_and_benefits.map(fb => `<li style="padding:1rem;margin:0.75rem 0;background:linear-gradient(90deg,#f8fafc,#f1f5f9);border-radius:12px;border-left:4px solid #2563eb;font-size:1rem;"><strong style="color:#1e40af;display:block;margin-bottom:0.25rem;font-size:1.05rem;">${fb.name}</strong><br>${fb.value}</li>`).join('')}</ul></div>`,

  `<div class="card" style="background:white;border-radius:16px;padding:2rem;margin:1.5rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);border:1px solid #e2e8f0;"><h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:0 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">Technical Specifications</h2><ul style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:1rem;margin:1.5rem 0 0;list-style:none;padding:0;">${cleanedData.technical_specifications.map(spec => `<li style="padding:1.25rem;border-radius:12px;background:#f0f9ff;border:1px solid #bae6fd;"><strong style="color:#1e40af;">${spec.name}:</strong> ${spec.value}</li>`).join('')}</ul></div>`,

  `<h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:3rem 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">Real Life Usage</h2>${cleanedData.real_life_usage.map(scenario => `<div class="usage-card" style="background:linear-gradient(135deg,#fef3c7 0%,#fde68a 100%);border:1px solid #f59e0b;border-radius:16px;overflow:hidden;margin:2rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);"><h3 style="background:#f59e0b;color:white;padding:1rem 1.5rem;margin:0;font-size:1.2rem;font-weight:600;">${scenario.title}</h3><div class="usage-meta" style="padding:1rem 1.5rem 0.5rem;color:#92400e;font-style:italic;">${scenario.description}</div><ul style="margin:0;padding-left:1.5rem;">${scenario.points.map(point => `<li style="padding-left:1.5rem;margin:0.75rem 0;"><strong style="display:block;margin-bottom:0.25rem;font-size:1.05rem;color:#1e40af;">${point.name}:</strong> ${point.value}</li>`).join('')}</ul></div>`).join('')}`,

  `<div class="card" style="background:white;border-radius:16px;padding:2rem;margin:1.5rem 0;box-shadow:0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);border:1px solid #e2e8f0;"><h2 style="font-size:1.75rem;font-weight:700;color:#1f2937;margin:0 0 1.5rem;padding-bottom:0.75rem;border-bottom:3px solid #2563eb;">Comparative Advantage</h2><table style="width:100%;border-collapse:collapse;border-spacing:0;margin:2rem 0 0;"><tr style="background:linear-gradient(135deg,#2563eb,#1e40af);"><th style="color:white;padding:1.25rem 1rem;font-weight:600;text-align:left;">Factor</th><th style="color:white;padding:1.25rem 1rem;font-weight:600;text-align:left;">${cleanedData.article_title.split(':')[0]} Advantage</th><th style="color:white;padding:1.25rem 1rem;font-weight:600;text-align:left;">Competitors</th></tr>${cleanedData.comparative_advantage.map(comp => `<tr><td style="padding:1.25rem 1rem;border-bottom:1px solid #e2e8f0;font-weight:600;color:#1e40af;width:25%;">${comp.factor}</td><td style="padding:1.25rem 1rem;border-bottom:1px solid #e2e8f0;">${comp.this_product}</td><td style="padding:1.25rem 1rem;border-bottom:1px solid #e2e8f0;">${comp.others}</td></tr>`).join('')}</table></div>`,

  `<div class="cta" style="background:linear-gradient(135deg,#2563eb,#1e40af);color:white;padding:3rem 2rem;border-radius:24px;text-align:center;margin:4rem 0 2rem;box-shadow:0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1);"><h2 style="font-size:2rem;margin:0 0 1rem;font-weight:700;">${cleanedData.recommendations_and_cta.title}</h2><p style="font-size:1.15rem;margin:0;line-height:1.6;">${cleanedData.recommendations_and_cta.description}</p></div>`
];

  const body_html = bodyHtmlParts.join('').replace(/[\r\n]+/g, '');
  return {
    article: {
      title: cleanedData.article_title,
      body_html,
      excerpt: cleanedData.introduction.substring(0, 160) + '...',
      published: true,
      tags: 'product-review, featured',
    },
  };
}

export async function handleMessage(input, providerConfig) {
  const product = readProduct(input);
  if (!product.title) {
    return 'Paste a Shopify product: either the product JSON ({"title", "body_html", "vendor", "product_type", "images"}) or the title on the first line and the description below it. Add "perplexityApiKey" to research it on Perplexity.';
  }
  const model = getModelClient(providerConfig);

  // 1. web search (research JSON, not the article).
  const researchPrompt = [['{{ $json.title }}', product.title], ['{{ $json.body_html }}', product.body_html],
    ['{{ $json.vendor }}', product.vendor], ['{{ $json.product_type }}', product.product_type]]
    .reduce((t, [k, v]) => sub(t, k, v), RESEARCH_PROMPT);
  let research;
  try {
    research = product.key ? await perplexity(researchPrompt, product.key) : String(await model.complete(researchPrompt));
  } catch (e) {
    return String(e.message || e);
  }

  // 2. content generator (structured article JSON).
  const userText = [["{{ $('input update').item.json.title }}", product.title],
    ["{{ $('input update').item.json.body_html }}", product.body_html],
    ["{{ $('input update').item.json.vendor }}", product.vendor],
    ["{{ $('input update').item.json.product_type }}", product.product_type],
    ['{{ $json.message }}', research]].reduce((t, [k, v]) => sub(t, k, v), WRITER_TEXT);
  const prompt = `${WRITER_SYSTEM}\n\n${userText}\n\nReturn only the single JSON object described above.`;
  let ai = null;
  for (let attempt = 0; attempt < 2 && !ai; attempt++) {
    const o = parseJson(await model.complete(prompt));
    if (o && o.article_title) ai = o;
  }
  if (!ai) return 'The model did not return a valid article JSON. Try again, or use a stronger model.';

  // 3. HTML structuring.
  const out = buildArticle(ai, product);
  return [
    `## ${out.article.title}`,
    'Blog HTML (in Shopify: Online Store > Blog posts > Add blog post > Show HTML, then paste):',
    '```html\n' + out.article.body_html + '\n```',
    'Article JSON, ready for the Shopify Admin API (POST /blogs/{blog_id}/articles.json):',
    '```json\n' + JSON.stringify(out, null, 2) + '\n```',
  ].join('\n\n');
}
