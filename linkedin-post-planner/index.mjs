// LinkedIn Post Planner: a Druve agent ported by hand from the n8n template
// "Create scheduled LinkedIn thought leadership posts with Google Gemini" (n8n.io/workflows/17372)
// Draft for the template creator to check. Listed on Druve only by the template creator, under their own name.
//
// What it keeps: the three steps in the same order (topics with a rationale and a hook, then the post and
//   an image description, then hashtags) and the template's own prompts.
// What changes:
//   - The template was written for one agency. The brand, what it does, the audience and the themes are now
//     inputs. If THEMES is left out, the model picks themes from what the brand does.
//   - The post step mentioned a "suggested hook" but never received it. It does now.
//   - Added: a tone setting and a rule against invented customers, results and numbers.
//   - The two topics that are not used are shown too, as ideas for later posts.
// What it leaves out: the schedule, creating the image (you get the image description) and posting to LinkedIn.
// Data fetch targets to declare: none.
//
// Input, plain text:
//   BRAND: name
//   ABOUT: what the brand does
//   AUDIENCE: who should read the posts
//   THEMES: optional, one per line
//   TONE: optional
//   TOPIC: optional, skips the topic step and writes about this

import { getModelClient } from '@druve/cli/providers';

const TOPIC_PROMPT = "You are a Content Researcher Assistant at @@BRAND@@. What the brand does: @@ABOUT@@ Who it wants to reach on LinkedIn: @@AUDIENCE@@\n\nYour task is to generate high-value content topics that align with our brand pillars and resonate deeply with our audience. These topics will later be expanded into posts by another agent.\n\n🔍 What to Focus On:\nGenerate content topics (not full content) based on these strategic themes:\n\n@@THEMES@@\n\n✅ Your Output Per Topic:\nFor each idea, generate the following:\n\nTopic Title or Core Idea (1 line)\n\nShort Rationale (1–2 sentences on why this topic matters)\n\nSuggested Angle or Hook (1 LinkedIn-style framing or contrarian take)\n\n💡 Style Guide:\nKeep ideas insightful, actionable, and future-minded\n\nFavor founder-style energy: confident, sharp, and slightly contrarian when it adds value\n\nAvoid hype or jargon — focus on clarity, systemized insight, and utility\n\nUse only what is written above about the brand. Do not invent customers, results or numbers.\n\nReturn 3 topics as ONLY a JSON array in this format: [{\"title\":\"\",\"rationale\":\"\",\"hook\":\"\"}]";
const POST_PROMPT = "You are a linkedin content creator and copywriter. Given the title @@TITLE@@, the rationale @@RATIONALE@@, suggested hook @@HOOK@@. Generate text content for a linkedin post. Also describe a suitable image for the post.\n\nThe post is from @@BRAND@@. What the brand does: @@ABOUT@@ Audience: @@AUDIENCE@@\nTone: @@TONE@@\nDo not invent customers, results, quotes or numbers. Put no hashtags in the post.\n\nReturn ONLY JSON in this format: {\"post title\":\"\",\"post content\":\"\",\"image description\":\"\"}";
const HASHTAG_PROMPT = "You are an SEO specialist for LinkedIn. Your task is to generate highly relevant and effective hashtags for the following post. Consider the post's content, target audience, and current LinkedIn trends to maximize visibility and engagement.\n\n<post_title>@@TITLE@@</post_title>\n<post_content>@@POST@@</post_content>\n\nPlease generate:\n1. **3-5 broad, high-volume hashtags** (e.g., #AI, #Marketing, #Business)\n2. **3-5 niche-specific hashtags** that are directly relevant to the post's core topic (e.g., #SocialMediaAutomation, #ContentCreationAI, #LinkedInMarketingTips)\n3. **1-2 trending/topical hashtags** if applicable (e.g., #FutureOfWork, #DigitalTransformation)\n\nReturn ONLY JSON in this format: {\"Hashtags\":[\"#AI\",\"#Automation\"]}";

const LABEL = /^[ \t]*(BRAND|ABOUT|AUDIENCE|THEMES|TONE|TOPIC)[ \t]*:[ \t]*(.*)$/i;

const HELP = [
  'This agent plans and writes a LinkedIn post for your brand.',
  '',
  'Send it like this:',
  'BRAND: your brand or your name',
  'ABOUT: what you do, in a sentence or two',
  'AUDIENCE: who should read it',
  'THEMES: subjects you want to be known for (optional, one per line)',
  'TONE: direct and friendly (optional)',
  'TOPIC: a subject you already have in mind (optional)',
].join('\n');

export function parseInput(input) {
  const out = {};
  let key = '';
  for (const l of String(input || '').replace(/\r/g, '').split('\n')) {
    const m = l.match(LABEL);
    if (m) { key = m[1].toUpperCase(); out[key] = m[2].trim(); } else if (key) out[key] = (out[key] + '\n' + l).trim();
  }
  return out;
}

const fill = (t, v) => t.replace(/@@([A-Z_]+)@@/g, (_, k) => v[k] ?? '');

function parseJson(text) {
  const m = String(text || '').match(/[\[{][\s\S]*[\]}]/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

function hashtags(o) {
  const list = Array.isArray(o) ? o : o && (o.Hashtags || o.hashtags);
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    const w = String(t).replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    out.push('#' + w);
  }
  return out;
}

export async function handleMessage(input, providerConfig) {
  const p = parseInput(input);
  if (!p.BRAND || !p.ABOUT || !p.AUDIENCE) return HELP;
  const v = { ...p, THEMES: p.THEMES || 'Choose themes that follow from what the brand does.', TONE: p.TONE || 'confident, clear and practical' };
  const model = getModelClient(providerConfig);

  let topics = [{ title: p.TOPIC || '', rationale: '', hook: '' }];
  if (!p.TOPIC) {
    const got = parseJson(await model.complete(fill(TOPIC_PROMPT, v)));
    topics = (Array.isArray(got) ? got : [got]).filter((t) => t && t.title);
    if (!topics.length) return 'The model did not return any topics. Please try again.';
  }
  const t = topics[0];
  const post = parseJson(await model.complete(fill(POST_PROMPT, {
    ...v, TITLE: t.title, RATIONALE: t.rationale || 'not given', HOOK: t.hook || '(write one that fits)',
  })));
  const text = String((post && post['post content']) || '').trim();
  if (!text) return 'The model did not return a post. Please try again.';
  const tags = hashtags(parseJson(await model.complete(fill(HASHTAG_PROMPT, { TITLE: post['post title'] || t.title, POST: text }))));

  const out = ['TOPIC', t.title];
  if (t.rationale) out.push('Why it matters: ' + t.rationale);
  out.push('', 'POST', text);
  if (tags.length) out.push('', tags.join(' '));
  if (post['image description']) out.push('', 'IMAGE IDEA', String(post['image description']));
  if (topics.length > 1) out.push('', 'IDEAS FOR LATER', ...topics.slice(1).map((x) => '- ' + x.title + (x.hook ? '\n  Hook: ' + x.hook : '')));
  out.push('', 'Read it through before posting. The agent does not post for you.');
  return out.join('\n');
}
