import type { Artifact } from '../../contracts/artifacts.js';
import { original, searchLeads } from './assessment/originals.js';
import { historicalPeriod, originalPassages } from './assessment/materials.js';
import { reportedQuantities } from './assessment/readings.js';
import { malaysia2015Question } from './assessment/peatland.js';
import {
  type Category,
  categoriesFor,
  publicEpisode,
  publicTopic,
} from './policy.js';
import type { Investigation, Objective, Trigger } from './repository.js';

const focus: Partial<Record<Trigger, string>> = {
  news: 'local response reports advisories',
  literature: 'peer reviewed studies exposure response',
  discovery: 'feasibility field trials alternative interventions',
  reassessment: 'policy evaluation effectiveness costs',
  evidence: 'revised estimates original data',
};

/** Use an unresolved issue to narrow the next search without publishing its wording. */
export function searchFocus(activity: Trigger, gap?: string) {
  const terms = [focus[activity]];
  if (gap) {
    terms.push('uncertainty sensitivity analysis');
    if (/\b(?:uptake|reach|participation|adherence)\b/i.test(gap))
      terms.push('participation surveys');
    else if (/\b(?:exposure|PM2\.?5|ambient)\b/i.test(gap))
      terms.push('ambient PM2.5 exposure measurements');
    else if (/\b(?:period|episode|occurrence)\b/i.test(gap))
      terms.push('historical episode dates');
    else if (/\b(?:baseline|estimate|attribution)\b/i.test(gap))
      terms.push('attributable burden baseline estimates');
    else if (/\b(?:combination|overlap|joint)\b/i.test(gap))
      terms.push('combined interventions overlap');
  }
  return terms.filter(Boolean).join(' ');
}

export function episodeQuestion(text: string, category: Category, now: number) {
  if (
    !/\b(?:haze|smog|PM\s*2\.?5|air pollution|wildfire smoke)\b/i.test(text) ||
    !categoriesFor(text).includes(category)
  )
    return;
  const { place, period, national } = publicEpisode(text);
  if (
    (!place && !national) ||
    !period ||
    Number(period.slice(-4)) >= new Date(now).getUTCFullYear()
  )
    return;
  const topic = publicTopic(text, category);
  const ambient = topic.includes('ambient PM2.5');
  if (ambient && /\b(?:haze|fires?|wildfires?|smoke)\b/i.test(text)) return;
  const groupedAsthma = /^(?:adult|child) asthma\b/.test(topic);
  if (
    /\b(?:women|men|male|female|infants?|elderly|seniors?|aged)\b|\b(?:over|under|older than|younger than)\s+\d+/i.test(
      text,
    ) ||
    (!groupedAsthma && /\b(?:child|children)\b/i.test(text))
  )
    return;
  // A year in a title can stand for one month or a range. Never expand an
  // unsupported window into an annual comparison by dropping the qualifier.
  const window = historicalPeriod(text);
  const selected = historicalPeriod(period);
  if (
    !window ||
    window.start !== selected?.start ||
    window.end !== selected.end
  )
    return;
  const question =
    'How could ' +
    (place ?? 'Malaysia') +
    ' have reduced ' +
    topic +
    ' in ' +
    period +
    '?';
  if (national && period === '2015' && topic === 'health losses from haze')
    return malaysia2015Question;
  if (national && period === '2019' && ambient) {
    if (
      category === 'mortality' &&
      /\b(?:global|worldwide) fossil[ -]fuels? phase[ -]?out\b/i.test(text)
    )
      return 'Compare deaths from ambient PM2.5 in Malaysia in 2019 under a global fossil fuel phaseout.';
    return question;
  }
  return (
    question +
    ' Verify the historical episode and assess feasible interventions.'
  );
}

/** A lead can choose the next episode. It supplies no effect, recommendation,
 * or executable instructions. The new investigation checks originals itself. */
export function* discoveredEpisodes(
  item: Investigation,
  artifacts: readonly Artifact[],
  now: number,
): Generator<{
  question: string;
  discovery: NonNullable<Objective['discovery']>;
  rawHash: string | undefined;
}> {
  const evidence = item.assessment?.input.evidence ?? [];
  const prioritized = [...artifacts].sort(
    (a, b) =>
      Number(b.kind === 'damage.evidence.capture') -
      Number(a.kind === 'damage.evidence.capture'),
  );
  for (const source of prioritized) {
    if (
      source.evidence_origin !== 'external_source' ||
      (source.kind === 'websearch.capture' &&
        source.task_id !== item.task_id) ||
      !evidence.some(
        (ref) =>
          ref.id === source.id &&
          ref.version === source.version &&
          ref.sha256 === source.sha256,
      )
    )
      continue;
    const article = original(source);
    const document = article?.excerpt?.text;
    const leads =
      article && document
        ? originalPassages(article, document)
        : searchLeads(source).map((lead) => lead.title + ' ' + lead.snippet);
    // Multiple years may occur in one paragraph. Use only the year tied
    // explicitly to the cited mortality estimate for a follow-up question.
    if (
      article &&
      document &&
      item.assessment &&
      item.category === 'mortality'
    ) {
      const cited = reportedQuantities(
        item.assessment.input,
        source.id,
        article,
      )
        .filter((claim) => claim.excess && claim.citation)
        .map((claim) => claim.geography + ' haze deaths in ' + claim.year);
      leads.unshift(...cited);
    }
    const seen = new Set<string>();
    for (const [index, text] of leads.entries()) {
      const question = episodeQuestion(text, item.category, now);
      if (!question || seen.has(question)) continue;
      seen.add(question);
      yield {
        question,
        rawHash: document ? article?.raw_sha256 : undefined,
        discovery: {
          objective_id: item.objective_id,
          investigation_id: item.id,
          source: {
            id: source.id,
            version: source.version,
            sha256: source.sha256,
          },
          ...(document ? {} : { result_index: index }),
        },
      };
    }
  }
}

// A replay may target a later lead from a paper whose first episode
// was already queued when the child investigation was created.
export function supportsEpisode(
  item: Investigation,
  anchor: Artifact,
  now: number,
  question: string,
) {
  for (const lead of discoveredEpisodes(item, [anchor], now))
    if (lead.question === question) return true;
  return false;
}
