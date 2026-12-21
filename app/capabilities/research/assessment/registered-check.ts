import type { Artifact } from '../../../contracts/artifacts.js';
import { peatlandPairsSchema } from '../../../contracts/peatland-review.js';
import { sameEvidenceRef } from '../../damage-evidence-review/science.js';
import type { ResearchAssessment } from '../assessment.js';
import type { Discipline } from './panel.js';
import { ambientEndpoint, phaseoutQuestion } from './ambient-report.js';

// Check the published quantities independently of the calculation helpers.
// These checks can reject an inconsistent estimate, never qualify an action.
function check(condition: boolean, claim: string) {
  if (!condition)
    throw new Error('Inconsistent registered comparison: ' + claim);
}

export function registeredCheck(
  area: Discipline,
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
) {
  const p = value.peatland;
  if (p) {
    const { study, supplement, population, thesis, review } = p.sourceIds;
    if (area === 'epidemiology') {
      check(
        value.input.category === 'public_health' && value.unit === '2015 USD',
        'health valuation',
      );
      return {
        sources: [study, supplement],
        reason:
          'The study values annualized health loss in DALYs, including disability. A Malaysian death count cannot be recovered from the regional totals.',
      };
    }
    if (area === 'economics') {
      check(
        p.population === (p.edition === 2016 ? 30_485_200 : 31_186_100),
        'resident denominator',
      );
      for (const key of ['baseline', 'remaining', 'avoided'] as const)
        check(
          Math.round((p[`${key}USD`] * 100) / p.population) ===
            Math.round(Number(p.perResidentUSD[key]) * 100),
          'per-resident ' + key,
        );
      return {
        sources: [study, supplement, population],
        reason:
          'The ' +
          p.edition +
          ' population release gives USD ' +
          p.perResidentUSD.avoided +
          ' avoided per resident. The national total uses a transferred Indonesian value per DALY. Its applicability to Malaysia needs review.',
      };
    }
    if (area === 'statistics') {
      // Figure 5 has a 40-pixel segment per 498 pixels for USD 4 billion.
      // Allow half a displayed USD 10 million rounding increment.
      check(
        p.baselineUSD === 1_300_000_000 &&
          p.avoidedUSD % 10_000_000 === 0 &&
          Math.abs(p.avoidedUSD * 498 - 40 * 4_000_000_000) <=
            5_000_000 * 498 &&
          p.remainingUSD + p.avoidedUSD === p.baselineUSD &&
          Math.abs(
            p.reductionPercent - 100 * (1 - p.remainingUSD / p.baselineUSD),
          ) < 1e-9,
        'Figure 5 difference',
      );
      const pairs = p.paired;
      if (pairs?.state === 'reported') {
        const source = artifacts.find(
          (a) =>
            a.id === pairs.sourceIds[0] &&
            value.input.evidence?.some((pin) => sameEvidenceRef(a, pin)),
        );
        const record = peatlandPairsSchema.safeParse(source?.content).data;
        if (!record) throw new Error('Missing original paired losses.');
        const { draws } = record;
        const losses = draws.map((d) => d.remaining - d.baseline);
        const ratios = draws.map((d) => d.remaining / d.baseline);
        const matches = (actual: number, ratio: number) =>
          Math.abs(actual - 100 * (1 - ratio)) <=
          1e-12 * Math.max(1, Math.abs(actual));
        check(
          pairs.issuedAt === record.issued_at &&
            pairs.draws === draws.length &&
            pairs.minAvoidedUSD === -Math.max(...losses) &&
            pairs.maxAvoidedUSD === -Math.min(...losses) &&
            matches(pairs.minReduction, Math.max(...ratios)) &&
            matches(pairs.maxReduction, Math.min(...ratios)),
          'paired loss range',
        );
      }
      return {
        sources: [study, thesis, ...(pairs?.sourceIds ?? [])],
        reason:
          'Figure 5 supports about USD ' +
          p.avoidedUSD / 1e6 +
          ' million avoided after rounding. Chart precision does not establish paired uncertainty for Malaysia.' +
          (pairs?.state === 'reported'
            ? ' The ' +
              pairs.draws +
              ' submitted pairs span ' +
              pairs.minReduction.toFixed(2) +
              '% to ' +
              pairs.maxReduction.toFixed(2) +
              '% reduction. Check provenance and the shared model inputs for each draw.'
            : ''),
      };
    }
    return {
      sources: [study, review, ...(p.review?.sourceIds ?? [])],
      reason:
        'Restoration in Indonesia uses protected areas as a proxy. Verify actual fire risk and the population grid before applying the result to Malaysia.',
    };
  }
  const a = value.ambient;
  if (!a) return;
  const { question, category } = value.input;
  const phaseout = phaseoutQuestion(question, category);
  const { row } = a;
  const sources = [
    a.sourceId,
    ...row.scenarios.flatMap((s) => ('sourceId' in s ? [s.sourceId] : [])),
  ];
  if (area === 'statistics') {
    for (const s of row.scenarios) {
      const difference = Number(
        (row.baseline.value - s.residual.value).toFixed(1),
      );
      check(
        difference === s.avoided &&
          difference >= 0 &&
          Math.abs(
            s.reductionPercent - (100 * difference) / row.baseline.value,
          ) < 1e-9,
        'paired scenario difference',
      );
    }
    return {
      sources,
      reason:
        'Subtracting each scenario from the same baseline gives ' +
        row.scenarios.map((s) => s.avoided).join(', ') +
        ' ' +
        row.unit +
        ' avoided. Individual intervals cannot establish paired uncertainty.',
    };
  }
  if (area === 'red-team') {
    if (phaseout) {
      check(
        new Set(sources).size === 4 &&
          row.scenarios.length === 3 &&
          row.scenarios.every(
            (s, i) =>
              'phaseoutExposureBenefitPercent' in s &&
              s.phaseoutExposureBenefitPercent === [25, 50, 100][i],
          ),
        'global exposure scenarios',
      );
      return {
        sources,
        reason:
          'The scenarios use shares of the exposure improvement from a global phaseout. They cannot establish a Malaysian emissions cut or local feasibility.',
      };
    }
    check(
      row.scenarios.length === (row.endpoint.startsWith('asthma_') ? 1 : 2) &&
        row.scenarios.every(
          (s, i) =>
            'year' in s && s.year === [2005, 2021][i] && s.limit === [10, 5][i],
        ),
      'published guideline scenarios',
    );
    return {
      sources,
      reason:
        'The guideline comparisons model exposure targets. Implementation costs, feasibility and actual outcomes remain unknown.' +
        (row.endpoint === 'disability'
          ? ' The 2005 table difference conflicts with the narrative percentage.'
          : ''),
    };
  }
  check(
    row.endpoint ===
      (phaseout ? 'mortality' : ambientEndpoint(question, category)) &&
      a.scope.includes('Malaysia') &&
      a.scope.includes('2019') &&
      a.scope.includes('PM2.5'),
    'population and exposure scope',
  );
  return {
    sources,
    reason:
      row.label +
      ' (' +
      row.population +
      '). This annual national comparison cannot establish a fire-specific or local effect.',
  };
}
