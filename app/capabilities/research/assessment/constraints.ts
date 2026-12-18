// The reference fixture has a narrow scope. Unrecognised qualifiers must remain
// gaps rather than silently disappearing when a location keyword matches.
const targetPattern = /\b(\d+(?:\.\d+)?)\s*(?:%|per\s*cent\b)/gi;
// A request to suggest an action supplies no intervention or geographic scope.
export const actionRequest =
  /^(?:please\s+)?(?:what|which)\s+(?:actions?|interventions?|measures?)\b/i;
export const moneyPattern =
  /\b(?:(under|below|less than)\s+)?(?:myr|rm)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\b/gi;

// Translate only the selection intent into the comparison vocabulary. Keep
// the original question for target and budget parsing, provenance and replay.
export function normaliseOptimisationIntent(question: string) {
  return question.replace(
    /\b(?:choose\s+the\s+maximum|maximi[sz]ed?)\s+damage\s+reduction\b/i,
    'compare reduction',
  );
}

export function researchConstraints(
  question: string,
  target: number,
): { targetPercent: number; budgetMYR?: number } {
  const targets = [...question.matchAll(targetPattern)]
    .map((match) => Number(match[1]))
    .filter((value) => value <= 100);
  const targetPercent = Math.max(10, target, ...targets);
  const amounts = [...question.matchAll(moneyPattern)];
  const amount = amounts[0];
  if (amounts.length !== 1 || !amount) return { targetPercent };
  const cents =
    Number(amount[2]!.replaceAll(',', '')) * 100 +
    Number((amount[3] ?? '').padEnd(2, '0')) -
    (amount[1] ? 1 : 0);
  return Number.isSafeInteger(cents) && cents >= 0
    ? { targetPercent, budgetMYR: cents / 100 }
    : { targetPercent };
}

const vocabulary = new Set(
  'a about account actions adult adults all an and appraisal are as assess at attributable avoid avoided baseline budget by can case city compare comparison could cost costs cut damage did district do during employer episode estimate exercise explore fewer find for from goal had have haze historical how impact in income investigate intervention interventions klang least local loss losses lost lower malaysia management minimum month of on options ordinary plan please pm pollution potential prevent prevented productivity proposals propose reduce reduced reducing reduction reference research review scenario selangor simulate simulation smoke strategies synthetic target that the their this to usual was ways we were what which with within work working workers workday workdays days would'.split(
    ' ',
  ),
);

export function invalidComparisonConstraints(question: string) {
  const targets = [...question.matchAll(targetPattern)];
  if (
    targets.length > 1 ||
    targets.some(
      (t) => Number(t[1]) > 100 || (t[1]?.split('.')[1]?.length ?? 0) > 10,
    )
  )
    return true;
  const amounts = [...question.matchAll(moneyPattern)];
  if (!amounts.length) return false;
  const { budgetMYR } = researchConstraints(question, 10);
  return amounts.length !== 1 || budgetMYR === undefined;
}
export function unresolvedScope(question: string) {
  if (invalidComparisonConstraints(question)) return true;
  const remainder = normaliseOptimisationIntent(question)
    .toLowerCase()
    .replace(targetPattern, ' ')
    .replace(moneyPattern, ' ')
    .replace(/\b(?:sep(?:t(?:ember)?)?\.?\s+2019|2019-09)\b/g, ' ')
    .replace(/\bpm\s*2\.?5\b/g, ' ')
    .replace(
      /\b(?:up to|at most|no more than|not exceeding|usual practice|air pollution)\b/g,
      ' ',
    )
    .replace(/[’']s\b/g, '');
  return (
    /[^a-z\s.,?!:()-]/.test(remainder) ||
    (remainder.match(/[a-z]+/g) ?? []).some((word) => !vocabulary.has(word))
  );
}
