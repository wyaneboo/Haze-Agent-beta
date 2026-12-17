interface Finding {
  candidate: string;
  version: number;
  claim: string;
  reviewer: string;
  reason: string;
}
interface Decision {
  reviewer: string;
  claim: string;
  verdict: 'pass' | 'hold';
  reason?: string;
}
interface Response {
  candidate: string;
  version: number;
  claim: string;
  response: string;
  reviews: Decision[];
}

export interface Disputes {
  deadline: number | null;
  rounds: number;
  objections: (Finding & {
    state: 'open' | 'expired' | 'resolved';
    attempts: Response[];
  })[];
}

export function recordObjection(
  state: Disputes,
  now: number,
  finding: Finding,
): Disputes {
  const deadline = state.deadline ?? now + 7200000;
  return {
    ...state,
    deadline,
    objections: [
      ...state.objections,
      { ...finding, state: now >= deadline ? 'expired' : 'open', attempts: [] },
    ],
  };
}

// A single clock and counter are serialized with the investigation. Other claims
// remain reviewable when one specialty cannot clear its objection.
export function resolveRound(
  state: Disputes,
  now: number,
  attempt: Response,
): Disputes {
  const expired = state.deadline !== null && now >= state.deadline;
  if (expired)
    return {
      ...state,
      objections: state.objections.map((o) =>
        o.state === 'open' ? { ...o, state: 'expired' } : o,
      ),
    };
  const open = state.objections.filter(
    (o) => o.state === 'open' && o.candidate === attempt.candidate,
  );
  if (state.rounds >= 5 || open.length === 0) return state;

  // A hold on a later version is itself a material objection. Persist it before
  // evaluating further attempts so a partial retry cannot silently outvote it.
  const fresh = attempt.reviews.filter((r) => r.claim === attempt.claim);
  const dissent = fresh.filter((r) => r.verdict === 'hold');
  let updated = state;
  for (const finding of dissent) {
    if (
      updated.objections.some(
        (o) =>
          o.candidate === attempt.candidate &&
          o.version === attempt.version &&
          o.claim === attempt.claim &&
          o.reviewer === finding.reviewer,
      )
    )
      continue;
    updated = recordObjection(updated, now, {
      candidate: attempt.candidate,
      version: attempt.version,
      claim: attempt.claim,
      reviewer: finding.reviewer,
      reason: finding.reason ?? 'Material objection to revised claim.',
    });
  }
  const required = new Set(['EvidenceCritic', ...open.map((o) => o.reviewer)]);
  const confirmed =
    attempt.response.trim() !== '' &&
    dissent.length === 0 &&
    open.every(
      (o) => attempt.version > o.version && attempt.claim !== o.claim,
    ) &&
    [...required].every((name) =>
      fresh.some((r) => r.reviewer === name && r.verdict === 'pass'),
    );
  return {
    ...updated,
    rounds: state.rounds + 1,
    objections: updated.objections.map((o) => {
      if (o.state !== 'open' || o.candidate !== attempt.candidate) return o;
      return {
        ...o,
        state: confirmed ? 'resolved' : 'open',
        attempts: [...o.attempts, attempt],
      };
    }),
  };
}

export function independentReview(input: {
  author: string;
  reviewer: string;
  claim: string;
  expectedClaim: string;
  current: boolean;
}) {
  return {
    independent:
      input.author !== input.reviewer &&
      input.current &&
      input.claim === input.expectedClaim,
    scientificallyQualified: false,
  };
}
