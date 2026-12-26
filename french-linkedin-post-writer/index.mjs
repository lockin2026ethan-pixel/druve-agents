// Post LinkedIn en français: a Druve agent ported by hand from the n8n template
// "Create and optimize B2B LinkedIn AI posts with Groq and Telegram alerts" (n8n.io/workflows/18780)
// Draft for the template creator to check. Listed on Druve only by the template creator, under their own name.
//
// What it keeps: the four steps (write, check against six criteria, marketing review, final version), the
//   template's French prompts and system messages, and the final check: all fields present, at least 80
//   words, a question in the post, a score of 7 or more.
// What changes:
//   - The template always wrote about AI automation. The subject, the services and the reader are now inputs.
//   - The template asked for at least one number in every post, so a model could make one up. The agent now
//     uses only the numbers you give it, and is told not to invent any.
//   - When the final check fails, the template waits a minute and runs a second, similar chain. Here the
//     final step runs once more with the reason. If it fails again, you see the post and what is wrong.
// What it leaves out: posting to LinkedIn and the Telegram messages.
// Data fetch targets to declare: none.
//
// Input, plain text:
//   SUJET: le sujet du post
//   SERVICES: ce que vous proposez
//   CIBLE: optional, who should read it
//   CHIFFRES: optional, real numbers the post may use

import { getModelClient } from '@druve/cli/providers';

const WRITE = "Tu es un copywriter LinkedIn expert en B2B tech. Tu écris des posts courts, percutants et orientés conversion pour attirer des dirigeants d'entreprise. Tu ne mets jamais de titre, d'introduction ou d'explication autour du post. Tu écris directement le post et rien d'autre.\n\nÉcris un post LinkedIn professionnel sur ce sujet : @@SUJET@@\n\nRègles strictes :\n- Entre 180 et 280 mots exactement\n- Ton professionnel, direct et moderne\n- 3 à 5 emojis maximum, bien placés\n- Paragraphes courts (2-3 lignes max)\n- Pas de bullet points ni de gras excessif\n\nStructure OBLIGATOIRE :\n1. ACCROCHE (1 ligne choc qui interpelle un dirigeant)\n2. LE PROBLÈME (2-3 lignes : ce que vit le lecteur)\n3. LA SOLUTION (3-4 lignes : comment régler ce problème concrètement)\n4. MES SERVICES (2 lignes : @@SERVICES@@)\n5. QUESTION FINALE (1 ligne engageante avec ?)\n\nLe post doit donner envie à ce lecteur de prendre contact : @@CIBLE@@\nRéponds UNIQUEMENT avec le texte du post, sans titre ni explication.\n\nChiffres que tu peux utiliser : @@CHIFFRES@@\nN'invente aucun chiffre, aucun client et aucun résultat.";
const CHECK = "Tu es un auditeur de contenu LinkedIn B2B. Tu analyses des posts et tu réponds UNIQUEMENT en JSON valide, sans aucun texte autour, sans backticks, sans markdown. Jamais de texte avant ou après le JSON.\n\nAnalyse ce post LinkedIn sur ce sujet : @@SUJET@@\n\n---\n@@POST@@\n---\n\nVérifie ces 6 critères (oui/non) :\n1. Accroche forte en première ligne\n2. Problème business clairement exprimé\n3. Solution concrète mentionnée\n4. Bénéfices concrets présents, sans chiffre inventé\n5. Services mis en avant\n6. Question finale avec ?\n\nDonne un score global sur 10.\n\nRéponds UNIQUEMENT en JSON valide, sans texte avant ni après, sans markdown :\n{\"score\":8,\"criteres\":{\"accroche\":true,\"probleme\":true,\"solution_ia\":true,\"benefices\":true,\"services\":true,\"question_finale\":true},\"points_forts\":[\"point 1\",\"point 2\"],\"points_a_ameliorer\":[\"amélioration 1\"]}";
const MARKETING = "Tu es un stratège marketing B2B spécialisé LinkedIn. Tu analyses des posts et tu réponds UNIQUEMENT en JSON valide, sans aucun texte autour, sans backticks, sans markdown. Le champ version_amelioree doit toujours contenir un post complet avec une question finale (?).\n\nVoici l'audit d'un post LinkedIn :\n@@AUDIT@@\n\nLe post :\n@@POST@@\n\nSur la base de cet audit, effectue une analyse marketing complète.\n\nRéponds UNIQUEMENT en JSON valide, sans texte avant ni après, sans markdown :\n{\"evaluation_globale\":8,\"clarte_score\":8,\"impact_marketing_score\":7,\"capacite_prospects_score\":8,\"points_forts\":[\"point 1\",\"point 2\"],\"points_a_ameliorer\":[\"amélioration 1\",\"amélioration 2\"],\"analyse_marketing\":\"analyse en 2-3 phrases\",\"version_amelioree\":\"version améliorée complète du post avec question finale\"}";
const FINAL = "Tu es un expert en copywriting LinkedIn et conversion B2B. Tu réponds UNIQUEMENT en JSON valide, sans aucun texte autour, sans backticks, sans markdown. Le champ post_final doit TOUJOURS contenir une question avec ? et avoir entre 180 et 280 mots.\n\nVoici l'analyse marketing d'un post LinkedIn :\n@@ANALYSE@@\n\nOptimise le post pour maximiser l'engagement et la conversion.\n\nExigences strictes pour post_final :\n- 180 à 280 mots\n- Paragraphes courts (2-3 lignes)\n- Chiffres autorisés : @@CHIFFRES@@ N'invente aucun autre chiffre, client ou résultat.\n- Se termine OBLIGATOIREMENT par une question avec ?\n- Ton direct et professionnel\n- 3 à 5 emojis bien placés\n\nRéponds UNIQUEMENT en JSON valide, sans texte avant ni après, sans markdown :\n{\"status_final\":\"OPTIMISE\",\"quality_score\":9,\"hook\":\"accroche seule en 1 ligne\",\"call_to_action\":\"question finale seule\",\"post_final\":\"texte complet du post optimisé\",\"ameliorations_appliquees\":[\"amélioration 1\",\"amélioration 2\",\"amélioration 3\"],\"resume_optimisation\":\"résumé en 1 phrase\"}";

const LABEL = /^[ \t]*(SUJET|SERVICES|CIBLE|CHIFFRES)[ \t]*:[ \t]*(.*)$/i;

const HELP = [
  'Cet agent écrit un post LinkedIn en français, le relit et l\'améliore.',
  '',
  'Envoyez votre demande ainsi :',
  'SUJET : le sujet du post',
  'SERVICES : ce que vous proposez',
  'CIBLE : qui doit le lire (facultatif)',
  'CHIFFRES : de vrais chiffres à utiliser (facultatif)',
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

// The template's final check, unchanged: fields, length, question, score.
export function verify(o) {
  if (!o) return 'La réponse n\'est pas un JSON valide';
  const missing = ['status_final', 'hook', 'call_to_action', 'post_final', 'resume_optimisation'].filter((k) => !o[k]);
  if (o.quality_score === undefined || o.quality_score === null) missing.push('quality_score');
  if (!Array.isArray(o.ameliorations_appliquees)) missing.push('ameliorations_appliquees');
  if (missing.length) return 'Champs manquants : ' + missing.join(', ');
  const post = String(o.post_final).trim();
  const words = post.split(/\s+/).filter(Boolean).length;
  if (words < 80) return 'Post trop court : ' + words + ' mots (minimum 80)';
  if (!post.includes('?')) return 'Pas de question finale avec ?';
  if (!(Number(o.quality_score) >= 7)) return 'Score trop faible : ' + o.quality_score + '/10';
  return '';
}

export async function handleMessage(input, providerConfig) {
  const p = parseInput(input);
  if (!p.SUJET || !p.SERVICES) return HELP;
  const v = { ...p, CIBLE: p.CIBLE || 'un dirigeant d\'entreprise', CHIFFRES: p.CHIFFRES || 'aucun.' };
  const model = getModelClient(providerConfig);
  const post = String(await model.complete(fill(WRITE, v)) || '').trim();
  if (!post) return 'Le modèle n\'a pas renvoyé de post. Veuillez réessayer.';
  const audit = String(await model.complete(fill(CHECK, { ...v, POST: post })) || '');
  const analyse = String(await model.complete(fill(MARKETING, { ...v, POST: post, AUDIT: audit })) || '');
  const prompt = fill(FINAL, { ...v, ANALYSE: analyse });
  let r = parseJson(await model.complete(prompt));
  let problem = verify(r);
  if (problem) {
    const again = parseJson(await model.complete(prompt + '\n\nTa dernière réponse a été refusée : ' + problem + '. Corrige et renvoie le JSON complet.'));
    if (again && again.post_final) { r = again; problem = verify(again); }
  }
  const text = r && r.post_final ? String(r.post_final).trim() : '';
  if (!text) return ['PREMIÈRE VERSION (la relecture n\'a pas abouti)', post].join('\n');
  const out = ['POST', text];
  if (Array.isArray(r.ameliorations_appliquees) && r.ameliorations_appliquees.length) out.push('', 'CE QUI A ÉTÉ AMÉLIORÉ', ...r.ameliorations_appliquees.map((x) => '- ' + x));
  out.push('', problem ? 'À corriger avant de publier : ' + problem : 'Contrôle final réussi. Relisez le post avant de le publier.');
  return out.join('\n');
}
