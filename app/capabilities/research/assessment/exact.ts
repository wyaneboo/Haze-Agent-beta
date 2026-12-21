import {
  compareExactResiduals,
  EXACT_DECIMAL_SCALE as scale,
  parseExactDecimal,
  renderExactDecimal,
} from '../../damage-reduction-planning/exact-comparison.ts';

export function exact(token: string | null): bigint | null {
  return token !== null && /^-?(?:0|[1-9]\d{0,23})(?:\.\d{1,12})?$/.test(token)
    ? parseExactDecimal(token)
    : null;
}

export function withinBudget(cost: bigint | null, budgetMYR?: number) {
  if (cost === null || cost < 0n) return false;
  if (budgetMYR === undefined) return true;
  const budget = exact(String(budgetMYR));
  return budget !== null && cost <= budget;
}

export function fraction(percent: number) {
  const value = exact(String(percent));
  if (value === null || value % 100n !== 0n)
    throw new RangeError('Percentage exceeds supported precision');
  return renderExactDecimal(value / 100n);
}

export function product(...values: bigint[]): bigint | null {
  const numerator = values.reduce((a, b) => a * b);
  const denominator = scale ** BigInt(values.length - 1);
  return numerator % denominator === 0n ? numerator / denominator : null;
}

export function evaluateBatch(
  baseline: string,
  rows: { id: string; remaining: string | null }[],
  count: number,
  target: number,
  tolerance: number,
  relation: 'greater_than' | 'at_least' = 'at_least',
) {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 100 ||
    rows.length > count ||
    target < 10 ||
    target > 100 ||
    tolerance < 0 ||
    tolerance > 10
  )
    throw new RangeError('Invalid comparison policy');
  const base = exact(baseline);
  const threshold = fraction(target);
  const missesAllowed = exact(fraction(tolerance))!;
  const seen = new Set<string>();
  let passes = 0,
    misses = 0;
  let worst: bigint | null = null;
  const cases = rows.map(({ id, remaining }) => {
    const value = exact(remaining);
    if (
      !id ||
      seen.has(id) ||
      value === null ||
      base === null ||
      value < 0n ||
      base <= 0n
    )
      return { id, remaining, met: null };
    seen.add(id);
    const comparison = compareExactResiduals(base, value, threshold, relation);
    if (comparison.target_met) passes++;
    else misses++;
    if (worst === null || value > worst) worst = value;
    return { id, remaining, met: comparison.target_met };
  });
  const unresolved = count - passes - misses;
  const worstRemaining = worst === null ? null : renderExactDecimal(worst);
  const worstPercent =
    worst === null || base === null
      ? null
      : (Number(base - worst) * 100) / Number(base);
  return {
    cases,
    passes,
    misses,
    unresolved,
    worstPercent,
    worstRemaining,
    robust:
      unresolved === 0 &&
      BigInt(misses) * scale <= missesAllowed * BigInt(count),
  };
}
