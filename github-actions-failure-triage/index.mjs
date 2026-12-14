// GitHub Actions Failure Triage: a Druve agent ported by hand from the n8n template
// "Triage GitHub Actions failures with history, rerun rules, and human review"
// by Ali Abdullah (https://n8n.io/workflows/23090). Draft for Ali to check. Nothing is published.
//
// What it keeps: the error signature extraction (the first line with ##[error], Error: or FAIL,
// the failing "Run" step, numbers and paths normalised), the infrastructure word list, the
// verdict rules and confidence threshold (0.65) from "Agent Reason And Decide", and the
// template's own Gemini-style prompt: "Suggest a fix for this CI failure. Signature: ... Failing step: ..."
// What it leaves out: the webhook and schedule triggers, the Google Sheets history, the Slack and
// Gmail alerts, creating issues and requesting reruns. A Druve agent returns the verdict to the buyer.
// Because the Sheets history is not kept, every run is treated as a first sighting of the signature,
// so a verdict is "rerun" only for an infrastructure pattern, otherwise "human_review".
// What it adds: nothing beyond the buyer's own model answering the template's prompt.
// Data fetch target to declare: api.github.com (GitHub then redirects log downloads to its own log host)
//
// Input (plain text), either:
//   LOG: paste the failed job's log text
// or:
//   REPO: owner/name
//   RUN ID: the GitHub Actions run id
//   GITHUB TOKEN: a token that can read Actions on that repo
//
// To publish it under your name on druve.ai:
//   1. Put this file in a GitHub repo (private is fine) and copy the file's link.
//   2. Go to druve.ai/build/new, fill in the short steps (name, what it does, price or free),
//      paste the link into "Agent code", and publish.
//   It runs on each buyer's own model key, so it costs you nothing to run.

import { getModelClient } from '@druve/cli/providers';

const MAX_LOG_CHARS = 12000;
const CONFIDENCE_THRESHOLD = 0.65;
const INFRA_WORDS = ['timeout', 'network', 'connection refused', 'econnrefused', 'no space left', 'out of memory', 'runner', 'dependency'];
const labels = 'LOG|REPO|RUN ID|GITHUB TOKEN';

function grab(raw, label) {
  const m = raw.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:${labels})\\s*:|$)`, 'i'));
  return m ? m[1].trim() : '';
}

export function readInput(input) {
  const raw = String(input || '').trim();
  const log = grab(raw, 'LOG');
  const repo = grab(raw, 'REPO');
  const runId = grab(raw, 'RUN ID').replace(/\D/g, '');
  const token = grab(raw, 'GITHUB TOKEN');
  return { log: log || (!repo && !token ? raw : ''), repo: /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : '', runId, token };
}

async function gh(url, token, text) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return text ? res.text() : res.json();
}

async function fetchFailedJobLog({ repo, runId, token }) {
  const jobs = await gh(`https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs`, token);
  const list = jobs.jobs || [];
  const failed = list.find((j) => j.conclusion === 'failure');
  if (!failed) return { name: '', summary: list.map((j) => `${j.name}:${j.conclusion || j.status}`).join(', ').slice(0, 2000), text: '' };
  const text = await gh(`https://api.github.com/repos/${repo}/actions/jobs/${failed.id}/logs`, token, true);
  return { name: failed.name || '', summary: '', text };
}

export function extractSignature(logs, workflowName = 'unknown_workflow') {
  const lines = String(logs || '').slice(0, MAX_LOG_CHARS).split('\n');
  let failingStep = '';
  let errorLine = '';
  for (const line of lines) {
    if (line.indexOf('##[error]') >= 0 || line.indexOf('Error:') >= 0 || line.indexOf('FAIL') >= 0) {
      if (!errorLine) errorLine = line.slice(0, 300);
    }
    if (line.indexOf('Run ') === 0 && line.indexOf('##') < 0) failingStep = line.slice(0, 200);
  }
  if (!errorLine) errorLine = 'No explicit error line in truncated log';
  const m = errorLine.match(/([A-Za-z0-9_.\-\/]+\.(?:js|ts|tsx|jsx|py|go|java|rb|cs|php|rs)):(\d+)/);
  const normalised = errorLine.replace(/[0-9]+/g, 'N').replace(/\/[A-Za-z0-9_.\-\/]+/g, '/PATH').slice(0, 200);
  const step = failingStep || 'unknown_step';
  return { errorLine, failingStep: step, errorSignature: `${normalised} | ${step} | ${workflowName}`, evidenceFileLine: m ? `${m[1]}:${m[2]}` : '' };
}

export function decide(sig, geminiAvailable) {
  const errorPart = (sig.errorSignature.split(' | ')[0] || '').toLowerCase();
  const isInfra = INFRA_WORDS.some((w) => errorPart.indexOf(w) >= 0);
  let verdict = 'unknown', action = 'human_review', confidence = 0.4, reason = 'missing_or_low_confidence_evidence';
  if (sig.errorLine.indexOf('No explicit error line') === 0) {
    reason = 'missing_error_evidence';
  } else if (isInfra) {
    verdict = 'infrastructure'; action = 'rerun'; confidence = 0.75; reason = 'infrastructure_pattern_in_signature';
  } else {
    confidence = 0.5; reason = 'first_failure_no_history_match';
  }
  let evidenceSteps = 0;
  if (sig.errorLine.indexOf('No explicit error line') !== 0) evidenceSteps++;
  if (geminiAvailable) evidenceSteps++;
  const humanReview = action === 'human_review' || confidence < CONFIDENCE_THRESHOLD;
  if (humanReview) action = 'human_review';
  return { verdict, action, confidence, reason, humanReview, evidenceSteps };
}

export async function handleMessage(input, providerConfig) {
  const v = readInput(input);
  let logText = v.log;
  let jobName = '';
  if (!logText && v.repo && v.runId && v.token) {
    try {
      const r = await fetchFailedJobLog(v);
      if (!r.text) return `No failed job found in that run. Jobs: ${r.summary || 'none listed'}.`;
      logText = r.text;
      jobName = r.name;
    } catch (e) {
      return `Could not read the run: ${e.message}. Check the repo, run id and that the token can read Actions.`;
    }
  }
  if (!logText) {
    return 'Send the failed job log to triage, for example:\nLOG: <paste the log text>\nor fetch it from GitHub:\nREPO: owner/name\nRUN ID: 1234567890\nGITHUB TOKEN: ghp_...';
  }
  const sig = extractSignature(logText, jobName || 'unknown_workflow');
  let suggestion = '';
  try {
    const model = getModelClient(providerConfig);
    suggestion = String(await model.complete(`Suggest a fix for this CI failure. Signature: ${sig.errorSignature}. Failing step: ${sig.failingStep}`)).trim().slice(0, 2000);
  } catch (e) {
    suggestion = '';
  }
  const d = decide(sig, suggestion.length > 0);
  return [
    `## Verdict: ${d.verdict}`,
    `Action: ${d.action}${d.humanReview ? ' (a person should review this)' : ''}`,
    `Confidence: ${d.confidence} (reason: ${d.reason})`,
    '## Evidence',
    `Error line: ${sig.errorLine}`,
    `Failing step: ${sig.failingStep}`,
    sig.evidenceFileLine && `File and line in log: ${sig.evidenceFileLine}`,
    `Signature: ${sig.errorSignature}`,
    '## Suggested fix',
    (suggestion ? suggestion.slice(0, 500) : 'No model suggestion available, use the evidence lines only.'),
    'Note: this run has no failure history, so every signature is treated as new.',
  ].filter(Boolean).join('\n');
}
