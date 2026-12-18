import { malaysia2015Question } from './assessment/peatland.js';
import { publicResearchQuery, type Category } from './policy.js';
import type { Objective } from './repository.js';

// A directory opts a registered publication into the corresponding live
// categories. Its assumptions stay separate from the broad haze topic and
// from studies with a different reference exposure or population.
export const localQuestions: readonly {
  directory: string;
  category: Category;
  question: string;
  intervention: string;
  outcome: string;
  pmcid?: string;
}[] = [
  {
    directory: 'HAZE_MY_2015_DIRECTORY',
    category: 'public_health',
    question: malaysia2015Question,
    intervention: 'peatland restoration',
    outcome: 'monetary health losses from haze in 2015 USD',
    pmcid: 'PMC8639972',
  },
  {
    directory: 'HAZE_BMJ_2019_DIRECTORY',
    category: 'mortality',
    intervention: 'global fossil fuel phaseout',
    outcome: 'deaths from ambient PM2.5',
    pmcid: 'PMC10686100',
    question:
      'Compare deaths from ambient PM2.5 in Malaysia in 2019 under a global fossil fuel phaseout.',
  },
  ...(
    [
      ['mortality', 'deaths'],
      ['productivity', 'sick leave days'],
      ['public_health', 'adult asthma emergency visits'],
      ['public_health', 'child asthma emergency visits'],
      ['public_health', 'years lived with disability'],
    ] as const
  ).map(([category, outcome]) => ({
    directory: 'HAZE_CREA_2019_DIRECTORY',
    category,
    intervention: 'air quality guidelines',
    outcome: outcome + ' from ambient PM2.5',
    question:
      'How could Malaysia have reduced ' +
      outcome +
      ' from ambient PM2.5 in 2019?',
  })),
];

type Publication = (typeof localQuestions)[number];

// A review question arising from the matched 2015 archive comparison.
// Never copy a local file, national valuation or claim of approval into a hint.
export const emissionsFollowUp =
  'Check why the FINNpeatSM files and the paper differ on regional PM2.5. Verify dates, gridding and preprocessing for 10.5285/fdae44ed-8b22-4935-b889-b4b271138385. This cannot establish a Malaysian health effect.';

export function reviewScope(scope: { question: string; category: string }) {
  return localQuestions.find(
    (r) =>
      r.category === scope.category && reviewQuestion(r) === scope.question,
  );
}

// A subject mention only prioritises a paper for reading. Counts or paired
// effects still need their own registered extraction and scientific review.
export function mentionsOutcome(r: Publication, text: string) {
  if (r.directory === 'HAZE_MY_2015_DIRECTORY')
    return (
      /\b(?:health|DALYs?)\b/i.test(text) &&
      /\b(?:costs?|losses|valuation|USD|economic)\b/i.test(text) &&
      /\b(?:haze|fires?|smoke)\b/i.test(text)
    );
  if (
    !/\b(?:all[ -]sources?|ambient) (?:PM\s*2\.?5|fine particulate matter)\b/i.test(
      text,
    ) ||
    /\b(?:haze|wildfires?|smoke)\b/i.test(text)
  )
    return false;
  if (r.category === 'mortality') return /\b(?:deaths|mortality)\b/i.test(text);
  if (r.category === 'productivity') return /\bsick[ -]leave\b/i.test(text);
  if (r.outcome.startsWith('years'))
    return /\b(?:years lived with disability|YLDs?)\b/i.test(text);
  return (
    /\basthma\b/i.test(text) &&
    /\b(?:emergency|ER)\b/i.test(text) &&
    (r.outcome.startsWith('adult')
      ? /\badults?\b/i
      : /\b(?:child|children|pediatric)\b/i
    ).test(text)
  );
}
export function reviewQuestion(publication: Publication) {
  return (
    'Check independent evidence on uncertainty and feasibility for ' +
    publication.intervention +
    '. ' +
    publication.question
  );
}
export function publicationFor(o: Objective) {
  return localQuestions.find(
    (r) =>
      r.category === o.category &&
      (o.literatureFor ? reviewQuestion(r) : r.question) === o.question,
  );
}

// Only the exact registered question selects a public literature query.
// Rebuild every term from a fixed publication, never from reviewer notes.
export function publicationSearch(o: Objective) {
  const r = o.literatureFor && publicationFor(o);
  if (!r) return;
  return publicationReviewQuery(r);
}

export function publicationReviewQuery(r: Publication) {
  const base = publicResearchQuery(r.question, r.category);
  const focus = base.endsWith(r.intervention)
    ? base
    : base + ' ' + r.intervention;
  return focus + ' uncertainty sensitivity analysis';
}
