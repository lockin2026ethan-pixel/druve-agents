// Short Video Captions: a Druve agent based on the caption step of the n8n template
// "Create and publish short video clips with Reap, OpenAI, Instagram, YouTube, TikTok" (n8n.io/workflows/19709)
// Draft for the template creator to check. Listed on Druve only by the template creator, under their own name.
//
// What it keeps: one video in, separate copy for Instagram Reels, TikTok and YouTube Shorts out, with a
//   language and a tone setting, then a check of every text against length and hashtag rules.
// What is new: the public copy of the template has empty settings, so its original prompt could not be
//   read. The prompt and the limits below were written from the template's public description. The creator
//   can swap in the original wording.
// What it leaves out, on purpose: cutting the clip with Reap and publishing to Instagram, YouTube and
//   TikTok. This agent fetches nothing, stores nothing and posts nothing.
// Data fetch targets to declare: none.
//
// Input, plain text:
//   LANGUAGE: optional, English if left out
//   TONE: optional
//   HASHTAGS: optional, ones you want considered
//   CTA: optional, what viewers should do
//   VIDEO:
//   the transcript, or a description of what happens in the clip

import { getModelClient } from '@druve/cli/providers';

// Our own limits. Change them here if a platform changes its rules.
export const LIMITS = { instagram: 2200, tiktok: 2200, ytTitle: 100, ytDescription: 5000, hashtags: 5 };

const PROMPT = `You write the text that goes with one short vertical video on three platforms.

Write separate copy for each platform. Do not reuse the same sentence on two platforms.

Instagram Reels caption: open with a line that works before the "more" cut, then one to three short lines, then hashtags.
TikTok caption: one or two short, conversational lines, then hashtags. Use words people would type into search.
YouTube Shorts: a title that says clearly what the viewer gets, and a description of one to three sentences.

Rules:
- Use only what is in the video text. Do not invent facts, numbers, results, names or quotes.
- Write in this language: @@LANGUAGE@@
- Tone: @@TONE@@
- Call to action: @@CTA@@
- Hashtags to consider, only if they fit: @@HASHTAGS@@
- Instagram caption at most ${LIMITS.instagram} characters. TikTok caption at most ${LIMITS.tiktok}. YouTube title at most ${LIMITS.ytTitle}. YouTube description at most ${LIMITS.ytDescription}.
- At most ${LIMITS.hashtags} hashtags on each platform. Put them only in the hashtags lists, not in the text.

Return ONLY valid JSON in this format:
{
  "instagram": { "caption": "", "hashtags": [] },
  "tiktok": { "caption": "", "hashtags": [] },
  "youtube": { "title": "", "description": "", "hashtags": [] }
}

Video text:
@@VIDEO@@`;

const HELP = [
  'This agent turns one short video into separate copy for Instagram Reels, TikTok and YouTube Shorts.',
  '',
  'Send it like this:',
  'LANGUAGE: English (optional)',
  'TONE: friendly, direct (optional)',
  'HASHTAGS: #homebaking (optional)',
  'CTA: save this for later (optional)',
  'VIDEO:',
  '(paste the transcript, or describe what happens in the clip)',
].join('\n');

function line(head, name) {
  const m = head.match(new RegExp('^[ \\t]*' + name + '[ \\t]*:[ \\t]*(.*)$', 'im'));
  return m ? m[1].trim() : '';
}

export function parseInput(input) {
  const text = String(input || '').replace(/\r/g, '');
  const v = text.search(/^[ \t]*VIDEO[ \t]*:/im);
  if (v < 0) return null;
  const head = text.slice(0, v);
  return {
    language: line(head, 'LANGUAGE'), tone: line(head, 'TONE'), hashtags: line(head, 'HASHTAGS'), cta: line(head, 'CTA'),
    video: text.slice(v).replace(/^[ \t]*VIDEO[ \t]*:/i, '').trim(),
  };
}

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

// "#Home baking" -> "#Homebaking". Keeps letters and digits in any language, drops repeats.
function cleanTags(tags) {
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(tags) ? tags : []) {
    const w = String(t).replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    out.push('#' + w);
  }
  return out;
}

function shape(o) {
  if (!o || !o.instagram || !o.tiktok || !o.youtube) return null;
  const s = (v) => String(v ?? '').trim();
  const join = (text, tags) => [text, tags.join(' ')].filter(Boolean).join('\n\n');
  const [ig, tt, yt] = [o.instagram, o.tiktok, o.youtube].map((x) => cleanTags(x.hashtags));
  return {
    tags: { Instagram: ig, TikTok: tt, YouTube: yt },
    igText: s(o.instagram.caption), ttText: s(o.tiktok.caption), title: s(o.youtube.title), desc: s(o.youtube.description),
    ig: join(s(o.instagram.caption), ig), tt: join(s(o.tiktok.caption), tt), yt: join(s(o.youtube.description), yt),
  };
}

export function check(r) {
  const bad = [];
  const len = (name, v, max) => { if (v.length > max) bad.push(name + ' is ' + v.length + ' characters, the limit is ' + max); };
  if (!r.igText) bad.push('Instagram caption is empty');
  if (!r.ttText) bad.push('TikTok caption is empty');
  if (!r.title) bad.push('YouTube title is empty');
  if (!r.desc) bad.push('YouTube description is empty');
  len('Instagram caption with hashtags', r.ig, LIMITS.instagram);
  len('TikTok caption with hashtags', r.tt, LIMITS.tiktok);
  len('YouTube title', r.title, LIMITS.ytTitle);
  len('YouTube description with hashtags', r.yt, LIMITS.ytDescription);
  for (const [k, t] of Object.entries(r.tags)) if (t.length > LIMITS.hashtags) bad.push(k + ' has ' + t.length + ' hashtags, the limit is ' + LIMITS.hashtags);
  return bad;
}

export async function handleMessage(input, providerConfig) {
  const p = parseInput(input);
  if (!p || p.video.length < 40) return HELP;
  const values = {
    VIDEO: p.video, LANGUAGE: p.language || 'English', TONE: p.tone || 'clear and natural',
    CTA: p.cta || 'none', HASHTAGS: p.hashtags || 'none given',
  };
  const prompt = PROMPT.replace(/@@(VIDEO|LANGUAGE|TONE|CTA|HASHTAGS)@@/g, (_, k) => values[k]);
  const model = getModelClient(providerConfig);
  let r = shape(parseJson(await model.complete(prompt)));
  let bad = r ? check(r) : ['the answer was not valid JSON in the requested format'];
  if (bad.length) {
    // One more try, with the exact problems named.
    const second = shape(parseJson(await model.complete(prompt + '\n\nYour last answer broke these rules. Fix them and return the full JSON again:\n- ' + bad.join('\n- '))));
    if (second) { r = second; bad = check(second); }
  }
  if (!r) return 'The model did not return a valid answer. Please try again.';
  return [
    'INSTAGRAM REELS', r.ig,
    '', 'TIKTOK', r.tt,
    '', 'YOUTUBE SHORTS', 'Title: ' + r.title, 'Description: ' + r.yt,
    '', bad.length ? 'Fix before posting:\n- ' + bad.join('\n- ') : 'All texts are within the length and hashtag limits set in this agent.',
  ].join('\n');
}
