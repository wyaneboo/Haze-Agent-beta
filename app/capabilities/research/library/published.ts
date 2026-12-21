import type { LibraryEntry } from '../library.js';
import type { Investigation } from '../repository.js';

// These are published counterfactuals. They carry no local case score or plan.
export function publishedScenarios(
  summary: LibraryEntry,
  item: Investigation,
): LibraryEntry[] {
  const result = item.assessment;
  if (
    !result ||
    result.synthetic ||
    summary.synthetic ||
    result.baseline !== null ||
    result.manifest ||
    result.candidates.length
  )
    return [];
  const conditional: LibraryEntry = {
    ...summary,
    status: 'gap',
    geography: 'Malaysia',
    verification: ['conditional'],
    caseCount: 0,
  };
  const originals = (ids: string[]) => {
    const refs = [...new Set(ids)].map((id) =>
      item.sources.find((s) => s.id === id),
    );
    return refs.every((ref) => ref !== undefined) ? refs : undefined;
  };
  const article = result.coverage?.articleComparison;
  if (article) {
    const sources = originals([article.sourceId, article.reviewId]);
    const reading = result.coverage?.readings?.find(
      (r) => r.sourceId === article.sourceId && r.scenario === 'usual',
    );
    if (
      !result.screening ||
      article.verdict !== 'applicable' ||
      article.avoided === undefined ||
      sources?.length !== 2 ||
      !reading
    )
      return [];
    const unit = article.measure.replaceAll('_', ' ');
    return [
      {
        ...conditional,
        sources,
        unit,
        id: item.id + '/simulation/article',
        kind: 'simulation',
        geography: reading.geography,
        episode: [reading.mentionedMonth, reading.year]
          .filter(Boolean)
          .join(' '),
        intervention: article.intervention,
        mechanism: article.intervention,
        projectedResult:
          'Conditional · ' +
          article.usual +
          ' under usual conditions, ' +
          article.remaining +
          ' with intervention. Signed difference ' +
          article.avoided +
          ' ' +
          unit +
          '. No paired uncertainty.',
        summary:
          'Reported counts · ' +
          article.intervention +
          ' · ' +
          reading.geography +
          ' · ' +
          reading.year +
          '. Reviewer identity unverified. No operational recommendation.',
      },
    ];
  }
  const p = result.peatland;
  if (p) {
    const ids = Object.values(p.sourceIds);
    const sources = originals([
      ...ids,
      ...(p.review?.sourceIds ?? []),
      ...(p.paired?.sourceIds ?? []),
    ]);
    if (!sources || new Set(ids).size !== 5) return [];
    const verdict =
      p.review?.state === 'recorded'
        ? 'Submitted review (identity and independence unverified) · national estimate ' +
          p.review.national +
          ', per-resident figure ' +
          p.review.perResident +
          '. '
        : p.review
          ? 'Review status · ' + p.review.state + '. '
          : 'Independent review pending. ';
    const pairs =
      p.paired?.state === 'reported'
        ? 'Separate submission of ' +
          p.paired.draws +
          ' paired draws (unverified). '
        : p.paired
          ? 'Paired submission status · ' + p.paired.state + '. '
          : '';
    const entry: LibraryEntry = {
      ...conditional,
      sources,
      episode: 'August–October 2015',
      population: 'Malaysian residents · Health Facts ' + p.edition,
      unit: '2015 USD',
      mechanism: 'peatland restoration',
      intervention:
        'Prior restoration of 2.49 million hectares in Sumatra and Kalimantan',
      projectedResult:
        verdict +
        pairs +
        'About ' +
        p.reductionPercent.toFixed(1) +
        '% lower modelled health losses, USD ' +
        (p.avoidedUSD / 1e6).toFixed(0) +
        ' million or USD ' +
        p.perResidentUSD.avoided +
        ' per resident (Health Facts ' +
        p.edition +
        ').',
    };
    return [
      {
        ...entry,
        id: item.id + '/action/peatland',
        kind: 'action',
        summary:
          'Malaysia, 2015 · Conditional proposal for prior peatland restoration in Sumatra and Kalimantan. The study used protected areas as a proxy. No local plan has been verified.',
      },
      {
        ...entry,
        id: item.id + '/simulation/peatland',
        kind: 'simulation',
        summary:
          'Malaysia, 2015 · Published peatland restoration simulation for health losses. Figure 5 gives approximate 2015 USD values without paired uncertainty. ' +
          pairs +
          'These values cannot establish deaths avoided.',
      },
    ];
  }
  const a = result.ambient;
  if (!a) return [];
  const { row } = a;
  return row.scenarios.flatMap((scenario, index): LibraryEntry[] => {
    const sources = originals([
      a.sourceId,
      ...('sourceId' in scenario ? [scenario.sourceId] : []),
    ]);
    if (!sources) return [];
    const mechanism =
      'year' in scenario
        ? 'WHO ' + scenario.year + ' guideline of ' + scenario.limit + ' µg/m³'
        : scenario.phaseoutExposureBenefitPercent +
          '% of the exposure reduction from a global fossil fuel phaseout';
    return [
      {
        ...conditional,
        id: item.id + '/simulation/ambient-' + index,
        kind: 'simulation',
        sources,
        population: row.population,
        episode: '2019',
        unit: row.unit,
        mechanism,
        summary:
          'Malaysia, 2019 · Published conditional ambient PM2.5 simulation for ' +
          row.label +
          ' under ' +
          mechanism +
          '. No verified local intervention.',
        projectedResult:
          scenario.avoided +
          ' ' +
          row.unit +
          ' avoided (' +
          scenario.reductionPercent.toFixed(2) +
          '% reduction), ' +
          scenario.residual.value +
          ' remaining from ' +
          row.baseline.value +
          '.',
      },
    ];
  });
}
