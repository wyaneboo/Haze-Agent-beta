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
  const run =
    !expired &&
    state.rounds < 5 &&
    state.objections.some(
      (o) => o.state === 'open' && o.candidate === attempt.candidate,
    );
  return {
    ...state,
    rounds: state.rounds + Number(run),
    objections: state.objections.map((o) => {
      if (o.state !== 'open') return o;
      if (expired) return { ...o, state: 'expired' };
      if (!run || o.candidate !== attempt.candidate) return o;
      const fresh = attempt.reviews.filter((r) => r.claim === attempt.claim);
      const confirmed =
        attempt.response.trim() &&
        attempt.version > o.version &&
        attempt.claim !== o.claim &&
        !fresh.some((r) => r.verdict === 'hold') &&
        [o.reviewer, 'EvidenceCritic'].every((name) =>
          fresh.some((r) => r.reviewer === name && r.verdict === 'pass'),
        );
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
