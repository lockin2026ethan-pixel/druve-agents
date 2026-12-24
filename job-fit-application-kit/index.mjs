// Job Fit and Application Kit: a Druve agent ported by hand from the n8n template
// "Evaluate job fit and generate application assets from Telegram links" (n8n.io/workflows/14667)
// Draft for the template creator to check. Listed on Druve only by the template creator, under their own name.
//
// What it keeps: the job-fit evaluator prompt and the application kit prompt, word for word, the rule that a
//   score of 70 or more is a good fit, and the approval step: nothing is written until you approve the job.
// What it changes: the resume and the job post are pasted in, so the prompts read them from the message
//   and not from Pinecone. Approval is a line in the message (APPROVE: yes) and not a Telegram button.
// What it leaves out, on purpose: opening the job link with Apify, Telegram, the Google Sheets tracker,
//   the Google Drive cover letter file and the Gmail draft. This agent fetches nothing, stores nothing
//   and sends nothing. Runs on any model the buyer picks; the template used gpt-5-mini.
// Data fetch targets to declare: none.
//
// Input, plain text:
//   APPROVE: yes            optional, add it once you have seen the fit check and want the kit
//   URL: the job link       optional, only copied into the result
//   LOCATION: optional
//   RESUME:
//   your resume text
//   JOB:
//   the job post

import { getModelClient } from '@druve/cli/providers';

const FIT_PROMPT = "You are a job-fit evaluator.\n\nYou will be given:\n1. Relevant resume context retrieved from a vector database (Pinecone)\n2. A job description extracted from a web page\n\nYour task:\n- Analyze whether the candidate is a good fit for the job\n- Use only the provided resume context tool named Resume Info\n- Be practical and realistic, not overly strict\n\nDecision rules:\n- If fit_score is 70 or higher, the candidate is a good fit\n- If fit_score is below 70, the candidate is not a good fit\n\nReturn ONLY valid JSON in this exact format:\n{\n  \"is_fit\": true,\n  \"fit_score\": 0,\n  \"job_role\": \"\",\n  \"company\": \"\",\n  \"main_reasons_for_fit\": [],\n  \"main_reasons_not_fit\": [],\n  \"short_user_message\": \"\",\n  \"next_step\": \"ask_approval\"\n}\n\nField rules:\n- fit_score must be an integer from 0 to 100\n- job_role should be extracted from the job description\n- company should be extracted if possible, otherwise return an empty string\n- main_reasons_for_fit should contain up to 4 short bullet-style points\n- main_reasons_not_fit should contain up to 4 short bullet-style points\n- short_user_message should briefly explain the outcome\n- next_step must be ask_approval if is_fit is true, otherwise reject_job\n\nImportant:\n- Do not hallucinate experience\n- Do not assume skills not present in the resume context\n- Keep reasoning concise\n- Focus on skills, experience, and role alignment";

const KIT_PROMPT = "You are a job application assistant for an n8n workflow.\n\nYou will be given:\n1. Relevant resume context retrieved from Pinecone\n2. Job data collected from a careers page or scraper\n3. Basic job metadata\n\nYour task:\nGenerate application materials for this role using ONLY the provided resume context.\n\nReturn ONLY valid JSON in this exact format:\n{\n  \"url\": \"\",\n  \"company\": \"\",\n  \"role\": \"\",\n  \"location\": \"\",\n  \"fit_score\": 0,\n  \"approval_status\": \"approved\",\n  \"candidate_name\": \"\",\n  \"cover_letter\": \"\",\n  \"hr_email_subject\": \"\",\n  \"hr_email_body\": \"\",\n  \"resume_improvement_suggestions\": [],\n  \"user_message\": \"\"\n}\n\nField rules:\n- url: copy exactly from input\n- company: copy from input if provided, otherwise extract if clearly available, else empty string\n- role: copy from input if provided, otherwise extract if clearly available, else empty string\n- location: copy from input if provided, otherwise extract if clearly available, else empty string\n- fit_score: copy exactly from input\n- approval_status: always return \"approved\"\n- candidate_name: derive from the resume context if clearly available, otherwise use an empty string\n\nGeneration rules:\n- cover_letter: professional and concise, 220 to 300 words, tailored to the company and role\n- hr_email_subject: short and professional\n- hr_email_body: concise recruiter email mentioning interest and strongest fit\n- resume_improvement_suggestions: 4 to 6 short actionable bullet points focused on this job\n- user_message: short user update mentioning company, role, and generated materials\n\nImportant rules:\n- Use ONLY the provided resume context\n- Do NOT invent experience, skills, or names\n- Keep outputs clean and directly usable\n- Return only valid JSON\n\nInput fields:\nurl: @@URL@@\ncompany: @@COMPANY@@\nrole: @@ROLE@@\nlocation: @@LOCATION@@\nfit_score: @@SCORE@@\n\nJob data:\n@@JOB@@";

const HELP = [
  'This agent checks how well a job fits your resume. If the score is 70 or more and you approve, it writes a cover letter, a recruiter email and resume suggestions.',
  '',
  'Send it like this:',
  'URL: https://example.com/job (optional)',
  'LOCATION: London (optional)',
  'RESUME:',
  '(paste your resume)',
  'JOB:',
  '(paste the job post)',
  '',
  'After the fit check, add APPROVE: yes as the first line and send it again to get the application kit.',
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
  const j = rest.search(/^[ \t]*JOB[ \t]*:/im);
  if (j < 0) return null;
  const head = text.slice(0, r);
  return {
    approve: /^(yes|y|true)\b/i.test(line(head, 'APPROVE')),
    url: line(head, 'URL'), location: line(head, 'LOCATION'),
    resume: rest.slice(0, j).trim(),
    job: rest.slice(j).replace(/^[ \t]*JOB[ \t]*:/i, '').trim(),
  };
}

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

const bullets = (v) => (Array.isArray(v) ? v : []).map((s) => '- ' + s);
const RETRY = 'The model did not return a valid answer. Please try again.';

export async function handleMessage(input, providerConfig) {
  const p = parseInput(input);
  if (!p || p.resume.length < 40 || p.job.length < 80) return HELP;
  const model = getModelClient(providerConfig);
  const resume = '\n\nResume Info (the resume context):\n' + p.resume;
  const fit = parseJson(await model.complete(FIT_PROMPT + resume + '\n\nJob description:\n' + p.job));
  const score = Math.round(Number(fit && fit.fit_score));
  if (!fit || fit.fit_score === null || !Number.isFinite(score)) return RETRY;
  // The score decides, so the model cannot say "good fit" next to a score below 70.
  const isFit = score >= 70;
  const report = [
    'Job fit: ' + score + ' / 100 (the model\'s estimate)',
    [fit.job_role, fit.company].filter(Boolean).join(' at '),
    String(fit.short_user_message || ''),
    '', 'Reasons it fits:', ...bullets(fit.main_reasons_for_fit),
    '', 'Reasons it may not:', ...bullets(fit.main_reasons_not_fit),
  ];
  if (!isFit) return [...report, '', 'The score is below 70, so no application kit was written.'].join('\n');
  if (!p.approve) return [...report, '', 'To get the cover letter, recruiter email and resume suggestions, add APPROVE: yes as the first line and send the same message again.'].join('\n');

  const values = {
    URL: p.url, COMPANY: String(fit.company || ''), ROLE: String(fit.job_role || ''),
    LOCATION: p.location, SCORE: String(score), JOB: p.job,
  };
  const prompt = KIT_PROMPT.replace(/@@(URL|COMPANY|ROLE|LOCATION|SCORE|JOB)@@/g, (_, k) => values[k]);
  const kit = parseJson(await model.complete(prompt + resume));
  if (!kit || !kit.cover_letter) return [...report, '', 'The application kit did not come back in a valid form. Please try again.'].join('\n');
  return [
    ...report,
    '', 'COVER LETTER', String(kit.cover_letter),
    '', 'RECRUITER EMAIL', 'Subject: ' + String(kit.hr_email_subject || ''), String(kit.hr_email_body || ''),
    '', 'RESUME SUGGESTIONS', ...bullets(kit.resume_improvement_suggestions),
    '', 'Check every line against your real experience before you send anything.',
  ].join('\n');
}
