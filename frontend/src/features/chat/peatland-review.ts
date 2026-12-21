import { peatlandDecisionSchema } from '../../../../app/contracts/peatland-review.ts';

export type ReviewEdition = 2016 | 2017;
const request =
  '@task How could Malaysia have reduced health losses from haze in 2015';

export function reviewDraft(
  edition: ReviewEdition,
  targetPercent: number,
  strict = false,
) {
  return {
    question: `${request} by ${strict ? 'over' : 'at least'} ${targetPercent}%?`,
    focusItemId: null,
    reviewEdition: edition,
  };
}

export function isReviewRequest(text: string) {
  const value = text.trim();
  return (
    value.startsWith(request) &&
    /^(?: by (?:at least|over) \d+(?:\.\d+)?%)?\??$/.test(
      value.slice(request.length),
    )
  );
}

// The task service reopens saved references and checks provenance, dates and
// exact source hashes. This preflight only catches common attachment mistakes.
export function reviewIssue(
  edition: ReviewEdition | undefined,
  count: number,
  uploaded?: unknown,
) {
  if (!edition) return;
  if (count > 1)
    return 'Use one decision. Choose either the file or its saved reference.';
  if (uploaded === undefined) return;
  const decision = peatlandDecisionSchema.safeParse(uploaded);
  if (!decision.success)
    return 'Remove this file and choose the completed decision JSON. The case packet and blank template cannot serve as a decision.';
  if (decision.data.edition !== edition)
    return `Choose a decision for Health Facts ${edition}. This file covers a different population release.`;
}
