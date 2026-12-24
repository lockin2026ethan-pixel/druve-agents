// Resume Market Gap Coach: a Druve agent ported by hand from the n8n template
// "Analyze your resume against LinkedIn jobs with OpenAI and Google Sheets" (n8n.io/workflows/15420)
//. Draft for the template creator to check. Listed on Druve only by the template creator, under their own name.
// Nothing is published.
//
// What it keeps: the "AI Agent" career coach prompt word for word, including the readiness score, the
//   high-frequency missing skills, the blunt coach notes and the four-week plan.
// What it changes: the resume and the job posts are pasted in by the buyer. The job fields that the
//   template joined into title, company, location and description arrive as one pasted block.
// What it leaves out, on purpose: reading Google Drive and Sheets, fetching LinkedIn pages, the Telegram
//   message and the log sheet. This agent fetches nothing and stores nothing.
//   Runs on any model the buyer picks; the template used gpt-4o-mini.
// Data fetch targets to declare: none.
//
// Input, plain text:
//   ROLE: the job title you want
//   LOCATION: optional
//   LEVEL: optional
//   RESUME:
//   your resume text
//   JOBS:
//   3 to 10 job descriptions, one after another

import { getModelClient } from '@druve/cli/providers';

const PROMPT = "You are an expert Senior Career Coach. \n\nGoal: Analyze the \"Delta\" between the user's current resume and the reality of the job market based on these scraped job listings.\n\nInputs:\n- User Resume: @@RESUME@@\n\n- Market Data (Jobs):\n\n@@JOBS@@\n\n- My Goal: Role: @@ROLE@@ location: \n@@LOCATION@@\n\nExperince: @@LEVEL@@\n\nTask:\n1. Identify 'High-Frequency Missing Skills': Analyze the aggregated job descriptions and identify the top 3 to 5 technical skills that appear REPEATEDLY across multiple jobs but are missing from the resume. Strictly ignore unique, one-off skills that only appear in a single JD.\n2. Career Coach Analysis: Be blunt. Based on the gap between the resume and these high-frequency market demands, why is the user not landing these roles yet?\n3. 30-Day Action Plan: Create a rigorous 4-week (30-day) roadmap to close these specific gaps.\n   - Week 1 (Days 1-7): Knowledge Acquisition (Specific courses, tools, or libraries to learn the top missing skills).\n   - Week 2 (Days 8-14): Guided Practice (Small exercises or mini-projects to build muscle memory).\n   - Week 3 (Days 15-21): The Capstone Project (What specific, complex feature should they build and add to their portfolio to prove these skills?).\n   - Week 4 (Days 22-30): Market Positioning (How to rewrite the resume summary, bullet points, and LinkedIn profile to reflect this new 30-day transformation).\n\nOutput: You must return ONLY a valid JSON object.\n{\n  \"readiness_score\": 65,\n  \"high_frequency_missing_skills\": [\"Skill A\", \"Skill B\", \"Skill C\"],\n  \"coach_notes\": \"...\",\n  \"training_plan_30_days\": {\n    \"week_1_foundations\": \"...\",\n    \"week_2_practice\": \"...\",\n    \"week_3_portfolio_project\": \"...\",\n    \"week_4_repositioning\": \"...\"\n  }\n}";

const HELP = [
  'This agent compares your resume with several real job posts and finds the skills that keep coming up missing, then writes a 30-day plan.',
  '',
  'Send it like this:',
  'ROLE: Data Analyst',
  'LOCATION: London (optional)',
  'LEVEL: Entry level (optional)',
  'RESUME:',
  '(paste your resume)',
  'JOBS:',
  '(paste 3 to 10 job descriptions)',
].join('\n');

function line(head, name) {
  const m = head.match(new RegExp('^[ \\t]*' + name + '[ \\t]*:[ \\t]*(.*)$', 'im'));
  return m ? m[1].trim() : '';
}

export function parseInput(input) {
  const text = String(input || '').replace(/\r/g, '');
  const r = text.search(/^[ \t]*RESUME[ \t]*:/im);
  if (r < 0) return null;
  const rest = text.slice(r).replace(/^[ \t]*RESUME[ \t]*:/i, '');
  const j = rest.search(/^[ \t]*JOBS[ \t]*:/im);
  if (j < 0) return null;
  const head = text.slice(0, r);
  return {
    role: line(head, 'ROLE'), location: line(head, 'LOCATION'), level: line(head, 'LEVEL'),
    resume: rest.slice(0, j).trim(),
    jobs: rest.slice(j).replace(/^[ \t]*JOBS[ \t]*:/i, '').trim(),
  };
}

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

export async function handleMessage(input, providerConfig) {
  const p = parseInput(input);
  if (!p || !p.role || p.resume.length < 40 || p.jobs.length < 80) return HELP;
  const values = {
    RESUME: p.resume, JOBS: p.jobs, ROLE: p.role,
    LOCATION: p.location || 'Not specified', LEVEL: p.level || 'Not specified',
  };
  const prompt = PROMPT.replace(/@@(RESUME|JOBS|ROLE|LOCATION|LEVEL)@@/g, (_, k) => values[k]);
  const out = parseJson(await getModelClient(providerConfig).complete(prompt));
  if (!out) return 'The model did not return a valid answer. Please try again.';
  const plan = out.training_plan_30_days || {};
  const skills = Array.isArray(out.high_frequency_missing_skills) ? out.high_frequency_missing_skills : [];
  return [
    'Market readiness: ' + (out.readiness_score ?? 'not given') + ' / 100 (the model\'s estimate)',
    '', 'Skills that keep coming up missing:', ...skills.map((s) => '- ' + s),
    '', 'Coach notes:', String(out.coach_notes || ''),
    '', 'Week 1 (days 1 to 7), foundations:', String(plan.week_1_foundations || ''),
    '', 'Week 2 (days 8 to 14), practice:', String(plan.week_2_practice || ''),
    '', 'Week 3 (days 15 to 21), portfolio project:', String(plan.week_3_portfolio_project || ''),
    '', 'Week 4 (days 22 to 30), repositioning:', String(plan.week_4_repositioning || ''),
  ].join('\n');
}
