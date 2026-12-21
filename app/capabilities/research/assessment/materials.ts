import { z } from 'zod';
import type { Artifact } from '../../../contracts/artifacts.js';
import { webSearchCaptureSchema } from '../../../contracts/web-search.js';
import { contractHash } from '../../../contracts/json.js';
import { publicationArchiveSchema } from '../../../contracts/research-preview.js';
import { evidencePeriodSchema } from '../../damage-evidence/contracts.js';
import { publicEpisode } from '../policy.js';
import { moneyPattern } from './constraints.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';

/** JATS separates title, abstract and original paragraphs. A date in a
 * different section cannot establish the scope of a mechanism or episode. */
export function originalPassages(source: { source_url: string }, text: string) {
  return europePmcId(source.source_url) ? text.split('\n') : [text];
}

const districts = [
  { district: 'Klang', state: 'Selangor' },
  { district: 'Kuching', state: 'Sarawak' },
  { district: 'Kota Kinabalu', state: 'Sabah' },
  { district: 'Johor Bahru', state: 'Johor' },
];

/** Resolve the same public geography for retained rows and new requests. */
export function researchGeography(question: string) {
  const { place } = publicEpisode(question);
  if (place)
    return { name: place, level: place === 'Selangor' ? 'state' : 'place' };
  for (const { district, state } of districts) {
    const remaining = question.replace(
      new RegExp('\\b' + district + '\\b', 'i'),
      '',
    );
    if (remaining !== question && publicEpisode(remaining).place === state)
      return { name: district, state, level: 'district' };
  }
  if (
    /\bMalaysian?\b/i.test(question) &&
    !/\b(?:district|city|state|province|region|station|valley|town)\b|,\s*Malaysia\b/i.test(
      question,
    ) &&
    !question
      .split(/,|\b(?:and|or|in)\b/i)
      .some((part) => publicEpisode(part).place)
  )
    return { name: 'Malaysia', level: 'country' };
}

const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const monthName =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;
const yearNumber = /\b(?:19|20)\d\d\b/g;

function contiguous(text: string, matches: RegExpExecArray[]) {
  const [first, last] = matches;
  if (!first || !last) return true;
  const between = text.slice(first.index + first[0].length, last.index);
  return (
    matches.length === 2 && /^\s*(?:to|through|until|[-–—])\s*$/i.test(between)
  );
}

export function historicalPeriod(text: string) {
  text = text.normalize('NFKC').replace(moneyPattern, ' ');
  const dates = [...text.matchAll(/\b(?:19|20)\d\d-\d\d-\d\d\b/g)];
  const named = [...text.matchAll(monthName)];
  const years = text.match(yearNumber);
  if (dates.length) {
    if (
      named.length ||
      dates.length !== years?.length ||
      !contiguous(text, dates)
    )
      return;
    return evidencePeriodSchema.safeParse({
      start: dates[0]![0],
      end: dates.at(-1)![0],
    }).data;
  }
  if (years?.length !== 1) return;
  const year = years[0];
  if (!contiguous(text, named)) return;
  // Never widen an unsupported day-level request to a whole month.
  for (const match of named) {
    if (
      /\b\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?\s*$/i.test(
        text.slice(0, match.index),
      ) ||
      /^\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(
        text.slice(match.index + match[0].length),
      )
    )
      return;
  }
  const values = named.map(
    (m) => months.indexOf(m[0].slice(0, 3).toLowerCase()) + 1,
  );
  const numeric = text.match(/\b(?:19|20)\d\d-(\d\d)\b/)?.[1];
  if (numeric && named.length) return;
  if (numeric) values.push(Number(numeric));
  if (values.some((m) => m < 1 || m > 12)) return;
  const first = values[0] ?? 1;
  const last = values.at(-1) ?? 12;
  if (first > last) return;
  return {
    start: year + '-' + String(first).padStart(2, '0') + '-01',
    end: new Date(Date.UTC(Number(year), last, 0)).toISOString().slice(0, 10),
  };
}

/** Remove only the calendar tokens already checked by historicalPeriod. */
export function withoutHistoricalPeriod(text: string) {
  return text
    .replace(/\b(?:19|20)\d\d(?:-\d\d(?:-\d\d)?)?\b/g, ' ')
    .replace(monthName, ' ');
}

export function searchLeads(a: Artifact) {
  if (
    a.kind !== 'websearch.capture' ||
    a.evidence_origin === 'synthetic_fixture' ||
    contractHash(a.content) !== a.sha256
  )
    return [];
  const search = webSearchCaptureSchema.safeParse(a.content);
  if (
    !search.success ||
    search.data.mode !== 'live' ||
    search.data.evidence_origin !== 'external_source'
  )
    return [];
  return search.data.results;
}

const observation = z.object({
  input: z.string(),
  unit: z.string(),
  value: z.number().finite(),
  period: evidencePeriodSchema,
  geography: z.object({ name: z.string(), level: z.string() }),
  source_locator: z.string().min(1),
});
const capture = z.object({
  schema_version: z.literal('haze.damage.evidence.capture.v1'),
  evidence_origin: z.literal('external_source'),
  raw_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  source_url: z.url(),
  source_version: z
    .object({ pmc_archive: publicationArchiveSchema.optional() })
    .optional(),
  source_id: z.string(),
  parser_version: z.string().min(1),
  retrieved_at: z.string(),
  document_published_at: z.string().nullable(),
  stage: z.enum(['validated', 'acquired']),
  normalized_values: z.array(observation),
  excerpt: z.object({ text: z.string(), locator: z.string() }).nullable(),
});
export function original(a: Artifact) {
  if (
    a.kind !== 'damage.evidence.capture' ||
    a.evidence_origin !== 'external_source' ||
    contractHash(a.content) !== a.sha256
  )
    return;
  return z
    .union([capture, z.object({ capture }).transform((v) => v.capture)])
    .safeParse(a.content).data;
}
