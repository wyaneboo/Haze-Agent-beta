// Read quantities and their operators as one token. Callers keep the original
// question for provenance and use the normalized text only for matching.
// Only bridge an article and a target/budget label directly before the value.
export const targetPattern =
  /(?:\b(over|above|more\s+than|greater\s+than|at\s+least|no\s+less\s+than)(?:\s+|:\s*)|(>=?|≥)\s*)?\b(?:(?:an?|the)\s+)?(?:target(?:\s+of\s+|:\s*))?(\d+(?:\.\d+)?)\s*(?:%|per\s*cent\b)/gi;
// A request to suggest an action supplies no intervention or geographic scope.
export const actionRequest =
  /^(?:please\s+)?(?:what|which)\s+(?:actions?|interventions?|measures?)\b/i;
export const moneyPattern =
  /(?:\b(under|below|less\s+than|up\s+to|at\s+most|no\s+more\s+than|not\s+exceeding|within)(?:\s+|:\s*)|(<=?|≤)\s*)?\b(?:(?:an?|the)\s+)?(?:budget(?:\s+of\s+|:\s*))?(?:myr|rm)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\b(?![.,]\d)/gi;

export const constraintClarification =
  'Specify one reduction target such as “at least 20%” or “over 20%” and, if needed, one MYR budget such as “within RM 4,000”.';

// Translate only the selection intent into the comparison vocabulary. Keep
// the original question for target and budget parsing, provenance and replay.
export function normaliseOptimisationIntent(question: string) {
  return normaliseQuantities(question).replace(
    /\b(?:choose\s+the\s+maximum|maximi[sz]ed?)\s+damage\s+reduction\b/i,
    'compare reduction',
  );
}

interface ComparisonConstraints {
  targetPercent: number;
  targetRelation?: 'greater_than';
  budgetMYR?: number;
}

function normaliseQuantities(question: string) {
  // Remove parentheses only around a complete quantity. Keep qualifiers
  // next to their number even in "over (20%)" or "under (MYR 500)".
  return question
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(
      /\( *((?:\d+(?:\.\d+)? *(?:%|per *cent)|(?:myr|rm) *[\d.,]+)) *\)/gi,
      ' $1 ',
    )
    .replace(/\s+/g, ' ');
}

function parseConstraints(question: string, target: number) {
  const text = normaliseQuantities(question);
  const targets = [...text.matchAll(targetPattern)];
  const amounts = [...text.matchAll(moneyPattern)];
  const result: ComparisonConstraints = { targetPercent: Math.max(10, target) };
  const remainder = text.replace(targetPattern, ' ').replace(moneyPattern, ' ');
  // Reject partial parses (ranges, unsupported currencies and malformed
  // amounts) even when one of their numbers looks like a valid ceiling.
  if (
    targets.length > 1 ||
    amounts.length > 1 ||
    /%|\bper cent\b|\bpercent\b|\b(?:myr|rm)(?![a-z])|[$€£]|\b(?:usd|sgd|eur|gbp)\s*\d/i.test(
      remainder,
    ) ||
    (!amounts.length && /\b(?:budget|cost cap|spending limit)\b/i.test(text)) ||
    /\b(?:by (?:more than|over|at least)|target(?: of)?|within) \d/i.test(
      remainder,
    )
  )
    return;
  const limit = targets[0];
  if (limit) {
    const number = Number(limit[3]);
    const strict = /^(?:over|above|more than|greater than|>)$/i.test(
      limit[1] ?? limit[2] ?? '',
    );
    const prefix = text.slice(0, limit.index);
    if (
      number > 100 ||
      (strict && number === 100) ||
      (limit[3]!.split('.')[1]?.length ?? 0) > 10 ||
      /(?:[<≤>≥=~+−–—-]|\b(?:no|not|at most|less than|under|below|up to|maximum(?: of)?|between|about|around|exactly)|\d+\s+(?:to|or|and))\s*$/i.test(
        prefix,
      ) ||
      /[.,]$|\d\s*\/\s*$/.test(prefix) ||
      /^\s*(?:[-–—/]|\b(?:to|or|and)\b)\s*(?:\d|less\b|lower\b)/i.test(
        text.slice(limit.index + limit[0].length),
      )
    )
      return;
    if (number >= result.targetPercent) {
      result.targetPercent = number;
      if (strict) result.targetRelation = 'greater_than';
    }
  }
  const amount = amounts[0];
  if (amount) {
    // A single MYR marker can apply to both sides of a range. A rate
    // cannot be compared to the whole intervention's cost.
    const before = text.slice(0, amount.index);
    const after = text.slice(amount.index + amount[0].length);
    if (
      /(?:[<≤>≥=~+−–—-]|\b(?:no|not|at least|more than|greater than|over|above|between|about|around|exactly))\s*$/i.test(
        before,
      ) ||
      /\b(?:between [\d,.]+ and|[\d,.]+ (?:to|or)|\d+\s*\/)\s*$/i.test(
        before,
      ) ||
      /^\s*(?:\/|per\b|or (?:more|above|higher)\b)/i.test(after) ||
      /^\s*(?:(?:[-–—]|\b(?:to|or|and)\b)?\s*\d|(?:thousand|million|billion|k|m|bn)\b)/i.test(
        after,
      )
    )
      return;
    const strict = /^(?:under|below|less than|<)$/i.test(
      amount[1] ?? amount[2] ?? '',
    );
    // Keep the existing inclusive whole-sen budget contract.
    const cents =
      Number(amount[3]!.replaceAll(',', '')) * 100 +
      Number((amount[4] ?? '').padEnd(2, '0'));
    const maximum = cents - (strict ? 1 : 0);
    if (
      !Number.isSafeInteger(cents) ||
      maximum < 0 ||
      Math.round((maximum / 100) * 100) !== maximum
    )
      return;
    result.budgetMYR = maximum / 100;
  }
  return result;
}

export function researchConstraints(
  question: string,
  target: number,
): ComparisonConstraints {
  return (
    parseConstraints(question, target) ?? {
      targetPercent: Math.max(10, target),
    }
  );
}

// Always derive strictness from the original request. A stricter settings
// floor supersedes a lower strict target, including on replay.
export function applyResearchConstraints(input: {
  question: string;
  targetPercent: number;
  targetRelation?: 'greater_than' | undefined;
  budgetMYR?: number | undefined;
}) {
  const constraints = researchConstraints(input.question, input.targetPercent);
  input.targetPercent = constraints.targetPercent;
  if (constraints.targetRelation)
    input.targetRelation = constraints.targetRelation;
  else delete input.targetRelation;
  if (constraints.budgetMYR !== undefined)
    input.budgetMYR = Math.min(
      input.budgetMYR ?? Infinity,
      constraints.budgetMYR,
    );
}

const vocabulary = new Set(
  'a about account actions adult adults all an and appraisal are as assess at attributable avoid avoided baseline budget by can case city compare comparison could cost costs cut damage did district do during employer episode estimate exercise explore fewer find for from goal had have haze historical how impact in income investigate intervention interventions klang least local loss losses lost lower malaysia management minimum month of on options ordinary plan please pm pollution potential prevent prevented productivity proposals propose reduce reduced reducing reduction reference research review scenario selangor simulate simulation smoke strategies synthetic target that the their this to usual was ways we were what which with within work working workers workday workdays days would'.split(
    ' ',
  ),
);

export function invalidComparisonConstraints(question: string) {
  return !parseConstraints(question, 10);
}
export function unresolvedScope(question: string) {
  if (invalidComparisonConstraints(question)) return true;
  const remainder = normaliseOptimisationIntent(question.normalize('NFKC'))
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
