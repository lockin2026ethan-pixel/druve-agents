// Wallet Balance Check: a Druve agent ported by hand from the n8n template
// "Web3 Wallet Tracker: Sync Balances to GA4, BigQuery, and Discord Whale Alerts"
// by Adil Khan (https://n8n.io/workflows/13202). Draft for Adil to check. Nothing is published.
// Credit: Scalo Labs blog post on the original workflow:
// https://www.scalolabs.com/blog/web3-analytics/track-web3-wallet-balance-ga4-bigquery-n8n
//
// What it keeps: the Zerion call (GET /v1/wallets/{address}/portfolio?currency=usd with
// the key as the Basic auth user), the balance field (data.attributes.total.positions)
// and the whale rule: balance of 50 USD or more is a whale (the template's switch).
// What it leaves out: the GTM webhook, GA4 Measurement Protocol, BigQuery and the
// Discord post. A Druve agent returns the result to the buyer instead.
// What it adds: the buyer's model writes a short plain-English summary of the results.
// Data fetch target to declare: api.zerion.io
//
// Input (plain text):
//   ZERION KEY: your Zerion API key
//   WALLETS: one wallet address per line (or comma separated)
//   WHALE THRESHOLD: optional, in USD, default 50
//
// To publish it under your name on druve.ai:
//   1. Put this file in a GitHub repo (private is fine) and copy the file's link.
//   2. Go to druve.ai/build/new, fill in the short steps (name, what it does, price or free),
//      paste the link into "Agent code", and publish.
//   It runs on each buyer's own model key and Zerion key, so it costs you nothing to run.

import { getModelClient } from '@druve/cli/providers';

const labels = 'ZERION KEY|WALLETS|WALLET|WHALE THRESHOLD';
function grab(raw, label) {
  const m = raw.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:${labels})\\s*:|$)`, 'i'));
  return m ? m[1].trim() : '';
}

export function readInput(input) {
  const raw = String(input || '').trim();
  const key = grab(raw, 'ZERION KEY');
  const wallets = (grab(raw, 'WALLETS') || grab(raw, 'WALLET')).split(/[\s,;]+/).filter((w) => /^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}|[\w-]+\.eth)$/.test(w));
  const th = Number(grab(raw, 'WHALE THRESHOLD'));
  return { key, wallets: [...new Set(wallets)].slice(0, 25), threshold: Number.isFinite(th) && th > 0 ? th : 50 };
}

async function balanceOf(address, key) {
  const res = await fetch(`https://api.zerion.io/v1/wallets/${encodeURIComponent(address)}/portfolio?currency=usd`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${key}:`).toString('base64'), accept: 'application/json' },
  });
  if (!res.ok) return { address, error: `Zerion answered ${res.status}` };
  const j = await res.json();
  const usd = Number(j?.data?.attributes?.total?.positions);
  return Number.isFinite(usd) ? { address, usd } : { address, error: 'no balance in the answer' };
}

export async function handleMessage(input, providerConfig) {
  const v = readInput(input);
  if (!v.key || !v.wallets.length) {
    return 'Send your Zerion API key and the wallets to check, for example:\nZERION KEY: zk_...\nWALLETS:\n0x1234...\n0xabcd...\nWHALE THRESHOLD: 50 (optional, USD)';
  }
  const rows = [];
  for (const a of v.wallets) rows.push(await balanceOf(a, v.key));
  const lines = rows.map((r) => (r.error ? `${r.address}: could not read (${r.error})` : `${r.address}: $${r.usd.toFixed(2)}${r.usd >= v.threshold ? ' WHALE' : ''}`));
  const ok = rows.filter((r) => !r.error);
  let summary = '';
  if (ok.length) {
    const model = getModelClient(providerConfig);
    summary = String(await model.complete(
      `You summarise wallet balances in plain English for a non-technical reader. Whale means a balance of ${v.threshold} USD or more. Use only the numbers given, state the total, name the largest wallet and list the whales. Do not give investment advice. Keep it under 120 words.\n\n${lines.join('\n')}`
    )).trim();
  }
  return ['## Wallet balances', lines.join('\n'), summary && `## Summary\n${summary}`].filter(Boolean).join('\n\n');
}
