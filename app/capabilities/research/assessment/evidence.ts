import { contractHash } from '../../../contracts/json.js';
import type { OperationalFeasibility } from '../../../contracts/research-evidence.js';
import type { Disputes } from './review.ts';
import { exact, product } from './exact.ts';
import { unresolvedScope } from './constraints.ts';
import { renderExactDecimal as decimal } from '../../damage-reduction-planning/exact-comparison.ts';

export interface AssessmentInput {
  question: string;
  category: string;
  mode: string;
  now: number;
  deadline: number;
  targetPercent: number;
  targetRelation?: 'greater_than';
  tolerancePercent: number;
  caseCount: number;
  maxIterations: number;
  objectionMinutes?: number;
  objectionRounds?: number;
  dispute?: Disputes;
  iterationsUsed?: number;
  settingsRevision: number;
  evidenceFingerprint: string;
  articleReviewHash?: string;
  chartMethod?: 'chart-resolution.v1';
  fieldReview?: 'peatland-implementation.v1' | undefined;
  budgetMYR?: number;
  evidence?: readonly {
    id: string;
    version: number;
    sha256: string;
    locator?: string;
  }[];
}

export const digest = contractHash;

const scope = {
  geography: 'Klang',
  period: '2019-09',
  population: 'working adults',
  comparator: 'ordinary management',
  pollutant: 'all PM2.5',
  endpoint: 'lost workdays',
  unit: 'workdays',
};

export interface Study {
  id: string;
  name: string;
  category: string;
  action: string;
  owner: string;
  feasibility?: OperationalFeasibility | undefined;
  trigger: string;
  costMYR: string;
  uptake: string | null;
  effect: string;
  effectBasis: 'participant' | 'population';
  reach: string;
  minUptake: string;
  uptakeRange: string;
  dependencies: string[];
  approvals: string[];
  constraints: string[];
  adverseEffects: string[];
  population: string;
  geography: string;
  period: string;
  comparator: string;
  pollutant: string;
  endpoint: string;
  unit: string;
}

export interface ReferenceEvidence {
  publication: typeof scope & {
    days: string | null;
    reference: string;
    uncertainty: string;
    method: string;
  };
  exposure: typeof scope & {
    observed: string | null;
    reference: string;
    workers: string;
    units: string;
  };
  method: {
    id: string;
    rate: string;
    validRange: string;
    formula: string;
    reconciliation: string;
    exclusions: string;
  };
  wage: {
    priceYear: number;
    period: string;
    currency: string;
    perDay: string;
    basis: string;
  };
  participation: { id: string; population: string; uptake: string } | null;
  studies: Study[];
}

export function referenceEvidence(): ReferenceEvidence {
  const shared = {
    ...scope,
    trigger: 'Before each shift during the episode',
    owner: 'Employer',
    approvals: ['Employer and worker consent'],
    reach: '1',
    effectBasis: 'participant' as const,
    uptakeRange: '0.5',
  };
  return {
    publication: {
      ...scope,
      days: '1000',
      reference: '10',
      uncertainty: 'Synthetic point reference only',
      method: 'Synthetic excess-exposure estimate v1',
    },
    exposure: {
      ...scope,
      observed: '30',
      reference: '10',
      workers: '10000',
      units: 'µg/m³',
    },
    method: {
      id: 'synthetic-days-v1',
      rate: '0.005',
      validRange: '0–50 µg/m³',
      formula:
        'workers × (observed − reference) × lost days per worker per µg/m³',
      reconciliation:
        'Require exact agreement, never pool shared exposure data',
      exclusions: 'No children or nonworkers',
    },
    wage: {
      priceYear: 2019,
      period: scope.period,
      currency: 'MYR',
      perDay: '100',
      basis:
        'Lost income only, excluding transfers, resource costs and welfare',
    },
    participation: { id: 'A', population: scope.population, uptake: '0.5' },
    studies: [
      {
        ...shared,
        id: 'A',
        name: 'Remote shifts',
        category: 'workplace practices',
        action: 'Offer home-based shifts to eligible workers.',
        costMYR: '4000',
        uptake: null,
        effect: '0.5',
        minUptake: '0.06',
        dependencies: ['Secure access for all shifts'],
        constraints: ['Tasks can be performed remotely'],
        adverseEffects: ['Unequal access to equipment'],
      },
      {
        ...shared,
        id: 'B',
        name: 'Filtered workrooms',
        category: 'infrastructure',
        action: 'Move shifts into filtered rooms.',
        costMYR: '6000',
        uptake: '0.8',
        effect: '0.25',
        minUptake: '0.37',
        dependencies: ['Filters and space for every shift'],
        constraints: ['Accessible rooms'],
        adverseEffects: ['Higher energy use'],
      },
      {
        ...shared,
        id: 'AB',
        name: 'Combined shifts',
        category: 'joint',
        action: 'Combine remote and filtered shifts.',
        costMYR: '10000',
        uptake: null,
        effect: '0',
        minUptake: '0',
        dependencies: ['Both programmes'],
        constraints: ['Avoid double counting'],
        adverseEffects: ['Scheduling conflicts'],
      },
    ],
  };
}

export function matchesScope(value: typeof scope) {
  return (Object.keys(scope) as (keyof typeof scope)[]).every(
    (k) => value[k] === scope[k],
  );
}

export function scopeGaps(input: AssessmentInput) {
  const text = input.question.normalize('NFKC');
  const money = input.category === 'financial_losses';
  const endpoint = money ? /\bincome\b/i : /\bwork[ -]?days?\b/i;
  const gaps: string[] = [];
  if (
    !/\bklang\b/i.test(text) ||
    !/\b(?:sep(?:t(?:ember)?)?\.?\s+2019|2019-09)\b/i.test(text) ||
    !['financial_losses', 'productivity'].includes(input.category) ||
    !endpoint.test(text) ||
    unresolvedScope(text)
  )
    gaps.push(
      'Reference coverage requires Klang, September 2019, working adults, all PM2.5 and lost workdays or lost income under ordinary management.',
    );
  if (
    input.budgetMYR === undefined &&
    /\b(?:budget|MYR|RM\s*\d|cost cap)\b/i.test(text)
  )
    gaps.push('An explicit MYR budget is required to check affordability.');
  return gaps;
}

export function capture(reference: ReferenceEvidence) {
  const { studies, ...records } = reference;
  return [
    ...Object.entries(records).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ...studies.map((s) => ['study-' + s.id, s] as const),
  ].flatMap(([id, raw]) =>
    raw === null
      ? []
      : [
          {
            id: String(id),
            version: 1,
            locator: 'fixture://klang/2019-09/' + String(id),
            sha256: digest(raw),
            observed: scope.period,
            published: '2019-10-01',
            parser: 'reference-v1',
            validated: true,
            synthetic: true,
          },
        ],
  );
}

export function appraise(reference: ReferenceEvidence, money: boolean) {
  const { publication, exposure, method, wage } = reference;
  const gaps: string[] = [];
  const observed = exact(exposure.observed),
    background = exact(exposure.reference),
    workers = exact(exposure.workers),
    rate = exact(method.rate),
    quoted = exact(publication.days);
  const expected = referenceEvidence();
  if (
    !matchesScope(exposure) ||
    !matchesScope(publication) ||
    exposure.units !== 'µg/m³' ||
    publication.reference !== exposure.reference ||
    digest(method) !== digest(expected.method) ||
    publication.method !== expected.publication.method ||
    !publication.uncertainty
  )
    gaps.push(
      'The population, comparator, exposure units, method and period must match both original sources.',
    );
  if (
    money &&
    (wage.priceYear !== 2019 ||
      wage.currency !== 'MYR' ||
      wage.period !== scope.period ||
      wage.basis !== expected.wage.basis)
  )
    gaps.push('Incompatible income valuation or price year.');
  const perDay = exact(money ? wage.perDay : '1');
  const days =
    observed !== null &&
    background !== null &&
    background >= 0n &&
    observed > background &&
    observed <= exact('50')! &&
    workers !== null &&
    workers > 0n &&
    rate !== null
      ? product(observed - background, workers, rate)
      : null;
  const computed =
    days !== null && perDay !== null && perDay > 0n
      ? product(days, perDay)
      : null;
  const published =
    quoted !== null && perDay !== null && quoted > 0n && perDay > 0n
      ? product(quoted, perDay)
      : null;
  if (published === null || computed === null)
    gaps.push(
      'A positive matched publication, exposure contrast, population, rate and exact valuation are required.',
    );
  const difference =
    published !== null && computed !== null ? computed - published : null;
  const held = difference !== null && difference !== 0n;
  if (held)
    gaps.push(
      'Published and reconstructed baselines disagree. Resolve before comparing interventions.',
    );
  const account = {
    ...scope,
    unit: money ? 'MYR (2019)' : 'workdays',
    physical: days === null ? null : decimal(days),
    published: published === null ? null : decimal(published),
    computed: computed === null ? null : decimal(computed),
    difference: difference === null ? null : decimal(difference),
    method: method.id,
    sharedSources: ['exposure'],
  };
  return {
    gaps,
    held,
    account,
    baseline: gaps.length ? null : account.computed,
  };
}
