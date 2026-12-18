import { z } from 'zod';
import type { Artifact } from '../../../contracts/artifacts.js';
export { phaseoutQuestion } from './ambient-report.js';
import { phaseoutSources } from './phaseout-report.js';
import { original } from './materials.js';

const cells = z
  .object({
    scenario: z.string(),
    locator: z.string().min(1),
    value: z.number().positive(),
    lower: z.number().nonnegative(),
    upper: z.number().positive(),
  })
  .refine((v) => v.lower <= v.value && v.value <= v.upper);

function measure(
  source: (typeof phaseoutSources)[number],
  artifacts: readonly Artifact[],
) {
  const matches = artifacts.filter((a) => original(a)?.source_id === source.id);
  const file = matches[0];
  if (!file || matches.length !== 1 || file.producer.kind !== 'assignment')
    return;
  const data = original(file);
  if (
    !data?.excerpt ||
    data.source_url !== source.url ||
    data.raw_sha256 !== source.sha256 ||
    data.parser_version !== 'bmj-2019.v1'
  )
    return;
  try {
    const { scenario, locator, ...estimate } = cells.parse(
      JSON.parse(data.excerpt.text),
    );
    if (scenario !== source.scenario || locator !== data.excerpt.locator)
      return;
    return {
      estimate,
      sourceId: file.id,
      locator,
      scenario: source.scenario,
      assignment: file.assignment_id,
    };
  } catch {
    return;
  }
}

/** Compare reported PM2.5 burdens. Marginal intervals cannot bound the paired effect. */
export function phaseoutComparison(artifacts: readonly Artifact[]) {
  const [reference, ...alternatives] = phaseoutSources.map((source) =>
    measure(source, artifacts),
  );
  if (!reference?.assignment || reference.scenario !== 'ref') return;
  const baseline = reference.estimate;
  const levels = { noFFQ: 25, noFFH: 50, noFF: 100 } as const;
  const scenarios = [];
  for (const entry of alternatives) {
    if (
      !entry ||
      entry.assignment !== reference.assignment ||
      entry.scenario === 'ref'
    )
      return;
    const residual = entry.estimate;
    // Source cells are published in tenths. Subtract before rounding for display.
    const baseTenths = Math.round(baseline.value * 10);
    const delta = baseTenths - Math.round(residual.value * 10);
    scenarios.push({
      sourceId: entry.sourceId,
      phaseoutExposureBenefitPercent: levels[entry.scenario],
      residual,
      avoided: delta / 10,
      reductionPercent: (100 * delta) / baseTenths,
    });
  }
  if (scenarios.length !== 3) return;
  return {
    scientificallyQualified: false as const,
    sourceId: reference.sourceId,
    sourceUrl: 'https://www.bmj.com/content/383/bmj-2023-077784',
    locator: reference.locator,
    scope: 'Malaysia · 2019 · ambient PM2.5 · worldwide fossil fuel phaseout',
    row: {
      endpoint: 'mortality',
      label: 'Non-communicable diseases and lower respiratory infections',
      population:
        'Adults over 25 and children under five with lower respiratory infections',
      unit: 'estimated deaths',
      baseline,
      scenarios,
    },
    limitations: [
      'The three scenarios use shares of the exposure improvement from a global phaseout. They do not measure emissions cuts in Malaysia or haze from a particular fire.',
      'The published 95% intervals apply to individual burdens. A paired interval for avoided deaths requires joint uncertainty data.',
      'Local feasibility, costs and independent scientific review remain open.',
    ],
  };
}
