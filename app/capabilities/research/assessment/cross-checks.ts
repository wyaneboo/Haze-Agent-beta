import { matchedEpisode } from './hypotheses.js';
import type { original } from './materials.js';

type Document = NonNullable<ReturnType<typeof original>>;
export type ReadingCheck = {
  sourceId: string;
  locator: string;
  flags: string[];
};

const prompts = [
  [
    /\b(?:no (?:significant |measurable |clear |statistically significant )?(?:benefit|difference|improvement|effect|change|reduction)|ineffective|inconclusive|uncertain|not significant|null results?)\b/i,
    'Check for a null or inconclusive result.',
  ],
  [
    /\b(?:adverse|harm(?:s|ful)?|injur(?:y|ies)|inequalit(?:y|ies)|unequal|exclusion|side effects?|unpaid)\b/i,
    'Review possible harms and unequal access.',
  ],
  [
    /\b(?:costs?|uptake|participation|adherence|feasibility|eligibility|coverage|adoption|capacity)\b/i,
    'Check delivery, uptake and costs.',
  ],
  [
    /\b(?:compared|comparisons?|versus|control group|usual management|effectiveness)\b/i,
    'Verify the comparator, population and outcome.',
  ],
] as const;

function canonicalUrl(document: Document) {
  const url = new URL(document.source_url);
  url.hash = '';
  url.search = '';
  return url.href;
}

// A co-mention is a reading prompt. It never supplies an effect, confirms
// independence, adjudicates an objection or closes an evidence gap.
export function readingChecks(
  question: string,
  lead: { mechanism: string; sourceId: string },
  documents: ReadonlyMap<string, Document>,
): ReadingCheck[] {
  const first = documents.get(lead.sourceId);
  if (!first || documents.size < 2) return [];
  const hashes = new Set([first.raw_sha256]);
  const urls = new Set([canonicalUrl(first)]);
  const checks: ReadingCheck[] = [];
  // interventionLeads limits the phrase to letters, digits, spaces and hyphens.
  const phrase = new RegExp(
    '(?<![\\p{L}\\p{N}-])' +
      lead.mechanism.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&') +
      '(?![\\p{L}\\p{N}-])',
    'iu',
  );
  for (const [sourceId, doc] of documents) {
    if (
      !doc.excerpt ||
      hashes.has(doc.raw_sha256) ||
      urls.has(canonicalUrl(doc))
    )
      continue;
    const flags = new Set<string>();
    for (const sentence of doc.excerpt.text.split(/[!?\n;]|\.(?!\d)/u)) {
      if (!phrase.test(sentence) || !matchedEpisode(question, sentence))
        continue;
      for (const [pattern, prompt] of prompts) {
        if (pattern.test(sentence)) flags.add(prompt);
      }
    }
    if (!flags.size) continue;
    hashes.add(doc.raw_sha256);
    urls.add(canonicalUrl(doc));
    checks.push({ sourceId, locator: doc.excerpt.locator, flags: [...flags] });
    if (checks.length >= 3) break;
  }
  return checks;
}
