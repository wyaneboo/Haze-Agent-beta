import type { ReportedQuantity } from '../../../contracts/research-preview.js';
import {
  historicalPeriod,
  type original,
  researchGeography,
} from './materials.js';
import type { AssessmentInput } from './evidence.js';
import { knownIntervention } from './hypotheses.js';
import { reviewScope } from '../publications.js';

type Claim = Pick<
  ReportedQuantity,
  | 'measure'
  | 'scenario'
  | 'value'
  | 'interval'
  | 'citation'
  | 'intervention'
  | 'excess'
>;
type Scope = Pick<AssessmentInput, 'question' | 'category'>;
const integer = String.raw`(?:(?:[1-9]\d{0,2}(?:,\d{3}){1,4})|[1-9]\d{0,11}|0)`;
const numberOf = (s: string) => Number(s.replaceAll(',', ''));
const arm = new RegExp(
  '^(' +
    integer +
    ') haze(?:-related)? (deaths|hospital admissions|lost workdays)' +
    '(?: \\(95% CI[:,]? (' +
    integer +
    ') *(?:[–-]|to) *(' +
    integer +
    ')\\))?' +
    ' (under usual management|under usual care|under business as usual|at baseline|with [a-z][a-z0-9 -]{1,58})$',
  'i',
);
const unit = {
  mortality: ['deaths', 'deaths'],
  public_health: ['hospital admissions', 'hospital_admissions'],
  productivity: ['lost workdays', 'lost_workdays'],
} as const;

/** Parse full clauses only. An interval belongs to its own arm. A range of
 * differences cannot be recovered by subtracting the marginal bounds. */
function comparison(
  sentence: string,
  place: string,
  category: string,
): Claim[] {
  const outcome = unit[category as keyof typeof unit];
  const lead =
    /^In ([a-z ]{2,30}) in ((?:(?:January|February|March|April|May|June|July|August|September|October|November|December) )?(?:19|20)\d\d), (?:we|researchers|the study|the authors) (?:estimated|reported) (.{1,390})$/i.exec(
      sentence,
    );
  if (
    !outcome ||
    !lead ||
    lead[1]!.toLowerCase() !== place.toLowerCase() ||
    !historicalPeriod(lead[2]!) ||
    !/\bhaze\b/i.test(lead[3]!)
  )
    return [];
  const clauses = lead[3]!.split(/ (?:and|versus|compared (?:to|with)) /i);
  if (clauses.length > 2) return [];
  const result: Claim[] = [];
  for (const clause of clauses) {
    const match = arm.exec(clause);
    if (!match || match[2]!.toLowerCase() !== outcome[0]) return [];
    const value = numberOf(match[1]!);
    const interval = match[3]
      ? {
          level: 95 as const,
          lower: numberOf(match[3]),
          upper: numberOf(match[4]!),
        }
      : undefined;
    if (interval && (interval.lower > value || interval.upper < value))
      return [];
    const intervention = /^with (.*)/i.exec(match[5]!)?.[1];
    if (intervention && !knownIntervention(intervention)) return [];
    result.push({
      measure: outcome[1],
      scenario: intervention ? 'intervention' : 'usual',
      value,
      ...(intervention ? { intervention } : {}),
      ...(interval ? { interval } : {}),
    });
  }
  if (
    result[0]?.scenario !== 'usual' ||
    (result[1] && result[1].scenario !== 'intervention')
  )
    return [];
  return result;
}

// A paper may cite an earlier estimate for one country, then make a
// comparison with another year in the same sentence. Bind only the first
// attributed number. Never interpret an 'excess' as deaths prevented.
const excess = new RegExp(
  '^The ((?:19|20)\\d\\d) (?:Southeast Asian |Malaysian )?haze (?:event|episode) (?:was |had (?:particularly )?serious health impacts, with smoke exposure during the episode )estimated to have resulted in an excess of (' +
    integer +
    ') deaths in Malaysia (\\[\\d{1,4}\\])(?:$|, (?:substantially )?(?:higher|lower) than )',
  'i',
);
function national(sentence: string, category: string) {
  if (
    /\b(?:projected|forecast|future|not|could|would|hypothetical|incorrectly)\b/i.test(
      sentence,
    )
  )
    return;
  if (category === 'mortality') {
    const cited = excess.exec(sentence);
    if (cited)
      return {
        year: Number(cited[1]),
        claim: {
          measure: 'deaths',
          scenario: 'unspecified',
          excess: true,
          citation: cited[3]!,
          value: numberOf(cited[2]!),
        } as const,
      };
  }
  if (category !== 'financial_losses') return;
  const start =
    /^The ((?:19|20)\d\d) (?:fires|haze) caused (?:the largest )?economic losses associated with health impacts\b/i.exec(
      sentence,
    );
  if (!start || !historicalPeriod(sentence)) return;
  const local = [
    ...sentence.matchAll(
      /\bUS\$(\d{1,4}(?:\.\d{1,6})?) (million|billion) (?:losses )?for Malaysia(?=$|, US\$| and US\$)/gi,
    ),
  ];
  if (
    local.length !== 1 ||
    /\bMalaysia\b/gi.test(sentence.slice(0, local[0]!.index))
  )
    return;
  const [, amount, scale] = local[0]!;
  const value = Math.round(
    Number(amount) * (scale!.toLowerCase() === 'million' ? 1e6 : 1e9),
  );
  return {
    year: Number(start[1]),
    claim: {
      measure: 'valued_health_loss_usd',
      scenario: 'unspecified',
      value,
    } as const,
  };
}

/** Discovery aids only. Read from the retained excerpt, never search results
 * or generated summaries. Keep locators relative to the frozen text. */
export function reportedQuantities(
  scope: Scope,
  sourceId: string,
  doc: NonNullable<ReturnType<typeof original>>,
  capacity = 12,
) {
  const items: ReportedQuantity[] = [];
  // The v1 clause grammar recognises haze-specific outcomes. A haze-only
  // study cannot supply the outcome of an all-source ambient comparison.
  const review = reviewScope(scope);
  if (review?.outcome.includes('ambient PM2.5')) return items;
  const place = researchGeography(scope.question)?.name;
  if (!place || !doc.excerpt) return items;
  const requested = historicalPeriod(scope.question);
  if (!requested && /\b(?:19|20)\d\d\b/.test(scope.question)) return items;
  const sentences = doc.excerpt.text.split(/(?<=[.!?])\s+|\n+/);
  for (const [index, raw] of sentences.entries()) {
    if (items.length >= capacity) break;
    if (raw.length > 600 || !raw.endsWith('.')) continue;
    const sentence = raw.slice(0, -1).trim();
    const valuation =
      scope.category === 'public_health' &&
      /\bhealth losses from haze\b/i.test(scope.question);
    const attributed =
      place === 'Malaysia'
        ? national(sentence, valuation ? 'financial_losses' : scope.category)
        : undefined;
    const date = historicalPeriod(
      attributed ? String(attributed.year) : sentence,
    );
    if (
      !date ||
      (requested &&
        (date.start !== requested.start || date.end !== requested.end))
    )
      continue;
    const claims = attributed
      ? [attributed.claim]
      : valuation
        ? []
        : comparison(sentence, place, scope.category);
    if (items.length + claims.length > capacity) break;
    const mentionedMonth =
      date.start.slice(5) !== '01-01' || date.end.slice(5) !== '12-31'
        ? (new Date(date.start).toLocaleString('en-US', {
            month: 'long',
            timeZone: 'UTC',
          }) as ReportedQuantity['mentionedMonth'])
        : undefined;
    for (const claim of claims)
      items.push({
        sourceId,
        locator: doc.excerpt.locator + ' · excerpt sentence ' + (index + 1),
        rawSha256: doc.raw_sha256,
        method: 'reported-quantity.v1',
        geography: place,
        year: Number(date.start.slice(0, 4)),
        state: 'needs_review',
        ...claim,
        ...(mentionedMonth ? { mentionedMonth } : {}),
      });
  }
  return items;
}
