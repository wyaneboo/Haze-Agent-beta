// A null result is a reason to reopen the study, never an effect estimate.
// Preserve the same vocabulary when searching for the screening prompt.
export const possibleNullResult =
  /\b(?:no (?:significant |measurable |clear |statistically significant )?(?:benefit|difference|improvement|effect|change|reduction)|ineffective|inconclusive|uncertain|not significant|null results?)\b/i;

// Priority only selects which papers to reopen when the reading list is full.
export const readingPrompts = [
  [possibleNullResult, 'Check for a null or inconclusive result.', 2],
  [
    /\b(?:adverse|harm(?:s|ful)?|injur(?:y|ies)|inequalit(?:y|ies)|unequal|exclusion|side effects?|unpaid)\b/i,
    'Review possible harms and unequal access.',
    1,
  ],
  [
    /\b(?:costs?|uptake|participation|adherence|feasibility|eligibility|coverage|adoption|capacity)\b/i,
    'Check delivery, uptake and costs.',
    0,
  ],
  [
    /\b(?:compared|comparisons?|versus|control group|usual management|effectiveness)\b/i,
    'Verify the comparator, population and outcome.',
    0,
  ],
] as const;
