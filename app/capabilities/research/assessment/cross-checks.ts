import { matchedEpisode } from './hypotheses.js';
import type { original } from './materials.js';
import { readingPrompts } from './reading-prompts.js';

type Document = NonNullable<ReturnType<typeof original>>;
export type ReadingCheck = {
  sourceId: string;
  locator: string;
  flags: string[];
};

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
  const checks: { check: ReadingCheck; priority: number }[] = [];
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
    let priority = 0;
    for (const sentence of doc.excerpt.text.split(/[!?\n;]|\.(?!\d)/u)) {
      if (!phrase.test(sentence) || !matchedEpisode(question, sentence))
        continue;
      for (const [pattern, prompt, rank] of readingPrompts) {
        if (!pattern.test(sentence)) continue;
        flags.add(prompt);
        priority = Math.max(priority, rank);
      }
    }
    if (!flags.size) continue;
    hashes.add(doc.raw_sha256);
    urls.add(canonicalUrl(doc));
    // Keep source order and the earliest evidence on ties. A later warning
    // can displace only the last paper with the lowest priority.
    if (checks.length === 3) {
      const ranks = checks.map((item) => item.priority);
      const lowest = Math.min(...ranks);
      if (priority <= lowest) continue;
      checks.splice(ranks.lastIndexOf(lowest), 1);
    }
    checks.push({
      priority,
      check: { sourceId, locator: doc.excerpt.locator, flags: [...flags] },
    });
  }
  return checks.map((item) => item.check);
}
