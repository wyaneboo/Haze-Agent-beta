import type { AssessmentInput, ReferenceEvidence, Study } from './evidence.ts';
import type { PairedResiduals } from '../../../contracts/research-evidence.js';
import { documentsOverlap, jointCategory } from './joint.ts';

// Independent rational reconstruction. No producer decimal scale, simulation
// functions or target/comparison helpers are imported here.
interface Ratio {
  n: bigint;
  d: bigint;
}
function read(token: string | null): Ratio {
  if (!token || !/^-?\d+(?:\.\d{1,12})?$/.test(token))
    throw new Error('Expected decimal');
  return {
    n: BigInt(token.replace('.', '')),
    d: 10n ** BigInt(token.split('.')[1]?.length ?? 0),
  };
}
function times(a: Ratio, b: Ratio) {
  return { n: a.n * b.n, d: a.d * b.d };
}
function minus(a: Ratio, b: Ratio) {
  return { n: a.n * b.d - a.d * b.n, d: a.d * b.d };
}
function equal(a: Ratio, b: Ratio) {
  return minus(a, b).n === 0n;
}
const one = read('1'),
  hundred = read('100');

function meetsTarget(input: AssessmentInput, difference: Ratio) {
  return input.targetRelation === 'greater_than'
    ? difference.n > 0n
    : difference.n >= 0n;
}

export interface ReplayCandidate {
  id: string;
  version: number;
  uptake: string | null;
  remaining: string | null;
  avoided: string | null;
  centralMet: boolean | null;
  netBenefitMYR: string | null;
  cases: { id: string; remaining: string | null; met: boolean | null }[];
  passes: number;
  robust: boolean;
  unresolved: number;
  worstRemaining: string | null;
}

export function replayContrast(
  observed: string,
  counterfactual: string,
  expected: string,
) {
  try {
    return equal(minus(read(observed), read(counterfactual)), read(expected));
  } catch {
    return false;
  }
}

/** Reconstruct the paired comparison from original decimal strings. */
export function replayPairs(
  input: AssessmentInput,
  base: string,
  study: PairedResiduals,
  result: ReplayCandidate,
) {
  try {
    const usual = read(base);
    const met = (remaining: string) =>
      meetsTarget(
        input,
        minus(
          times(minus(usual, read(remaining)), hundred),
          times(usual, read(String(input.targetPercent))),
        ),
      );
    if (
      study.id !== result.id ||
      !documentsOverlap(study.category, study.overlap) ||
      usual.n <= 0n ||
      study.cases.length !== input.caseCount ||
      result.cases.length !== input.caseCount ||
      result.remaining !== study.remaining ||
      result.centralMet !== met(study.remaining) ||
      !equal(read(result.avoided), minus(usual, read(study.remaining)))
    )
      return false;
    let passes = 0,
      worst = read('0');
    for (let i = 0; i < input.caseCount; i++) {
      const row = study.cases.find((r) => r.id === 'grid-' + (i + 1));
      const claim = result.cases[i]!;
      if (
        !row ||
        !row.remaining ||
        row.id !== claim.id ||
        row.remaining !== claim.remaining ||
        !equal(read(row.usual), usual) ||
        claim.met !== met(row.remaining) ||
        !equal(read(row.readiness), {
          n: (BigInt(i) * 10000n) / BigInt(input.caseCount),
          d: 10000n,
        })
      )
        return false;
      if (claim.met) passes++;
      if (minus(read(row.remaining), worst).n > 0n) worst = read(row.remaining);
    }
    const robust =
      minus(
        times(
          read(String(input.tolerancePercent)),
          read(String(input.caseCount)),
        ),
        read(String(100 * (input.caseCount - passes))),
      ).n >= 0n;
    return (
      result.passes === passes &&
      result.unresolved === 0 &&
      result.robust === robust &&
      equal(worst, read(result.worstRemaining))
    );
  } catch {
    return false;
  }
}

export function replayBaseline(
  evidence: ReferenceEvidence,
  money: boolean,
  baseline: string,
): boolean {
  try {
    const { workers, observed, reference } = evidence.exposure;
    // Synthetic v1 assigns one excess day per 200 worker × µg/m³.
    const physical = times(
      read(workers),
      minus(read(observed), read(reference)),
    );
    if (!equal(physical, times(read(evidence.publication.days), read('200'))))
      return false;
    const amount = times(physical, read(money ? evidence.wage.perDay : '1'));
    return amount.n > 0n && equal(amount, times(read(baseline), read('200')));
  } catch {
    return false;
  }
}

export function replayCandidate(
  input: AssessmentInput,
  evidence: ReferenceEvidence,
  baseline: string,
  study: Study,
  output: ReplayCandidate,
): boolean {
  try {
    const money = input.category === 'financial_losses';
    if (
      !replayBaseline(evidence, money, baseline) ||
      output.cases.length !== input.caseCount ||
      output.id !== study.id
    )
      return false;
    const uptake =
      study.uptake ??
      (evidence.participation?.id === study.id
        ? evidence.participation.uptake
        : null);
    return replayUptake(input, baseline, study, output, uptake);
  } catch {
    return false;
  }
}

export function replayUptake(
  input: AssessmentInput,
  baseline: string,
  study: Study,
  output: ReplayCandidate,
  uptake = study.uptake,
): boolean {
  try {
    if (
      jointCategory(study.category) ||
      output.cases.length !== input.caseCount ||
      output.id !== study.id
    )
      return false;
    const money = input.category === 'financial_losses';
    const base = read(baseline),
      target = times(base, read(String(input.targetPercent)));
    if (
      output.uptake !== uptake ||
      output.version !== (study.uptake === null && uptake !== null ? 2 : 1)
    )
      return false;
    const effect = read(study.effect);
    const saved = (participation: Ratio) =>
      times(
        base,
        study.effectBasis === 'population'
          ? effect
          : times(effect, times(read(study.reach), participation)),
      );
    const meets = (benefit: Ratio) =>
      meetsTarget(input, minus(times(benefit, hundred), target));
    const central = saved(
      study.effectBasis === 'population' ? one : read(uptake),
    );
    if (
      !equal(central, read(output.avoided)) ||
      !equal(minus(base, central), read(output.remaining)) ||
      meets(central) !== output.centralMet
    )
      return false;
    if (
      money
        ? !equal(
            minus(central, read(study.costMYR)),
            read(output.netBenefitMYR),
          )
        : output.netBenefitMYR !== null
    )
      return false;
    let passes = 0,
      worst = read('0');
    for (const [index, row] of output.cases.entries()) {
      const position = {
        n: (10000n * BigInt(index)) / BigInt(input.caseCount),
        d: 10000n,
      };
      const offset = times(read(study.uptakeRange), position);
      const adoption = minus(read(study.minUptake), {
        ...offset,
        n: -offset.n,
      });
      const avoided = saved(adoption),
        residual = minus(base, avoided);
      if (
        row.id !== 'grid-' + (index + 1) ||
        !equal(residual, read(row.remaining)) ||
        row.met !== meets(avoided)
      )
        return false;
      if (minus(residual, worst).n > 0n) worst = residual;
      if (meets(avoided)) passes++;
    }
    const robust =
      minus(
        times(
          read(String(input.caseCount)),
          read(String(input.tolerancePercent)),
        ),
        read(String((input.caseCount - passes) * 100)),
      ).n >= 0n;
    return (
      output.passes === passes &&
      output.unresolved === 0 &&
      robust === output.robust &&
      equal(worst, read(output.worstRemaining))
    );
  } catch {
    return false;
  }
}
