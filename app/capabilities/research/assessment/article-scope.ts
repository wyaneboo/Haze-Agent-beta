import { publicEpisode } from '../policy.js';
import {
  invalidComparisonConstraints,
  normaliseOptimisationIntent,
  targetPattern,
} from './constraints.js';
import { historicalPeriod, researchGeography } from './materials.js';

const counts = new Map([
  ['mortality', 'deaths'],
  ['public_health', 'hospital admissions'],
  ['productivity', '(?:workdays lost|lost workdays)'],
]);

/** Only offer a pair for the count the paper can actually describe. The
 * broader research category also includes other exposures and endpoints.
 * Consume one public place and period; any extra qualifier stays visible
 * to the final, anchored comparison. */
export function articlePairScope(question: string, category: string): boolean {
  const count = counts.get(category);
  if (!count || invalidComparisonConstraints(question)) return false;
  const text = normaliseOptimisationIntent(question.normalize('NFKC'))
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      / verify the historical episode and assess feasible interventions\.$/,
      '',
    )
    .replace(/[?.]$/, '')
    .replace(new RegExp(' by ' + targetPattern.source + '$', 'i'), '');
  const { period } = publicEpisode(text);
  const geography = researchGeography(text);
  if (!geography || !period || !historicalPeriod(text)) return false;

  const outcome = text
    .replace(
      new RegExp('\\b(?:(?:in|for) )?' + geography.name + '\\b', 'i'),
      ' ',
    )
    .replace(new RegExp('\\b(?:(?:in|during) )?' + period + '\\b', 'i'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:please )?(?:research|investigate|compare) /, '')
    .replace(
      /^(?:how to|how (?:could|can|would)(?: we)?|what (?:actions|measures|interventions) could) /,
      '',
    )
    .replace(
      /^(?:have )?(?:reduced?|lower|cut|prevent|avoid|(?:compare )?reduction (?:in|for)) /,
      '',
    )
    .replace(/^(?:the )?(?:number of )?/, '');
  return new RegExp(
    '^(?:haze(?:[- ]related)? ' +
      count +
      '|' +
      count +
      ' (?:attributable to|due to|from|to) haze)$',
  ).test(outcome);
}
