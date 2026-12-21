function normalized(text: string) {
  return text
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/[_\s-]+/g, ' ')
    .trim();
}

export function jointCategory(category: string) {
  return /\b(?:joint|combined|combination|multi action)\b/i.test(
    normalized(category),
  );
}

// The exact study, original sources and overlap description must still pass
// currentDecision. A placeholder cannot attest to an overlap treatment.
export function documentsOverlap(category: string, overlap: string) {
  if (!jointCategory(category)) return true;
  const statement = normalized(overlap);
  if (
    /\b(?:unknown|missing|unresolved|unavailable|unclear|unadjusted|unverified|ignored|pending|tbd|not|without)\b/i.test(
      statement,
    ) ||
    // "No overlap between groups" is a finding. "No overlap study"
    // and an adjustment still to be made leave the effect unsupported.
    /\bno (?:overlap )?(?:data|evidence|information|adjustments?|corrections?|controls?|analysis|study|assessment|checks?)\b/i.test(
      statement,
    ) ||
    /\b(?:overlap|adjustment|correction|analysis|study|check) (?:(?:is|was|remains) )?(?:still )?(?:needed|required|incomplete|outstanding)\b/i.test(
      statement,
    )
  )
    return false;
  return (
    /\b(?:disjoint|mutually exclusive|(?:no|non|zero) overlap(?:ping)?)\b/i.test(
      statement,
    ) ||
    /\b(?:de ?duplicat\w*|count(?:ed|s|ing)?\b.{0,60}\bonce)\b/i.test(
      statement,
    ) ||
    (/\b(?:overlap\w*|repeated|shared|double counting|duplicates?)\b/i.test(
      statement,
    ) &&
      /\b(?:control\w*|account\w*|adjust\w*|correct\w*|exclud\w*|net of|reconcil\w*)\b/i.test(
        statement,
      ))
  );
}
