import { isDeepStrictEqual } from 'node:util';
import type { ResearchAssessment } from './assessment.js';
import {
  disputeForTask,
  resolveRound,
  type Disputes,
} from './assessment/review.js';
import { sameEvidenceRef } from '../damage-evidence-review/science.js';
import {
  authorisesResearch,
  hasResearchPermission,
  type Activity,
} from './policy.js';
import type { Objective } from './repository.js';

/** A linked task uses the limits and first objection clock of its investigation. */
export type Resolution = {
  investigation_id: string;
  activity: Exclude<Activity, 'news'>;
  focus?: 'participation';
  settingsRevision?: number;
  status: 'pending' | 'resolved' | 'expired' | 'exhausted' | 'no_progress';
  dispute: Disputes;
  objectionMinutes: number;
  objectionRounds: number;
  iterationsUsed: number;
  maxIterations: number;
};

export function resolutionExpired(
  resolution: Resolution | undefined,
  now: number,
) {
  return !!resolution && now >= (resolution.dispute.deadline ?? 0);
}

export function expireResolution(resolution: Resolution): Resolution {
  return {
    ...resolution,
    status: 'expired',
    dispute: {
      ...resolution.dispute,
      objections: resolution.dispute.objections.map((objection) =>
        objection.state === 'open'
          ? { ...objection, state: 'expired' }
          : objection,
      ),
    },
  };
}

// Validate the original objections and responses, independently of the order
// in which later reviewers submit their checks.
export function preservesDissent(prior: Disputes, next: Disputes, now: number) {
  if (prior.deadline !== next.deadline || next.rounds < prior.rounds)
    return false;
  return prior.objections.every((previous) => {
    const { state, attempts } = previous;
    const retained = next.objections.find((candidate) =>
      isDeepStrictEqual({ ...candidate, state, attempts }, previous),
    );
    if (
      !retained ||
      !isDeepStrictEqual(attempts, retained.attempts.slice(0, attempts.length))
    )
      return false;
    if (state !== 'open') return isDeepStrictEqual(previous, retained);
    if (retained.state === 'open') return true;
    const latest = retained.attempts.at(-1);
    if (
      !latest ||
      retained.state !== 'resolved' ||
      next.rounds === prior.rounds ||
      retained.attempts.length <= attempts.length
    )
      return false;
    const checked = resolveRound(prior, now, latest);
    return checked.objections.every(
      (o) => o.candidate !== previous.candidate || o.state === 'resolved',
    );
  });
}

// A verified panel can identify a missing local estimate even when no
// existing search link is useful. A fresh survey search can collect leads,
// never supply a decision or change the reviewed study's inputs.
export function participationFollowUp(
  result: ResearchAssessment,
  objective: Objective,
  previous?: ResearchAssessment | null,
): Resolution['focus'] {
  if (
    !result.panel ||
    result.input.mode !== 'live' ||
    result.input.dispute ||
    objective.origin !== 'user' ||
    !objective.ongoing ||
    !hasResearchPermission(objective) ||
    !authorisesResearch(objective.question) ||
    result.input.question !== objective.question ||
    result.input.category !== objective.category
  )
    return;

  // Only the objective's original pins are passed to a fresh search. Keep
  // the baseline, all candidate studies and their exact reviews together.
  const pins = new Set(
    result.sources
      .filter(
        (s) =>
          s.validated &&
          objective.inputs.some((ref) => sameEvidenceRef(s, ref)),
      )
      .map((s) => s.id),
  );
  if (
    result.candidates.some(
      (c) => !c.sourceIds.length || c.sourceIds.some((id) => !pins.has(id)),
    )
  )
    return;
  const missing = result.candidates.filter(
    (c) =>
      c.uptake === null &&
      c.remaining === null &&
      c.gaps.length === 1 &&
      c.unresolved === 0 &&
      c.cases.length === result.caseCount &&
      result.objections.some(
        (o) =>
          o.claim === c.claim &&
          o.reviewer === 'behaviour' &&
          o.state === 'open',
      ),
  );
  if (!missing.length) return;
  if (
    missing.some(
      (c) =>
        !previous?.candidates.some(
          (p) =>
            p.id === c.id &&
            p.uptake === null &&
            isDeepStrictEqual(p.sourceIds, c.sourceIds) &&
            previous.objections.some(
              (o) =>
                o.claim === p.claim &&
                o.reviewer === 'behaviour' &&
                o.state !== 'resolved',
            ),
        ),
    )
  )
    return 'participation';
}

export function advanceResolution(
  id: string,
  result: ResearchAssessment,
  previous: Resolution | undefined,
  now: number,
  focus?: Resolution['focus'],
): Resolution | undefined {
  const { deadline, rounds, objections, history, input, followUp } = result;
  if (!objections.length || deadline === null) return;
  const dispute = { deadline, rounds, objections };
  const priorRounds = previous?.dispute.rounds ?? 0;
  const used =
    (previous?.iterationsUsed ?? 0) +
    Math.max(1, history.length, rounds - priorRounds);
  const next: Resolution = {
    investigation_id: previous?.investigation_id ?? id,
    activity: focus
      ? 'literature'
      : (followUp ?? previous?.activity ?? 'reassessment'),
    ...(focus ? { focus, settingsRevision: result.settingsRevision } : {}),
    dispute,
    iterationsUsed: used,
    maxIterations: previous?.maxIterations ?? input.maxIterations,
    objectionMinutes:
      previous?.objectionMinutes ?? input.objectionMinutes ?? 120,
    objectionRounds: previous?.objectionRounds ?? input.objectionRounds ?? 5,
    status: 'pending',
  };
  if (objections.every((o) => o.state === 'resolved')) next.status = 'resolved';
  else if (resolutionExpired(next, now)) return expireResolution(next);
  else if (previous?.focus && rounds === priorRounds)
    next.status = 'no_progress';
  else if (rounds >= next.objectionRounds || used >= next.maxIterations)
    next.status = 'exhausted';
  else if (
    (!followUp && !focus) ||
    (previous && rounds === priorRounds) ||
    !objections.some((o) => o.state === 'open') ||
    !disputeForTask(dispute)
  )
    next.status = 'no_progress';
  return next;
}
