import {
  categories,
  type Settings,
  type Category,
} from '../../contracts/research.js';
export {
  categories,
  settingsSchema,
  categorySchema,
  type Settings,
  type Category,
} from '../../contracts/research.js';
import { TaskError } from '../../contracts/tasks.js';
import { phaseoutQuestion } from './assessment/ambient-report.js';
import {
  actionRequest,
  moneyPattern,
  normaliseOptimisationIntent,
} from './assessment/constraints.js';
import {
  EVIDENCE_RESEARCH_TOOL_IDS,
  isSourceRestricted,
} from '../../contracts/evidence-tools.js';
export { isSourceRestricted };

export type Activity = keyof Settings['cadence'];
export type Spend = Record<keyof Settings['daily'], number>;
export const defaults: Settings = {
  categories: categories.map((id, i) => ({
    id,
    weight: [35, 25, 20, 12, 8][i]!,
    enabled: true,
  })),
  cadence: {
    news: { min: 2, normal: 10, max: 60 },
    literature: { min: 30, normal: 360, max: 1440 },
    discovery: { min: 15, normal: 120, max: 720 },
    reassessment: { min: 30, normal: 1440, max: 4320 },
  },
  adaptive: true,
  concurrency: 2,
  iterations: 10,
  objectionMinutes: 120,
  objectionRounds: 5,
  idleMinutes: 30,
  target: 10,
  tolerance: 10,
  cases: 100,
  auto_reassess: true,
  investigate_uncertainty: true,
  retain_leaders: true,
  daily: { model_calls: null, tool_calls: null, searches: null },
};
export function allocation(settings: Settings) {
  const total = settings.categories.reduce(
    (sum, row) => sum + (row.enabled ? row.weight : 0),
    0,
  );
  return Object.fromEntries(
    settings.categories.map((r) => [
      r.id,
      r.enabled && total ? (r.weight * 100) / total : 0,
    ]),
  ) as Record<Category, number>;
}
export const iso = (now: number) => new Date(now).toISOString();
// Malaysia observes UTC+08 year-round. Use an absolute date for the next local midnight.
const localOffset = 28_800_000;
export const malaysiaDate = (now: number) =>
  iso(now + localOffset).slice(0, 10);
export function accountingDay(now: number) {
  const start =
    Math.floor((now + localOffset) / 86_400_000) * 86_400_000 - localOffset;
  return { start: iso(start), reset_at: iso(start + 86_400_000) };
}
export function interval(
  settings: Settings,
  activity: Activity,
  unchanged: number,
  changed: boolean,
) {
  const { min, normal, max } = settings.cadence[activity];
  const factor = !settings.adaptive
    ? 1
    : changed
      ? 0.5
      : 2 ** Math.min(unchanged, 8);
  return Math.min(max, Math.max(min, normal * factor)) * 60000;
}
const outcomes: Record<Category, RegExp> = {
  mortality: /\b(?:deaths?|fatalit(?:y|ies)|mortality|lives)\b/i,
  public_health:
    /\b(?:health|asthma|morbidity|admissions?|hospitali[sz]ations?|illness(?:es)?|years? lived with disability)\b/i,
  financial_losses:
    /\b(?:income|wages?|earnings|financial|economic|monetary|GDP)\b/i,
  social_welfare: /\b(?:welfare|quality of life|well[ -]?being)\b/i,
  productivity:
    /\b(?:work[ -]?days?|sick[ -]leave days?|absenteeism|productivity|working hours?)\b/i,
};

// A physical outcome named as the basis of a valuation is one comparison.
// Another requested result outside that clause still needs clarification.
function valuationTopic(question: string) {
  const match =
    /\b(financial|(?:social )?welfare) loss(?:es)? (?:from|due to|attributable to|of) (?:haze(?:[ -]related)? )?(hospital admissions?|illness cases?|asthma cases?|(?:premature )?deaths?|mortality|(?:lost )?work[ -]?days?)\b/i.exec(
      question,
    );
  if (!match) return;
  const rest = question.replace(match[0], '');
  if (categories.some((category) => outcomes[category].test(rest))) return;
  const financial = match[1]!.toLowerCase() === 'financial';
  return {
    category: financial
      ? ('financial_losses' as const)
      : ('social_welfare' as const),
    topic:
      (financial ? 'financial losses' : 'social welfare losses') +
      ' from haze ' +
      match[2]!.toLowerCase(),
  };
}

export function categoriesFor(question: string): Category[] {
  const comparison = question.replace(
    /\bwithout (?:reducing|cutting|changing) working hours?\b/gi,
    '',
  );
  const matches = categories.filter((category) =>
    outcomes[category].test(comparison),
  );
  const valuation = valuationTopic(comparison);
  if (valuation) return [valuation.category];
  // Costs and currencies can describe a budget on another outcome.
  if (!matches.length && /\b(?:costs?|MYR)\b/i.test(question))
    return ['financial_losses'];
  return matches;
}

export function categoryFor(question: string) {
  const matches = categoriesFor(question);
  return matches.length === 1 ? matches[0] : undefined;
}

export function clarifyOutcome(matches: Category[]) {
  return (
    'Please choose one outcome for this comparison (' +
    matches.map((c) => topics[c]).join(' or ') +
    '). Send a separate @task for each outcome so overlapping losses stay separate.'
  );
}
export function isResearchQuestion(question: string) {
  if (isSourceRestricted(question)) return false;
  const intent = command(question);
  if (/^compare\b/i.test(intent) && phaseoutQuestion(question, 'mortality'))
    return true;
  if (
    !/\b(?:haze|smog|PM2\.?5|particulate matter|air pollution|wildfire smoke)\b/i.test(
      question,
    ) ||
    !categoriesFor(question).length
  )
    return false;
  if (forecastCommand(question)) return true;
  return (
    (actionRequest.test(intent) ||
      /^(?:how (?:can|could|would|might|many|much)|what|could|would|can|estimate|calculate|assess|quantify|research|investigate|compare|find|search|reduce|prevent|mitigate)\b/i.test(
        intent,
      )) &&
    /\b(?:reduc\w*|avoid\w*|prevent\w*|mitigat\w*|interventions?|damage|loss(?:es)?|lost|attributable|research|investigate|search|estimate|quantify|calculate|fewer|cut|lower)\b/i.test(
      question,
    )
  );
}

function command(question: string) {
  const request = question
    .trim()
    .replace(/^(?:(?:could|can|would) you\s+)?(?:please\s+)?/i, '');
  return /^(?:choose|maximi[sz]e)\b/i.test(request)
    ? normaliseOptimisationIntent(request)
    : request;
}

export function forecastCommand(question: string) {
  return /^(?:forecast|predict|project|(?:how many|how much|what)\b[^?!.]*\bwill)\b/i.test(
    command(question),
  );
}

/** A topic match alone never grants a search. Only a direct research instruction
 * or a tracked, dated historical intervention comparison opts into this workflow. */
export function authorisesResearch(question: string) {
  const intent = command(question);
  if (isSourceRestricted(question)) return false;
  if (/^compare\b/i.test(intent) && phaseoutQuestion(question, 'mortality'))
    return true;
  if (
    /^(?:research|investigate|search (?:the )?(?:web|internet|online))\b/i.test(
      intent,
    ) ||
    /\b(?:using|use|consult|search|with) (?:the |public )?(?:web|internet|online|external)\b/i.test(
      intent,
    )
  )
    return true;
  return (
    (actionRequest.test(intent) ||
      /^(?:how (?:could|would|can|might)|would|could|can|compare)\b/i.test(
        intent,
      )) &&
    /\b(?:19|20)\d{2}\b/.test(
      intent.normalize('NFKC').replace(moneyPattern, ' '),
    ) &&
    /\b(?:reduc\w*|prevent\w*|avoid\w*|mitigat\w*|fewer|cut|lower)\b/i.test(
      intent,
    ) &&
    !/\b(?:my|our|private|confidential|attached|uploaded|existing|provided|local files?)\b/i.test(
      intent,
    )
  );
}
export const topics: Record<Category, string> = {
  mortality: 'deaths attributable to haze',
  public_health: 'haze-related hospital admissions',
  financial_losses: 'income losses attributable to haze',
  social_welfare: 'social welfare losses attributable to haze',
  productivity: 'workdays lost to haze',
};
/** The capability implicitly enables the full evidence tool set. A partial grant cannot authorise it. */
export function hasResearchPermission(objective: {
  question: string;
  grants: readonly string[];
}) {
  return (
    EVIDENCE_RESEARCH_TOOL_IDS.every((id) => objective.grants.includes(id)) &&
    !isSourceRestricted(objective.question)
  );
}

/** Only recognised geography and calendar tokens may flow from free text into a query. */
export function publicEpisode(question: string) {
  const places = question.match(
    /\b(?:Klang|Kuala Lumpur|Ipoh|Penang|Selangor|George Town|Kuching|Johor Bahru|Kota Kinabalu|Shah Alam|Putrajaya|Melaka|Johor|Kedah|Kelantan|Negeri Sembilan|Pahang|Perak|Perlis|Sabah|Sarawak|Terengganu|Labuan)\b/gi,
  );
  const periods = question
    .normalize('NFKC')
    .replace(moneyPattern, ' ')
    .match(
      /\b(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+)?(?:19|20)\d\d\b/gi,
    );
  const unique = (tokens: string[] | null) => {
    const values = new Set(
      tokens?.map((s) => s.toLowerCase().replace(/\s+/g, ' ')),
    );
    if (values.size === 1)
      return [...values][0]!.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  };
  // Absence of a unique locality can also mean several places were named.
  // Only an explicit country reference without local qualifiers can initiate
  // a national investigation. Keep it separate from the locality selector.
  const national =
    !places &&
    /\bmalaysian?\b/i.test(question) &&
    !/\b(?:district|city|state|province|region|station|valley|town)s?\b|,\s*Malaysia\b/i.test(
      question,
    );
  return { place: unique(places), period: unique(periods), national };
}

/** Select a public outcome phrase without forwarding instructions, prices or
 * private details from a question or a discovery result. */
export function publicTopic(question: string, category: Category) {
  const valuation = valuationTopic(question);
  let topic =
    valuation?.category === category ? valuation.topic : topics[category];
  if (
    category === 'public_health' &&
    /\bhealth (?:loss(?:es)?|costs?|damage|valuation)\b/i.test(question)
  )
    topic = 'health losses from haze';
  if (
    category === 'public_health' &&
    /\byears? lived with disability\b/i.test(question)
  )
    topic = 'years lived with disability attributable to haze';
  if (category === 'public_health' && /\basthma\b/i.test(question)) {
    const adults = /\badults?\b/i.test(question);
    const children = /\b(?:child|children)\b/i.test(question);
    const emergency =
      /\b(?:emergency(?: room| department)?|er) visits?\b/i.test(question);
    const group = adults === children ? '' : adults ? 'adult ' : 'child ';
    topic =
      group +
      (emergency ? 'asthma emergency visits' : 'asthma cases') +
      ' from haze';
  }
  if (category === 'productivity' && /\bsick[ -]leave days?\b/i.test(question))
    topic = 'sick leave days attributable to haze';
  if (
    /\b(?:(?:all[ -]sources?|ambient) PM\s*2\.?5|PM\s*2\.?5 (?:from )?all[ -]sources?)\b/i.test(
      question,
    )
  )
    topic = topic.replace('haze', 'ambient PM2.5');
  else if (!/\bhaze\b/i.test(question)) {
    if (/\bPM\s*2\.?5\b/i.test(question))
      topic = topic.replace('haze', 'PM2.5');
    else if (/\bair pollution\b/i.test(question))
      topic = topic.replace('haze', 'air pollution');
    else if (/\bwildfire smoke\b/i.test(question))
      topic = topic.replace('haze', 'wildfire smoke');
  }
  return topic;
}

export function publicResearchQuery(question: string, category: Category) {
  const { place, period } = publicEpisode(question);
  const topic = publicTopic(question, category);
  const intervention = phaseoutQuestion(question, category)
    ? 'global fossil fuel phaseout'
    : 'interventions';
  return ['Malaysia', place, period, topic, intervention]
    .filter(Boolean)
    .join(' ');
}
export function conflict(message: string): never {
  throw new TaskError(409, 'research_conflict', message);
}
export function invalid(message: string): never {
  throw new TaskError(400, 'invalid_research_request', message);
}
export function missing(): never {
  throw new TaskError(
    404,
    'research_not_found',
    'Research record or route not found in this workspace and execution mode.',
  );
}
