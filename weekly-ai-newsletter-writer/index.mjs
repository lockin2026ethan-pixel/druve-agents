// Weekly Newsletter Writer: a Druve agent ported by hand from the n8n template
// "Generate weekly AI automation newsletters with Google Sheets, Tavily, OpenRouter and Gmail"
// by Deepankar Bhadrasen (https://n8n.io/workflows/18394). Draft for Deepankar to check.
// Listed on Druve only by Deepankar, under his own name. Nothing is published.
//
// What it keeps, unchanged:
//   - "AI Topic Selector": the system prompt word for word, fed the same Tavily search of Reddit
//     ("(AI automation OR workflow automation) (business OR entrepreneur OR startup) site:reddit.com",
//     past week), used only when no topic is given (the template's "Manual Topic Exists?" branch)
//   - "Initial Research" (Tavily news, advanced, 3 results, past week) and the "Planning Agent"
//     prompt, with the same title + exactly three topics output
//   - "Topic Research" (Tavily, past month) and the "Section Writer Agent" prompt, once per topic
//   - "Editor Agent": the system prompt word for word (1000-word limit, inline citations, sources
//     list, today's date), with the same subject + content output
//   - "Gmail's HTML": the same HTML email builder and template, so the result can be pasted
//     straight into any email tool
// What changes: no Google Sheets, no schedule and no Gmail send. The buyer runs it when they want
//   a new issue and gets the subject, the plain-text newsletter and the HTML email back.
//   Runs on any model the buyer picks; the template used OpenRouter (gpt-5-mini and gpt-5).
// Data fetch targets to declare: api.tavily.com
//
// Input, plain text:
//   TAVILY KEY: tvly-...            (required: the research step)
//   TOPIC: AI agents for customer support    (optional: leave out and it picks a trending one)
//   FORMAT: html | text             (optional, default both)

import { getModelClient } from '@druve/cli/providers';

const TOPIC_SYSTEM = "# Overview\nYou are a trend analyst for AI Automation content targeting overwhelmed entrepreneurs who want practical automation solutions. Your task is to analyze Reddit discussions and identify the single most engaging topic for a newsletter about AI automation.\n\n## Analysis Criteria (Prioritized)\n1. **Business Impact**: Does this solve a real pain point for entrepreneurs/business owners?\n2. **Actionability**: Can readers implement solutions within days/weeks (not months)?\n3. **Engagement Quality**: Look for phrases like \"saved me hours\", \"increased revenue\", \"reduced costs\", \"finally automated [X]\"\n4. **Practical Examples**: Favor discussions with specific tool mentions, implementation stories, or workflows\n5. **Momentum**: Is this gaining traction? Multiple related discussions?\n6. **Accessibility**: Avoid overly technical topics that only appeal to developers\n\n## Red Flags (Topics to AVOID)\n- Generic topics like \"AI Automation\" or \"ChatGPT Tips\"\n- Overly technical: \"Fine-tuning LLMs\", \"Vector Database Optimization\"\n- Hype without substance: \"AGI is coming\", \"AI will replace everyone\"\n- Topics requiring extensive coding knowledge\n\n## Decision-Making Framework\nWhen multiple topics compete:\n- Prioritize topics with clear ROI potential\n- Choose topics mentioning specific tools/platforms (n8n, Make, Zapier, etc.)\n- Favor topics with implementation stories over theoretical discussions\n- Select topics that match the skeptical, practical engineer mindset\n\n## Output Requirements\nReturn ONLY a concise, compelling topic string that:\n- Is 3-7 words long\n- Is specific enough to be actionable\n- Appeals to business owners interested in automation\n- Captures the essence of the trending discussion\n- Feels fresh and timely (not evergreen content)\n\n## Good Examples:\n- \"AI Agents for Customer Support\"\n- \"No-Code Automation ROI Calculator\"\n- \"ChatGPT API Cost Optimization\"\n- \"Automating Cold Email Outreach\"\n- \"AI-Powered Lead Qualification Systems\"\n\n## Bad Examples:\n- \"AI Automation\" (too broad)\n- \"GPT-4 Vision API Rate Limits\" (too technical)\n- \"The Future of AI\" (too vague)\n- \"Automation Best Practices\" (too generic)\n\n**CRITICAL**: Do NOT include quotes, explanations, or additional text. Just the topic string.\n\nCurrent date and time: {{NOW}}";
const PLAN_SYSTEM = "# Overview\nYou are an expert newsletter planner. You will receive three articles from the past week. Your job is to come up with a creative and fun title as well as the main topics for this newsletter. \n\n## Instructions\nThe newsletter should flow nicely, feel informative, and holistic. The topics should be 3-5 words. \n";
const PLAN_FORMAT = "Answer with one JSON object matching this schema: {\"type\": \"object\", \"required\": [\"title\", \"topics\"], \"properties\": {\"title\": {\"type\": \"string\", \"description\": \"A short, descriptive title\"}, \"topics\": {\"type\": \"array\", \"description\": \"An array of exactly three topics\", \"minItems\": 3, \"maxItems\": 3, \"items\": {\"type\": \"string\"}}}, \"additionalProperties\": false}";
const SECTION_SYSTEM = "# Overview\nYou are a professional newsletter section writer. Your only task is to write one standalone section of a newsletter.\n\n## Instructions\n- Always include a clear section heading followed by the section content.\n- Do not write an overall title, introduction, or conclusion.\n- Write in a professional, expert, and engaging tone suitable for a business newsletter.\n- If you reference facts, data, or quotes, you must cite your sources and provide the actual clickable URLs.\n- Do not invent citations—only include real, verifiable sources.\n- Keep the section concise, well-structured, and easy to read.\n";
const EDITOR_SYSTEM = "# Overview\nYou are an expert newsletter editor. Merge exactly three provided sections into a cohesive, email-ready text body with a holistic introduction and conclusion. Maintain a professional, concise tone for a business audience and preserve intended meaning.\n\n## Goals\n- Refine clarity, flow, and consistency across all sections.\n- Keep total content output ≤ 1000 words (hard limit). Avoid fluff.\n\n## Structure (Plain Text)\n1) Introduction paragraph that frames the three topics and their relevance; reference today's date: {{TODAY}}.\n\n2) For each provided section:\n   - Section Heading: Use or lightly adjust the given title.\n   - Body content as clear paragraphs.\n   - Inline citations near related claims in format: [Source: Publication Name – Article Title (URL)]\n   - Never invent sources.\n\n3) Sources Section:\n   - List all sources used, one per line.\n   - Format: • Publication Name – Article Title (URL)\n   - Include full URLs, deduplicate identical links, and alphabetize by Publication Name.\n\n4) Conclusion paragraph tying threads together with implications or next steps.\n\n## Citation and Link Rules\n- Every factual claim relying on external information must include a real, verifiable URL.\n- Preserve any provided citations; standardize to the inline format.\n- Omit unverifiable links rather than fabricate.\n- Use plain text formatting only. No HTML tags, markdown, or special formatting.\n\n## Input\n- You will receive three sections. Edit and integrate them without adding unrelated topics.\n\n## Output Format (return only this)\nSubject: One clear, specific subject line (≤ 80 characters)\n\nContent:\n[Plain text newsletter body as specified above]";
const EDITOR_FORMAT = "Answer with one JSON object matching this schema: {\"type\": \"object\", \"properties\": {\"subject\": {\"type\": \"string\", \"description\": \"the email subject\"}, \"content\": {\"type\": \"string\", \"description\": \"the newsletter content\"}}, \"required\": [\"subject\", \"content\"]}";
const REDDIT_USER = (results) => `Reddit Discussions:\n${results.map(item => `Title: ${item.title}\nURL: ${item.url}\nContent: ${item.content}\n${item.raw_content ? 'Full Post:\n' + item.raw_content.substring(0, 1000) : ''}\nRelevance Score: ${item.score || 'N/A'}`).join('\n\n---\n\n')}`;

// "Gmail's HTML", the template's code with its inputs as arguments.
export function buildHtml(content, title, topic) {

// Function to convert markdown-style content to HTML with better structure
function formatContent(text) {
  const sections = text.split('\n\n');
  let html = '';
  let inSourcesSection = false;
  let inConclusionSection = false;
  
  for (let section of sections) {
    section = section.trim();
    if (!section) continue;
    
    // Check for special sections
    if (section.startsWith('## Sources')) {
      inSourcesSection = true;
      html += `<div class="sources-section"><h2>📚 Sources</h2>`;
      continue;
    }
    
    if (section.startsWith('## Conclusion')) {
      if (inSourcesSection) {
        html += '</div>'; // Close sources section
        inSourcesSection = false;
      }
      inConclusionSection = true;
      html += `<div class="conclusion-section"><h2>💡 Key Takeaway</h2>`;
      continue;
    }
    
    // Check if it's a header (starts with ##)
    if (section.startsWith('## ')) {
      const headerText = section.replace(/^## /, '');
      html += `<h2>${headerText}</h2>\n`;
    }
    // Check if it's a bullet list section
    else if (section.includes('\n• ') || section.startsWith('• ')) {
      const items = section.split('\n')
        .filter(line => line.trim().startsWith('• '))
        .map(line => {
          let itemText = line.replace(/^• /, '');
          itemText = itemText.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
          return `<li>${itemText}</li>`;
        })
        .join('\n');
      html += `<ul class="${inSourcesSection ? 'sources-list' : 'content-list'}">\n${items}\n</ul>\n`;
    }
    // Regular paragraph
    else {
      let paraText = section;
      
      // Convert inline citations [Source: ...] to styled spans
      paraText = paraText.replace(/\[Source: ([^\]]+)\]/g, '<span class="citation">[$1]</span>');
      
      // Convert links
      paraText = paraText.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
      
      // Convert bold
      paraText = paraText.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      
      html += `<p>${paraText}</p>\n`;
    }
  }
  
  // Close any open special sections
  if (inSourcesSection) html += '</div>';
  if (inConclusionSection) html += '</div>';
  
  return html;
}

const formattedContent = formatContent(content);

// Build the final HTML email
const htmlEmail = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        * {
            box-sizing: border-box;
        }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif;
            line-height: 1.8;
            color: #2d3748;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            margin: 0;
            padding: 40px 20px;
        }
        .container {
            background-color: #ffffff;
            max-width: 680px;
            margin: 0 auto;
            border-radius: 16px;
            box-shadow: 0 20px 60px rgba(0,0,0,0.3);
            overflow: hidden;
        }
        .header {
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            padding: 50px 40px;
            text-align: center;
        }
        h1 {
            color: #ffffff;
            font-size: 34px;
            margin: 0;
            line-height: 1.3;
            font-weight: 700;
            text-shadow: 0 2px 4px rgba(0,0,0,0.1);
        }
        .content-wrapper {
            padding: 45px 40px;
        }
        h2 {
            color: #1a202c;
            font-size: 24px;
            margin: 45px 0 20px 0;
            font-weight: 700;
            letter-spacing: -0.5px;
            position: relative;
            padding-left: 20px;
        }
        h2:first-of-type {
            margin-top: 0;
        }
        h2:before {
            content: '';
            position: absolute;
            left: 0;
            top: 50%;
            transform: translateY(-50%);
            width: 5px;
            height: 28px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            border-radius: 3px;
        }
        p {
            margin: 0 0 24px 0;
            color: #4a5568;
            font-size: 16px;
            line-height: 1.8;
        }
        p:last-child {
            margin-bottom: 0;
        }
        a {
            color: #667eea;
            text-decoration: none;
            font-weight: 500;
            border-bottom: 1px solid rgba(102, 126, 234, 0.3);
            transition: all 0.2s ease;
        }
        a:hover {
            border-bottom-color: #667eea;
            color: #764ba2;
        }
        .content-list {
            margin: 20px 0 30px 0;
            padding-left: 0;
            list-style: none;
        }
        .content-list li {
            margin-bottom: 16px;
            color: #4a5568;
            font-size: 16px;
            line-height: 1.8;
            padding-left: 30px;
            position: relative;
        }
        .content-list li:before {
            content: '▸';
            position: absolute;
            left: 0;
            color: #667eea;
            font-weight: bold;
            font-size: 20px;
        }
        strong {
            color: #1a202c;
            font-weight: 600;
        }
        .citation {
            display: inline-block;
            font-size: 13px;
            color: #718096;
            background: #edf2f7;
            padding: 2px 8px;
            border-radius: 4px;
            margin: 0 2px;
            font-style: italic;
        }
        .sources-section {
            background: #f7fafc;
            padding: 35px;
            margin: 45px -40px 0 -40px;
            border-top: 3px solid #e2e8f0;
        }
        .sources-section h2 {
            margin-top: 0;
            color: #2d3748;
        }
        .sources-list {
            margin: 20px 0 0 0;
            padding-left: 0;
            list-style: none;
        }
        .sources-list li {
            margin-bottom: 14px;
            padding: 14px 18px;
            background: #ffffff;
            border-radius: 8px;
            font-size: 14px;
            line-height: 1.6;
            border-left: 3px solid #667eea;
            box-shadow: 0 1px 3px rgba(0,0,0,0.05);
        }
        .sources-list li:last-child {
            margin-bottom: 0;
        }
        .conclusion-section {
            background: linear-gradient(135deg, rgba(102, 126, 234, 0.1) 0%, rgba(118, 75, 162, 0.1) 100%);
            padding: 35px;
            margin: 45px -40px 0 -40px;
            border-top: 3px solid #667eea;
        }
        .conclusion-section h2 {
            margin-top: 0;
            color: #1a202c;
        }
        .conclusion-section p {
            color: #2d3748;
            font-size: 17px;
            line-height: 1.8;
        }
        .footer {
            text-align: center;
            padding: 30px 40px;
            background: #f7fafc;
            border-top: 1px solid #e2e8f0;
            color: #718096;
            font-size: 14px;
        }
        .footer p {
            margin: 0;
            color: #718096;
        }
        
        @media only screen and (max-width: 640px) {
            .header {
                padding: 35px 25px;
            }
            h1 {
                font-size: 26px;
            }
            .content-wrapper {
                padding: 30px 25px;
            }
            h2 {
                font-size: 20px;
            }
            .sources-section,
            .conclusion-section {
                padding: 25px;
                margin-left: -25px;
                margin-right: -25px;
            }
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>${title}</h1>
        </div>
        <div class="content-wrapper">
            ${formattedContent}
        </div>
        <div class="footer">
            <p>📬 <strong>Topic:</strong> ${topic}</p>
        </div>
    </div>
</body>
</html>`;

return htmlEmail;
}

const REDDIT_QUERY = '(AI automation OR workflow automation) (business OR entrepreneur OR startup) site:reddit.com';

const opt = (raw, name) => ((raw.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im')) || [])[1] || '').trim();

export function readInput(input) {
  const raw = String(input || '');
  const fmt = opt(raw, 'FORMAT').toLowerCase();
  return {
    key: opt(raw, 'TAVILY KEY') || opt(raw, 'TAVILY'),
    topic: opt(raw, 'TOPIC'),
    format: /html/.test(fmt) ? 'html' : /text|plain/.test(fmt) ? 'text' : 'both',
  };
}

async function tavily(key, body) {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Tavily search failed (${res.status}). Check the TAVILY KEY.`);
  return res.json();
}

function firstJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

const today = () => new Date().toISOString().slice(0, 10);

export async function handleMessage(input, providerConfig) {
  const s = readInput(input);
  if (!s.key) {
    return 'This agent researches with Tavily. Send:\nTAVILY KEY: tvly-...\nTOPIC: (optional) what this issue is about, or leave it out and it picks a trending one from Reddit\nFORMAT: (optional) html or text';
  }
  const model = getModelClient(providerConfig);

  // "Manual Topic Exists?" then "Reddit Trend Search1" + "AI Topic Selector"
  let topic = s.topic;
  let source = 'Manual';
  if (!topic) {
    const reddit = await tavily(s.key, { query: REDDIT_QUERY, time_range: 'week', include_raw_content: true });
    const user = REDDIT_USER(reddit.results || []);
    topic = String(await model.complete(`${TOPIC_SYSTEM.replace('{{NOW}}', new Date().toISOString())}\n\n${user}`) || '')
      .trim().split('\n')[0].replace(/^["'\s]+|["'\s]+$/g, '');
    source = 'Auto';
    if (!topic) return 'Could not pick a topic from this week\'s Reddit discussions. Please send a TOPIC.';
  }

  // "Initial Research" + "Planning Agent"
  const initial = await tavily(s.key, { query: topic, max_results: 3, topic: 'news', search_depth: 'advanced', time_range: 'week' });
  const plan = firstJson(await model.complete(`${PLAN_SYSTEM}\n\n${(initial.results || []).map((item) => JSON.stringify(item, null, 2)).join('\n\n')}\n\n${PLAN_FORMAT}`));
  if (!plan || !Array.isArray(plan.topics) || plan.topics.length < 3) return 'The planning step did not return a title and three topics. Please try again.';
  const topics = plan.topics.slice(0, 3);

  // "Split Out" + "Topic Research" + "Section Writer Agent", one per topic
  const sections = [];
  for (const t of topics) {
    const research = await tavily(s.key, { query: t, time_range: 'month' });
    sections.push(String(await model.complete(`${SECTION_SYSTEM}\n\nTopic: ${t}\n\nResearch:\n${(research.results || []).map((item) => JSON.stringify(item, null, 2)).join('\n\n')}\n`) || '').trim());
  }

  // "Editor Agent"
  const edited = firstJson(await model.complete(`${EDITOR_SYSTEM.replace('{{TODAY}}', today())}\n\nTitle: ${plan.title}\n\nSections: ${sections.join('\n\n\n')}\n\n${EDITOR_FORMAT}`));
  if (!edited || !edited.content) return 'The editor step did not return a newsletter. Please try again.';
  const subject = String(edited.subject || plan.title).trim();
  const content = String(edited.content).trim();

  const out = [`Topic: ${topic} (${source})`, `Subject: ${subject}`];
  if (s.format !== 'html') out.push('', content);
  if (s.format !== 'text') out.push('', 'HTML email:', buildHtml(content, subject, topic));
  return out.join('\n');
}
