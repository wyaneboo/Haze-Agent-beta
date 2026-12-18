import type { InvestigationDetail } from '../../contracts/research-preview.js';
import type { Investigation } from './repository.js';
import type { ResearchAssessment } from './assessment.js';

type Revision = Pick<
  Investigation,
  'id' | 'objective_id' | 'finished_at' | 'assessment'
>;
type Comparison = NonNullable<InvestigationDetail['revision_comparison']>;

function leaders(result: ResearchAssessment, ids: string[]) {
  if (result.status !== 'provisional' || !ids.length) return 'None';
  return ids
    .map((id) => result.candidates.find((c) => c.id === id)?.name ?? id)
    .sort()
    .join(', ');
}

// A read projection only. Do not change stored assessments, re-run rankings or
// infer that a new capture ID means a publisher corrected a finding.
export function revisionComparison(
  previous: Revision,
  next: Revision & Pick<Investigation, 'predecessor'>,
): Comparison | undefined {
  const a = previous.assessment;
  const b = next.assessment;
  if (
    !a ||
    !b ||
    !previous.finished_at ||
    !next.finished_at ||
    previous.id !== next.predecessor ||
    previous.id === next.id ||
    previous.objective_id !== next.objective_id ||
    a.synthetic !== b.synthetic
  )
    return;
  const comparison: Comparison = { previous_id: previous.id, rows: [] };
  function change(label: string, before: string, after: string) {
    if (before !== after) comparison.rows.push({ label, before, after });
  }
  change('Assessment', a.status, b.status);
  change('Minimum reduction', a.targetPercent + '%', b.targetPercent + '%');
  change('Maximum misses', a.tolerancePercent + '%', b.tolerancePercent + '%');
  change('Planned cases', String(a.caseCount), String(b.caseCount));
  change(
    'Highest potential',
    leaders(a, a.highestPotential),
    leaders(b, b.highestPotential),
  );
  change('Most robust', leaders(a, a.mostRobust), leaders(b, b.mostRobust));
  const baseline = (r: ResearchAssessment) =>
    r.baseline === null
      ? 'Unavailable'
      : r.baseline +
        ' ' +
        r.unit +
        (r.valuation ? ' (' + r.valuation.priceYear + ')' : '');
  change('Baseline', baseline(a), baseline(b));
  if (a.peatland || b.peatland) {
    const old = a.peatland;
    const current = b.peatland;
    const format = (value?: number) =>
      value?.toLocaleString('en-US') ?? 'Unavailable';
    change(
      'Health Facts edition',
      old?.edition.toString() ?? 'Unavailable',
      current?.edition.toString() ?? 'Unavailable',
    );
    change('Residents', format(old?.population), format(current?.population));
    change(
      'Avoided loss per resident (2015 USD)',
      old?.perResidentUSD.avoided ?? 'Unavailable',
      current?.perResidentUSD.avoided ?? 'Unavailable',
    );
    change(
      'Approximate national avoided loss (2015 USD)',
      format(old?.avoidedUSD),
      format(current?.avoidedUSD),
    );
    function opinion(p: typeof old) {
      const review = p?.review;
      return review?.state === 'recorded'
        ? 'National · ' +
            review.national +
            ', per resident · ' +
            review.perResident
        : (review?.state ?? 'None');
    }
    change('Submitted review', opinion(old), opinion(current));
    if (
      old &&
      current &&
      old.population !== current.population &&
      old.baselineUSD === current.baselineUSD &&
      old.avoidedUSD === current.avoidedUSD &&
      old.remainingUSD === current.remainingUSD
    )
      comparison.note =
        'The population release changed the per-resident calculation. The national loss estimates are unchanged.';
  }
  const response = (r: ResearchAssessment) => {
    const c = r.coverage?.articleComparison;
    if (!c) return 'None';
    return (
      c.intervention +
      ' · ' +
      c.verdict +
      (c.avoided === undefined
        ? ''
        : ' · ' +
          c.usual +
          ' versus ' +
          c.remaining +
          ' ' +
          c.measure.replaceAll('_', ' '))
    );
  };
  change('Article review', response(a), response(b));
  for (const id of new Set(
    [...a.candidates, ...b.candidates].map((c) => c.id),
  )) {
    const first = a.candidates.find((c) => c.id === id);
    const last = b.candidates.find((c) => c.id === id);
    function outcome(r: ResearchAssessment, c: typeof first) {
      if (!c) return 'Absent';
      const amount =
        c.avoided === null
          ? 'Unresolved'
          : c.avoided + ' ' + r.unit + ' avoided';
      const grid = c.cases.length
        ? c.passes +
          '/' +
          r.caseCount +
          ' met target, ' +
          c.unresolved +
          ' unresolved'
        : 'No cases';
      return [c.name, amount, grid, ...c.gaps.slice(0, 2)].join(' · ');
    }
    change('Option ' + id, outcome(a, first), outcome(b, last));
  }
  const differences = (l: string[], r: string[]) =>
    [...new Set(l)].filter((x) => !r.includes(x));
  const gapsA = differences(a.gaps, b.gaps);
  const gapsB = differences(b.gaps, a.gaps);
  if (gapsA.length || gapsB.length)
    change(
      'Differing evidence gaps',
      gapsA.slice(0, 3).join(' · ') || 'None',
      gapsB.slice(0, 3).join(' · ') || 'None',
    );
  return comparison;
}
