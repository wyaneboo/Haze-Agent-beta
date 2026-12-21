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
  const target = (result: ResearchAssessment) =>
    (result.targetRelation ? '>' : '') + result.targetPercent + '%';
  change('Minimum reduction', target(a), target(b));
  change(
    'Budget (MYR)',
    String(a.input.budgetMYR ?? 'Unspecified'),
    String(b.input.budgetMYR ?? 'Unspecified'),
  );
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
      'Approximate national baseline loss (2015 USD)',
      format(old?.baselineUSD),
      format(current?.baselineUSD),
    );
    change(
      'Approximate national remaining loss (2015 USD)',
      format(old?.remainingUSD),
      format(current?.remainingUSD),
    );
    change(
      'Approximate national avoided loss (2015 USD)',
      format(old?.avoidedUSD),
      format(current?.avoidedUSD),
    );
    change(
      'Approximate national reduction',
      old ? format(old.reductionPercent) + '%' : 'Unavailable',
      current ? format(current.reductionPercent) + '%' : 'Unavailable',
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
    function paired(result: ResearchAssessment) {
      const data = result.peatland?.paired;
      if (data?.state !== 'reported') return { release: data?.state ?? 'None' };
      return {
        sha256: result.input.evidence?.find(
          (pin) => pin.id === data.sourceIds[0],
        )?.sha256,
        release: data.issuedAt + ' · ' + data.draws + ' draws',
        avoided:
          format(data.minAvoidedUSD) + ' to ' + format(data.maxAvoidedUSD),
        reduction: data.minReduction + '% to ' + data.maxReduction + '%',
      };
    }
    const earlier = paired(a);
    const latest = paired(b);
    const beforePairs = comparison.rows.length;
    change('Supplied paired release', earlier.release, latest.release);
    // Interior draws can change without moving the extrema. A new artifact
    // ID for the same content, by itself, is not a change to the submission.
    if (earlier.sha256 && latest.sha256)
      change('Supplied paired input (SHA-256)', earlier.sha256, latest.sha256);
    change(
      'Supplied paired range of avoided losses (2015 USD)',
      earlier.avoided ?? 'Unavailable',
      latest.avoided ?? 'Unavailable',
    );
    change(
      'Supplied paired reduction range',
      earlier.reduction ?? 'Unavailable',
      latest.reduction ?? 'Unavailable',
    );
    if (
      old &&
      current &&
      old.baselineUSD === current.baselineUSD &&
      old.avoidedUSD === current.avoidedUSD &&
      old.remainingUSD === current.remainingUSD &&
      old.reductionPercent === current.reductionPercent
    ) {
      const populationChanged = old.population !== current.population;
      const pairsChanged = comparison.rows.length > beforePairs;
      if (populationChanged || pairsChanged)
        comparison.note =
          (populationChanged
            ? 'The population release changed the per-resident calculation. '
            : '') +
          (pairsChanged
            ? 'Submitted pairs leave the published national loss estimates unchanged.'
            : 'The national loss estimates are unchanged.');
    }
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
