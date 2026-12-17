import type { AssessmentInput, ReferenceEvidence, Study } from './evidence.ts';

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
    const base = read(baseline),
      target = times(base, read(String(input.targetPercent)));
    const uptake =
      study.uptake ??
      (evidence.participation?.id === study.id
        ? evidence.participation.uptake
        : null);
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
      minus(times(benefit, hundred), target).n >= 0n;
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
