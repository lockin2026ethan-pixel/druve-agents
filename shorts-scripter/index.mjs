// Shorts Scripter v1.0: a Druve agent that writes faceless short-form videos.
// Give it a topic. It returns 5 hooks from different angles, a voiceover timed beat by beat to fit
// 30, 45 or 60 seconds, on-screen text, what to show without a face, a title and a caption.
//
// The model writes. Code checks every rule it can (PLAN.md section 5): hook count, length and
// angle, script length, beat timing, on-screen text length, no face on camera, no invented numbers,
// no promises of views or money, no em dashes, caption and title length. Anything code can fix
// safely, code fixes. Anything else gets one repair call with the exact list of problems. If a
// problem survives the repair, the CHECKS line says so. Nothing is hidden.
//
// Input: plain text (first line is the topic, then optional "key: value" lines) or JSON:
//   {"topic": "...", "niche": "...", "audience": "...", "length": 30, "tone": "...",
//    "notes": "facts you may use", "cta": "...", "language": "English", "platform": "..."}
//
// Data-fetch hosts to declare when publishing: none. It only calls the buyer's own model.
// Published on druve.ai by its developer, under their own account. Runs on each buyer's model key.

import { getModelClient } from '@druve/cli/providers';

// ---------- the prompts (PLAN.md section 6, word for word) ----------

const PROMPT = `You write scripts for faceless short-form videos (TikTok, YouTube Shorts, Instagram Reels).
The creator never shows their face. They record a voiceover and cover it with stock footage,
screen recordings, text on screen, or their hands doing something.

THE VIDEO
Topic: {{topic}}
Niche: {{niche}}
Audience: {{audience}}
Length: {{length}} seconds
Tone: {{tone}}
Language: {{language}}
Call to action: {{cta}}
Platform: {{platform}}

FACTS YOU MAY USE
{{notes}}

HARD RULES
1. Never invent a number. Every number, percentage, price, multiplier or date you write must appear
   in the topic or in FACTS YOU MAY USE. If you want a number and it isn't there, say it without one.
2. Never promise results. Do not say or imply the viewer will go viral, get views, get followers,
   make money, or that anything is guaranteed. No "secret they don't want you to know".
3. No em dashes. Use commas or full stops.
4. Write for the ear. Short sentences a person can say in one breath. Contractions are fine.
   No hashtags or emoji in the voiceover.
5. The voiceover must fit the length: about {{word_target}} {{unit}} in total
   (allowed range {{word_min}} to {{word_max}}). Count them.
6. Never ask the creator to appear on camera. Every "show" line must work without a face.
7. If the topic is about money, health or law, explain and inform; do not tell the viewer what to
   buy, take or sign.{{extra_rules}}

WHAT GOOD LOOKS LIKE
- The hook is said in the first 2 seconds and makes one clear promise of what the video explains,
  not of results. It is specific to this topic, not a generic "you won't believe this".
- Each of the 5 hooks uses a different angle: choose 5 from question, mistake, story, contrarian,
  curiosity, number, how-to. A "number" hook may only use a number from the facts.
- The script pays off the hook fast. One idea per beat. No intro, no "hey guys", no "in this video".
- The last line leads back into the first, so the video loops, then the call to action.
- On-screen text is 1 to 7 words per beat and adds to the voiceover rather than copying it word
  for word.

STRUCTURE
Use 4 to 6 beats. The first beat is HOOK (2 to 3 seconds) and the last beat is CTA.
Beats in between are named from: PROBLEM, WHY, STEP, EXAMPLE, TWIST, PAYOFF.
Beat times start at 0 and end exactly at {{length}}.

Return JSON only, no other text, in exactly this shape:
{
  "hooks": [
    {"text": "...", "type": "question|mistake|story|contrarian|curiosity|number|how-to"}
  ],
  "chosen_hook": 1,
  "beats": [
    {"name": "HOOK", "start": 0, "end": 2, "voiceover": "...", "screen_text": "...", "show": "..."}
  ],
  "title": "...",
  "caption": "...",
  "hashtags": ["#...", "#...", "#..."]
}
The HOOK beat's voiceover is the chosen hook, word for word. "hooks" has exactly 5 items.
The caption is one or two sentences, under 300 characters, in the same tone, no hashtags inside it.
Give 3 to 5 hashtags.`;

const NO_NOTES = 'None given. Use no statistics, percentages, prices, dates or study results at all. Explain with plain reasoning and everyday examples instead.';

const TRADE_RULE = `
8. This topic asks which asset to buy or how much it will go up. Do not name any coin, stock or
   asset as a pick and do not predict a price. Make the video an explainer about how people get
   hurt chasing picks like this, and what to check before believing one.`;

const REPAIR = `Here is a script you wrote as JSON, and the problems a checker found. Fix only these problems.
Keep everything else the same. Return the full corrected JSON only, same shape.

PROBLEMS
{{problems}}

THE RULES STILL APPLY
Never invent a number. Never promise views, followers or money. No em dashes. No face on camera.

JSON
{{json}}`;

const JSON_RETRY = `The text below was meant to be JSON but does not parse. Return the same content as valid JSON
only, in the same shape, with nothing before or after it.

{{raw}}`;

// ---------- input ----------

const LENGTHS = [30, 45, 60];
const TARGETS = {
  30: { words: [75, 65, 90], chars: [175, 140, 210] },
  45: { words: [115, 100, 130], chars: [255, 210, 300] },
  60: { words: [150, 135, 170], chars: [340, 280, 400] },
};
const KEYS = ['topic', 'niche', 'audience', 'length', 'tone', 'notes', 'cta', 'language', 'platform'];
const HELP = `Give me a topic and I'll write a faceless Short. For example:

Why your sourdough is flat
length: 30
tone: calm, a bit funny
notes: hydration 70-75% for beginners

Only the first line is needed. Optional lines: niche, audience, length (30, 45 or 60), tone, notes (facts and numbers I may use), cta, language, platform.`;

function lenientJson(text) {
  const s = String(text);
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const body = s.slice(a, b + 1);
  for (const t of [body, body.replace(/,\s*([}\]])/g, '$1')]) {
    try { return JSON.parse(t); } catch { /* next */ }
  }
  return null;
}

export function readInput(input, providerConfig = {}) {
  let p = {};
  if (input && typeof input === 'object') p = { ...input };
  else {
    const text = String(input ?? '').replace(/\r/g, '').trim();
    if (!text) return { error: HELP };
    if (text.startsWith('{')) {
      const j = lenientJson(text);
      if (!j || typeof j !== 'object') return { error: `That looks like JSON but I couldn't read it.\n\n${HELP}` };
      p = j;
    } else {
      const loose = [];
      let last = null;
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*([a-zA-Z ]{2,12})\s*:\s*(.*)$/);
        const key = m && m[1].trim().toLowerCase();
        if (m && KEYS.includes(key)) { p[key] = m[2].trim(); last = key; }
        else if (line.trim() && last === 'notes') p.notes += `\n${line.trim()}`;
        else if (line.trim()) loose.push(line.trim());
      }
      if (!p.topic && loose.length) p.topic = loose.shift();
      if (loose.length) p.notes = [p.notes, ...loose].filter(Boolean).join('\n');
    }
  }
  const topic = String(p.topic ?? '').trim();
  if (topic.length < 3) return { error: HELP };
  if (topic.length > 200) return { error: 'That topic is a bit long. Keep it under 200 characters and put the details in "notes:".' };
  let length = Number(String(p.length ?? 30).replace(/[^\d.]/g, '')) || 30;
  length = LENGTHS.reduce((best, l) => (Math.abs(l - length) < Math.abs(best - length) ? l : best), 30);
  const language = String(p.language || providerConfig.language || 'English').trim();
  return {
    topic,
    niche: String(p.niche || '').trim() || 'infer it from the topic',
    audience: String(p.audience || '').trim() || 'people new to the topic',
    length,
    tone: String(p.tone || '').trim() || 'clear, warm, direct',
    notes: String(p.notes || '').trim().slice(0, 4000),
    cta: String(p.cta || '').trim() || 'follow for more',
    language,
    platform: String(p.platform || '').trim() || 'TikTok / Shorts / Reels',
    cjk: /korean|japanese|chinese|mandarin|cantonese|한국|日本|中文/i.test(language) || /[぀-ヿ㐀-鿿가-힯]/.test(topic),
    trade: /which (coin|crypto|token|stock|share)s?\b|\b\d+\s*x\b.*\b(coin|crypto|stock|token)|\b(coin|crypto|stock|token)s?\b.*\b\d+\s*x\b|price prediction|(buy|sell) signal|what to buy/i.test(topic),
    finance: /crypto|bitcoin|\bcoin|stock|trading|forex|invest|\betf\b|options|dividend|savings|budget|debt|\btax/i.test(topic),
  };
}

// ---------- checks (PLAN.md section 5) ----------

const HOOK_TYPES = ['question', 'mistake', 'story', 'contrarian', 'curiosity', 'number', 'how-to'];
// Models name the same angle many ways ("How to", "curiosity gap", "Hot take"). Map them home.
const TYPE_ALIASES = [
  [/^how-?to|tutorial|step|guide|방법|하는법/, 'how-to'], [/curio|open-?loop|gap|tease|secret|호기심|궁금/, 'curiosity'],
  [/contra|hot-?take|myth|unpopular|counter|반전|역발상|통념/, 'contrarian'], [/mistake|error|wrong|don'?t|실수/, 'mistake'],
  [/story|personal|anecdote|pov|이야기|경험|썰/, 'story'], [/question|ask|질문/, 'question'], [/number|list|stat|count|숫자|리스트/, 'number'],
];
export function normType(t) {
  const k = String(t || '').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-?hook$/, '');
  if (HOOK_TYPES.includes(k)) return k;
  for (const [re, to] of TYPE_ALIASES) if (re.test(k)) return to;
  return k;
}
const STOP = new Set('a an the and or but if of to in on at for with your you i my me it its is are was be this that these those not no do does dont don\'t isn\'t its it\'s what why how when here there just one'.split(' '));
const words = (s) => String(s || '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
const content = (s) => new Set(words(s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ')).filter((w) => !STOP.has(w)));
const overlap = (a, b) => {
  const A = content(a), B = content(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
};
const countVo = (beats, cjk) => {
  const vo = beats.map((b) => b.voiceover || '').join(' ');
  return cjk ? vo.replace(/[\s.,!?'"“”‘’…·、。，！？]/g, '').length : words(vo).length;
};

const NUM_RE = /(?<![\p{L}\d.,])(?:[$€£₩]\s?)?\d[\d,]*(?:\.\d+)?\s?(?:%|x\b|×|k\b|m\b|percent\b|times\b)?/giu;
const normNum = (s) => s.replace(/[$€£₩\s,]/g, '').replace(/percent$/i, '%').replace(/times$/i, 'x').replace(/×/g, 'x').toLowerCase();
const bareNum = (s) => normNum(s).replace(/[^\d.]/g, '');
const SPELLED = /\b(one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b[\s-]*(percent|times|x\b|dollars?)/i;

function allowedNumbers(inp) {
  const src = [inp.topic, inp.notes, inp.cta].join(' ');
  const set = new Set();
  for (const m of src.match(NUM_RE) || []) set.add(bareNum(m));
  // ranges like 70-75 or 4-12h
  for (const m of src.match(/\d+(?:\.\d+)?/g) || []) set.add(m);
  return set;
}

function inventedNumbers(text, inp, allowed) {
  const bad = [];
  for (const raw of text.match(NUM_RE) || []) {
    const n = normNum(raw);
    const bare = bareNum(raw);
    if (!bare) continue;
    if (allowed.has(bare)) continue;
    // small counting numbers ("3 steps") are fine when nothing marks them as a statistic
    const isStat = /[%x$€£₩]|k$|m$/.test(n) || /[$€£₩]/.test(raw);
    if (!isStat && Number(bare) >= 1 && Number(bare) <= 10 && Number.isInteger(Number(bare))) continue;
    bad.push(raw.trim());
  }
  const sp = text.match(SPELLED);
  if (sp && !new RegExp(sp[0], 'i').test(`${inp.topic} ${inp.notes}`)) bad.push(sp[0]);
  return [...new Set(bad)];
}

const PROMISES = [
  /guarantee/i, /\bgo(es|ing)? viral\b/i, /\bblow(s|ing)? up\b/i, /million views/i, /\bovernight\b/i,
  /passive income/i, /get rich/i, /\bmake \$|\bearn \$/i, /\$\s?\d[\d,]*\s*(a|per|\/)\s*(day|week|month)/i,
  /quit your job/i, /secret (they|nobody|no one)/i, /will (get|bring) you (more )?(views|followers|money|sales)/i,
  /explode your (page|account|views|growth)/i, /\bfree money\b/i,
];
const NEGATED = /\b(no|not|never|nobody|no one|nothing|without|zero|isn't|aren't|can't|cannot|won't|don't|doesn't|didn't)\b[^.!?\n]{0,24}$/i;
// First match of re that is not negated ("there's no guarantee" warns, it doesn't promise).
function promiseHit(text, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of text.matchAll(g)) {
    if (!NEGATED.test(text.slice(Math.max(0, m.index - 40), m.index))) return m;
  }
  return null;
}
const FACE = /talking head|face ?cam|selfie|your face|film yourself|record yourself|(look|talk|speak)(ing)? (in)?to (the )?camera|you on camera|on[- ]camera host/i;

export function checkScript(s, inp) {
  const problems = [];
  const hooks = Array.isArray(s.hooks) ? s.hooks : [];
  const beats = Array.isArray(s.beats) ? s.beats : [];
  if (hooks.length !== 5) problems.push(`There are ${hooks.length} hooks. There must be exactly 5.`);
  hooks.forEach((h, i) => {
    const n = words(h.text).length;
    if (n < 4 || n > 14) problems.push(`Hook ${i + 1} is ${n} words. Each hook must be 4 to 14 words.`);
    if (!HOOK_TYPES.includes(normType(h.type))) problems.push(`Hook ${i + 1} has type "${h.type}". Use one of: ${HOOK_TYPES.join(', ')}.`);
  });
  const seen = {};
  hooks.forEach((h, i) => {
    const t = normType(h.type);
    if (seen[t] != null) problems.push(`Hooks ${seen[t] + 1} and ${i + 1} are the same angle (both "${t}"). Give hook ${i + 1} an angle no other hook uses.`);
    else seen[t] = i;
  });
  for (let i = 0; i < hooks.length; i++) for (let j = i + 1; j < hooks.length; j++) {
    if (overlap(hooks[i].text, hooks[j].text) > 0.5) problems.push(`Hooks ${i + 1} and ${j + 1} say nearly the same thing. Rewrite hook ${j + 1} so it shares almost no words with hook ${i + 1}.`);
  }
  if (beats.length < 4 || beats.length > 6) problems.push(`There are ${beats.length} beats. Use 4 to 6.`);
  if (beats.length && String(beats[0].name).toUpperCase() !== 'HOOK') problems.push('The first beat must be named HOOK.');
  if (beats.length && String(beats[beats.length - 1].name).toUpperCase() !== 'CTA') problems.push('The last beat must be named CTA.');
  const t = TARGETS[inp.length][inp.cjk ? 'chars' : 'words'];
  const count = countVo(beats, inp.cjk);
  if (count < t[1] || count > t[2]) problems.push(`The voiceover is ${count} ${inp.cjk ? 'characters' : 'words'}. It must be ${t[1]} to ${t[2]}.`);
  beats.forEach((b, i) => {
    const n = words(b.screen_text).length;
    if (!inp.cjk && (n < 1 || n > 7)) problems.push(`Beat ${i + 1} on-screen text is ${n} words. Use 1 to 7.`);
    if (FACE.test(b.show || '')) problems.push(`Beat ${i + 1} "show" needs the creator's face ("${b.show}"). Replace it with something faceless: stock, screen recording, text or hands.`);
    if (!String(b.show || '').trim()) problems.push(`Beat ${i + 1} has no "show" line.`);
  });
  const allText = textOf(s);
  const allowed = allowedNumbers(inp);
  const inv = inventedNumbers(allText, inp, allowed);
  if (inv.length) problems.push(`These numbers are not in the topic or facts: ${inv.map((x) => `"${x}"`).join(', ')}. Remove them or say it without a number.`);
  const src = `${inp.topic} ${inp.notes} ${inp.cta}`;
  for (const re of PROMISES) {
    const m = promiseHit(allText, re);
    if (m && !re.test(src)) problems.push(`"${m[0]}" promises a result. Remove it; explain instead of promising views, followers or money.`);
  }
  const cap = String(s.caption || '');
  if (cap.length > 300) problems.push(`The caption is ${cap.length} characters. Keep it under 300.`);
  if (/#\w/.test(cap)) problems.push('The caption has hashtags inside it. Put hashtags only in "hashtags".');
  if (!String(s.title || '').trim()) problems.push('The title is empty.');
  return problems;
}

const textOf = (s) => [
  ...(s.hooks || []).map((h) => h.text),
  ...(s.beats || []).flatMap((b) => [b.voiceover, b.screen_text]),
  s.title, s.caption,
].filter(Boolean).join('\n');

// ---------- fixes code can make on its own ----------

const dashFix = (v) => (typeof v === 'string'
  ? v.replace(/\s*[\u2014\u2013]\s*(?=[A-Za-z])/g, ', ').replace(/\s*[\u2014\u2013]\s*/g, '. ').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim()
  : v);

export function autoFix(s, inp) {
  const out = JSON.parse(JSON.stringify(s));
  out.hooks = (out.hooks || []).map((h) => ({ text: dashFix(String(h.text || '')), type: normType(h.type) }));
  out.beats = (out.beats || []).map((b) => ({
    name: String(b.name || 'STEP').toUpperCase(),
    start: Number(b.start) || 0,
    end: Number(b.end) || 0,
    voiceover: dashFix(String(b.voiceover || '')),
    screen_text: dashFix(String(b.screen_text || '')),
    show: dashFix(String(b.show || '')),
  }));
  out.title = dashFix(String(out.title || ''));
  if (out.title.length > 70) out.title = out.title.slice(0, 70).replace(/\s+\S*$/, '').replace(/[,.;:]$/, '');
  out.caption = dashFix(String(out.caption || ''));
  let tags = (Array.isArray(out.hashtags) ? out.hashtags : String(out.hashtags || '').split(/[\s,]+/))
    .map((x) => `#${String(x).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '')}`)
    .filter((x) => x.length > 1);
  tags = [...new Set(tags.map((x) => x.toLowerCase()))].slice(0, 5);
  out.hashtags = tags;
  if (inp.finance && !/not financial advice/i.test(out.caption)) {
    out.caption = `${out.caption.replace(/\s+$/, '')}${/[.!?]$/.test(out.caption.trim()) ? '' : '.'} Educational, not financial advice.`.trim();
  }
  // the HOOK beat says the chosen hook word for word
  const ci = Math.min(Math.max(1, Number(out.chosen_hook) || 1), Math.max(1, out.hooks.length)) - 1;
  out.chosen_hook = ci + 1;
  if (out.beats[0] && out.hooks[ci]) out.beats[0].voiceover = out.hooks[ci].text;
  out.beats = retime(out.beats, inp.length);
  return out;
}

// Beats start at 0, never overlap, end exactly at the length, hook 2 to 3 seconds.
export function retime(beats, length) {
  if (!beats.length) return beats;
  const dur = beats.map((b) => Math.max(0.5, (b.end || 0) - (b.start || 0)));
  const hook = Math.min(3, Math.max(2, dur[0] || 2));
  const rest = dur.slice(1);
  const restSum = rest.reduce((a, b) => a + b, 0) || 1;
  const left = length - hook;
  let t = 0;
  return beats.map((b, i) => {
    const d = i === 0 ? hook : (rest[i - 1] / restSum) * left;
    const start = Math.round(t * 2) / 2;
    t += d;
    const end = i === beats.length - 1 ? length : Math.round(t * 2) / 2;
    return { ...b, start, end };
  });
}

// ---------- output ----------

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}${s % 1 ? '.5' : ''}`;

export function render(s, inp, unresolved) {
  const unit = inp.cjk ? 'characters' : 'words';
  const t = TARGETS[inp.length][inp.cjk ? 'chars' : 'words'];
  const count = countVo(s.beats, inp.cjk);
  const L = [];
  L.push(`SHORTS SCRIPTER: ${inp.topic} (${inp.length}s, ~${count} ${unit})`, '');
  L.push('HOOKS (pick one, say it in the first 2 seconds)');
  s.hooks.forEach((h, i) => L.push(`${i + 1}. ${h.text}${' '.repeat(Math.max(1, 58 - h.text.length))}[${h.type}]`));
  L.push('', 'SCRIPT');
  s.beats.forEach((b, i) => {
    const tag = i === 0 ? `(say hook #${s.chosen_hook}) ${b.voiceover}` : b.voiceover;
    L.push(`${`${clock(b.start)}-${clock(b.end)}`.padEnd(11)}${b.name.padEnd(10)}${tag}`);
    L.push(`${' '.repeat(11)}Screen:   "${b.screen_text}"`);
    L.push(`${' '.repeat(11)}Show:     ${b.show}`);
  });
  L.push('', `TITLE      ${s.title}`, `CAPTION    ${s.caption}`, `HASHTAGS   ${s.hashtags.join(' ')}`, '');
  if (!unresolved.length) {
    L.push(`CHECKS     ${count} ${unit} (target ${t[1]}-${t[2]}) · 5 different hooks · no numbers outside your notes · no promises · no em dashes`);
  } else {
    L.push('CHECKS     These still failed after one repair. Fix them before you record:');
    for (const p of unresolved) L.push(`           - ${p}`);
  }
  return L.join('\n');
}

// ---------- entry ----------

const fill = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));

export function buildPrompt(inp) {
  const t = TARGETS[inp.length][inp.cjk ? 'chars' : 'words'];
  return fill(PROMPT, {
    ...inp,
    notes: inp.notes || NO_NOTES,
    word_target: t[0], word_min: t[1], word_max: t[2],
    unit: inp.cjk ? 'characters (not counting spaces or punctuation)' : 'words',
    extra_rules: inp.trade ? TRADE_RULE : '',
  });
}

async function ask(model, prompt) {
  const raw = String(await model.complete(prompt));
  let j = lenientJson(raw);
  if (!j) j = lenientJson(String(await model.complete(fill(JSON_RETRY, { raw: raw.slice(0, 12000) }))));
  return j;
}

export async function handleMessage(input, providerConfig = {}, deps = {}) {
  const inp = readInput(input, providerConfig);
  if (inp.error) return inp.error;
  let model;
  try { model = deps.model || getModelClient(providerConfig); } catch (e) {
    return `I couldn't start your model: ${e.message}. Check the provider and key in your Druve settings.`;
  }
  let s;
  try {
    s = await ask(model, buildPrompt(inp));
    if (!s) return 'Your model answered, but not in a form I could read, twice. Try again, or pick a stronger model in your Druve settings.';
    s = autoFix(s, inp);
    let problems = checkScript(s, inp);
    if (problems.length) {
      const fixed = await ask(model, fill(REPAIR, { problems: problems.map((p) => `- ${p}`).join('\n'), json: JSON.stringify(s, null, 2) }));
      if (fixed) {
        const f = autoFix(fixed, inp);
        const fp = checkScript(f, inp);
        if (fp.length <= problems.length) { s = f; problems = fp; }
      }
      // last resort for invented numbers: drop the sentences that carry them
      if (problems.some((p) => p.startsWith('These numbers'))) {
        s = dropInventedSentences(s, inp);
        problems = checkScript(s, inp);
      }
    }
    if (unusable(s, inp)) {
      return `Your model's answer didn't come back as a usable script, even after one repair. What was wrong:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nTry again, or pick a stronger model in your Druve settings.`;
    }
    return render(s, inp, problems);
  } catch (e) {
    return `Your model returned an error: ${e.message}. Check your key and credits, then try again.`;
  }
}

// Too broken to hand over as a script: few hooks or beats, placeholder text, or under half the words.
function unusable(s, inp) {
  const t = TARGETS[inp.length][inp.cjk ? 'chars' : 'words'];
  const placeholder = [...s.hooks.map((h) => h.text), ...s.beats.map((b) => b.voiceover)].some((x) => /^\s*(\.\.\.|…)?\s*$/.test(x));
  return s.hooks.length < 3 || s.beats.length < 3 || placeholder || countVo(s.beats, inp.cjk) < t[1] / 2;
}

function dropInventedSentences(s, inp) {
  const allowed = allowedNumbers(inp);
  const clean = (text) => String(text || '').split(/(?<=[.!?])\s+/)
    .filter((sent) => !inventedNumbers(sent, inp, allowed).length).join(' ');
  const out = JSON.parse(JSON.stringify(s));
  out.beats = out.beats.map((b, i) => (i === 0 ? b : { ...b, voiceover: clean(b.voiceover) || b.voiceover }));
  out.caption = clean(out.caption);
  return out;
}
