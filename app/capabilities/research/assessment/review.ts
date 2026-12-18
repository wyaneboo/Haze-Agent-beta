import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const text = z.string().trim().min(1).max(1024);
const claim = { candidate: text, version: z.int().positive(), claim: text };
const finding = z.strictObject({ ...claim, reviewer: text, reason: text });
const response = z.strictObject({
  ...claim,
  response: z.string().max(1024),
  reviews: z
    .array(
      z.strictObject({
        reviewer: text,
        claim: text,
        verdict: z.enum(['pass', 'hold']),
        reason: text.optional(),
      }),
    )
    .max(32),
});
const objection = finding.extend({
  state: z.enum(['open', 'expired', 'resolved']),
  attempts: z.array(response).max(5),
});
const fullDispute = z.strictObject({
  deadline: z.int().nonnegative().nullable(),
  rounds: z.int().min(0).max(5),
  objections: z.array(objection).max(64),
});
export type Disputes = z.infer<typeof fullDispute>;
type Finding = z.infer<typeof finding>;
type Response = z.infer<typeof response>;

const fits = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value)) <= 4096;
// Only consecutive objections on the exact same version with identical
// responses can share a group. Keep every finding, reviewer and reason.
const group = objection.omit({ reviewer: true, reason: true }).extend({
  findings: z
    .array(z.tuple([text, text]))
    .min(1)
    .max(64),
  attempts: z
    .array(
      response.omit({ candidate: true }).extend({
        reviews: z
          .array(z.tuple([text, z.enum(['pass', 'hold']), text.nullable()]))
          .max(32),
      }),
    )
    .max(5),
});
const groupedDispute = fullDispute
  .omit({ objections: true })
  .extend({
    groups: z.array(group).min(1).max(64),
  })
  .refine(fits)
  .transform(({ groups, ...state }): Disputes => ({
    ...state,
    objections: groups.flatMap(({ findings, attempts, ...item }) => {
      const history = attempts.map(({ reviews, ...attempt }) => ({
        ...attempt,
        candidate: item.candidate,
        reviews: reviews.map(([reviewer, verdict, reason]) => ({
          reviewer,
          verdict,
          claim: attempt.claim,
          ...(reason === null ? {} : { reason }),
        })),
      }));
      return findings.map(([reviewer, reason]) => ({
        ...item,
        reviewer,
        reason,
        attempts: history,
      }));
    }),
  }))
  .pipe(fullDispute);

// Decode before specialist calculation, hashing and replay. Saved full
// disputes retain their original schema and remain independently readable.
export const disputesSchema = z.union([fullDispute, groupedDispute]);
export function disputeForTask(dispute: Disputes) {
  if (!fullDispute.safeParse(dispute).success) return;
  if (fits(dispute)) return dispute;
  const groups: z.input<typeof group>[] = [];
  for (const { attempts, reviewer, reason, ...item } of dispute.objections) {
    const common = {
      ...item,
      attempts: attempts.map(({ version, claim, response, reviews }) => ({
        version,
        claim,
        response,
        reviews: reviews.map((r): [string, 'pass' | 'hold', string | null] => [
          r.reviewer,
          r.verdict,
          r.reason ?? null,
        ]),
      })),
    };
    const last = groups.at(-1);
    if (last && isDeepStrictEqual(last, { ...common, findings: last.findings }))
      last.findings.push([reviewer, reason]);
    else groups.push({ ...common, findings: [[reviewer, reason]] });
  }
  const wire = { deadline: dispute.deadline, rounds: dispute.rounds, groups };
  // A response that cites a different claim cannot use this representation.
  // Verify the whole round trip before allowing the linked investigation.
  const decoded = groupedDispute.safeParse(wire);
  if (decoded.success && isDeepStrictEqual(decoded.data, dispute)) return wire;
}

export function recordObjection(
  state: Disputes,
  now: number,
  finding: Finding,
  minutes = 120,
  firstMaterialAt = now,
): Disputes {
  const deadline =
    state.deadline ?? firstMaterialAt + Math.min(120, minutes) * 60000;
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
  maxRounds = 5,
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
  if (state.rounds >= Math.min(maxRounds, 5) || open.length === 0) return state;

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
