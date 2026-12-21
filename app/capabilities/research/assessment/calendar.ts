import { forecastCommand, malaysiaDate } from '../policy.js';
import {
  constraintClarification,
  invalidComparisonConstraints,
  moneyPattern,
} from './constraints.js';
import { historicalPeriod } from './materials.js';

/** Apply the research clock to the requested episode only. A paper may mention
 * several periods, including projections that must be screened separately. */
export function historicalScopeGap(question: string, now: number) {
  if (invalidComparisonConstraints(question)) return constraintClarification;
  const text = question.normalize('NFKC').replace(moneyPattern, ' ');
  const today = malaysiaDate(now);
  const period = historicalPeriod(text);
  const unfinished = period
    ? period.end >= today
    : text
        .match(/\b(?:19|20)\d{2}\b/g)
        ?.some((year) => year >= today.slice(0, 4));
  if (
    unfinished ||
    forecastCommand(text) ||
    /\b(?:future|tomorrow|(?:this|next|coming|upcoming)\s+(?:week|month|year|season)|today|and (?:forecast|predict|project))\b/i.test(
      text,
    )
  )
    return (
      'Choose a completed historical period ending before ' +
      today +
      ' in Malaysia. Forecasting requires historical validation and separate checks against later observations. Send another @task with a past year, month and year, or exact date (YYYY-MM-DD).'
    );
}
