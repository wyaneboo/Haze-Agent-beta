import { operationalFeasibilitySchema } from '../../../contracts/research-evidence.js';
import type { Study } from './evidence.js';
import { exact } from './exact.js';

type Plan = Pick<
  Study,
  | 'approvals'
  | 'dependencies'
  | 'constraints'
  | 'trigger'
  | 'action'
  | 'feasibility'
  | 'reach'
>;

function normalise(value: string) {
  return value
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /\bno (?:pending approvals?|missing dependencies|capacity constraints?|staff shortages?)\b/g,
      'clear',
    );
}

function lacksCapacity(text: string) {
  const capacity = text
    .replace(/\bcapacity\s*\([a-z ]{1,30}\)/g, 'capacity')
    .replace(
      /\b(?:seats?|vehicles?|staff|workers?|bus(?:es)?|rooms?|beds?|slots?|units?)\b/g,
      'capacity',
    )
    .replace(
      /\b(?<!\.)(?:zero|0) (?:out )?of \d+ capacity (?:(?:is|are) )?(available|unavailable)\b/g,
      (_, status) => (status === 'available' ? 'zero capacity' : 'clear'),
    );
  return (
    /\b(?<!\.)(?:zero|no|insufficient|0(?:\.0+)?(?!\.\d))\s*%?\s*(?:of )?(?:available |remaining |operational |deployment )?capacity\b(?! (?:(?:is|are) )?(?:required|needed))/.test(
      capacity,
    ) ||
    /\bcapacity\s*(?:(?:available|remaining)\s*)?(?:is |of |[:=]\s*)?(?:currently )?(?:none|zero|unavailable|insufficient|0(?:\.0+)?(?!\.\d))\b/.test(
      capacity,
    )
  );
}

const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
function lateStart(text: string, end: string) {
  // A review can precede a separate deployment clause in the same trigger.
  return text
    .split(/\s+and\s+|[;,.]\s+(?=[a-z])/)
    .some((clause) => lateStartClause(clause, end));
}

function lateStartClause(text: string, end: string) {
  // End dates and reporting deadlines can legitimately fall after the episode.
  const when = text.split(
    /\b(?:review|report|expires?|valid (?:through|until)|available until|ends)\b/,
  )[0]!;
  if (
    /\b(?:after|following)\s+(?:the )?(?:end of (?:the )?)?(?:haze clears|(?:haze |fire )?(?:episode|event|period|season))\b/.test(
      when,
    )
  )
    return true;
  if (
    !/^(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d)|\b(?:start\w*|begin\w*|available|ready|deploy(?:ment)?|from|until|effective|open|launch|on|after|not before)\b/.test(
      when,
    )
  )
    return false;
  // "After September" excludes the entire month. "In September" can
  // begin on its first day. Compare at the precision actually supplied.
  const late = (date: string) => {
    const boundary = end.slice(0, date.length);
    return date > boundary || (date === boundary && /\bafter\b/.test(when));
  };
  const iso = /\b(\d{4}[-/]\d{2}(?:[-/]\d{2})?)\b/.exec(when)?.[1];
  if (iso) return late(iso.replaceAll('/', '-'));
  // Malaysian day/month/year notation in legacy plan descriptions.
  const local = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(when);
  if (local)
    return late(
      local[3] +
        '-' +
        local[2]!.padStart(2, '0') +
        '-' +
        local[1]!.padStart(2, '0'),
    );
  const named =
    /\b(?:(\d{1,2})[ -])?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[ -](?:(\d{1,2}),? )?(\d{4})\b/.exec(
      when,
    );
  if (!named) {
    const year = /\b(?:19|20)\d{2}\b/.exec(when)?.[0];
    return !!year && late(year);
  }
  const month = String(months.indexOf(named[2]!) + 1).padStart(2, '0');
  const day = named[1] ?? named[3];
  return late(named[4] + '-' + month + (day ? '-' + day.padStart(2, '0') : ''));
}

/** Legacy v1 records describe requirements in prose. Explicit conflicts
 * remain holds even when a structured declaration claims readiness. */
export function operationalGaps(plan: Plan, episodeEnd: string) {
  const gaps: string[] = [];
  const declared = operationalFeasibilitySchema
    .optional()
    .safeParse(plan.feasibility);
  if (!declared.success) return ['Invalid operational feasibility evidence.'];
  const facts = declared.data;
  const approvals = plan.approvals.map(normalise);
  const dependencies = plan.dependencies.map(normalise);
  const constraints = plan.constraints.map(normalise);
  const terms = [
    ...approvals,
    ...dependencies,
    ...constraints,
    normalise(plan.action),
    normalise(plan.trigger),
  ];
  const required = facts && exact(facts.requiredCapacity);
  if (
    (exact(plan.reach) ?? 0n) <= 0n ||
    (facts &&
      (!required || (exact(facts.availableCapacity) ?? 0n) < required)) ||
    terms.some(lacksCapacity)
  )
    gaps.push('Insufficient capacity or reach for the proposed action.');
  if (
    (facts && !['granted', 'not-required'].includes(facts.approval)) ||
    !approvals.length ||
    approvals.some(
      (t) =>
        !t ||
        /\b(?:denied|declined|refused|rejected|revoked|pending|withheld|missing|unavailable|unknown|did not approve|not (?:yet )?(?:been )?(?:granted|approved|obtained|secured|received|in place))\b/.test(
          t,
        ),
    ) ||
    terms.some((t) =>
      /\bno (?:\w+ )?(?:approval|consent|permission|permit)\b(?! (?:is )?(?:required|needed))|\b(?:approval|consent|permission|permit)\b.{0,30}\b(?:denied|declined|rejected|refused|revoked|pending|withheld|not granted)\b/.test(
        t,
      ),
    )
  )
    gaps.push('Required approval is missing, denied or unresolved.');
  if (
    (facts && facts.dependencies !== 'ready') ||
    !dependencies.length ||
    dependencies.some(
      (t) =>
        !t ||
        /\b(?:missing|unavailable|unmet|unknown|absent|blocked|access denied|no .{1,50} available|not (?:yet )?(?:available|ready|met|satisfied|in place|installed|secured))\b/.test(
          t,
        ) ||
        /\bno (?:power|electricity|internet(?: connection)?|access(?: to [a-z]+)?)(?=$|[.,;:]| (?:available|provided|supplied)\b)/.test(
          t,
        ),
    ) ||
    constraints.some((t) =>
      /\b(?:missing|unavailable|unmet) (?:required )?(?:dependency|dependencies|prerequisite)|\b(?:dependency|dependencies|prerequisite)\b.{0,30}\b(?:missing|unavailable|unmet)\b/.test(
        t,
      ),
    )
  )
    gaps.push('A required dependency is missing or unavailable.');
  if (!constraints.length || constraints.some((t) => !t))
    gaps.push('Document the operational constraints.');
  if (
    (facts && facts.availableFrom > episodeEnd) ||
    terms.some((t) => lateStart(t, episodeEnd))
  )
    gaps.push('The proposed start falls after the episode.');
  return gaps;
}

export function studyEnd(study: Study) {
  // The fixture uses YYYY-MM. Matched studies use the reviewed inclusive end.
  const [start, end] = study.period.split(' to ');
  if (end) return end;
  const date = new Date(start + '-01T00:00:00Z');
  if (!Number.isFinite(date.getTime())) return '';
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}
