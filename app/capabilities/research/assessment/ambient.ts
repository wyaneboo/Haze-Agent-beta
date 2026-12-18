import { z } from 'zod';
import type { Artifact } from '../../../contracts/artifacts.js';
import type { AssignmentDefinition } from '../../../orchestration/ports.js';
import { DAMAGE_DOCUMENT_ACQUIRE_TOOL } from '../../damage-evidence/tools.js';
import { exactEvidenceRef } from '../../damage-evidence-review/science.js';
import {
  ambientReportUrl,
  ambientReportSha256,
  ambientEndpoint,
} from './ambient-report.js';
import { original } from './materials.js';
import { phaseoutComparison, phaseoutQuestion } from './phaseout.js';
import { phaseoutSources } from './phaseout-report.js';

const cell = z
  .object({
    value: z.int().nonnegative(),
    lower: z.int().nonnegative(),
    upper: z.int().nonnegative(),
  })
  .refine((v) => v.lower <= v.value && v.value <= v.upper);
const table = z.object({
  sha256: z.literal(ambientReportSha256),
  sourceUrl: z.literal(ambientReportUrl),
  scope: z.string(),
  locator: z.string(),
  scientificallyQualified: z.literal(false),
  limitations: z.array(z.string()),
  rows: z
    .array(
      z.object({
        endpoint: z.string(),
        label: z.string(),
        population: z.string(),
        unit: z.string(),
        pollutant: z.literal('PM2.5'),
        baseline: cell,
        scenarios: z
          .array(
            z.object({
              year: z.union([z.literal(2005), z.literal(2021)]),
              limit: z.number().positive(),
              residual: cell,
              avoided: z.int(),
              reductionPercent: z.number().finite(),
            }),
          )
          .min(1)
          .max(2),
      }),
    )
    .length(5),
});

export function ambientComparison(
  question: string,
  category: string,
  artifacts: readonly Artifact[],
) {
  if (phaseoutQuestion(question, category))
    return phaseoutComparison(artifacts);
  const endpoint = ambientEndpoint(question, category);
  if (!endpoint) return;
  const sources = artifacts.filter(
    (a) => original(a)?.source_id === 'crea-malaysia-2019',
  );
  const source = sources[0];
  if (sources.length !== 1 || !source || source.producer.kind !== 'assignment')
    return;
  const capture = original(source);
  if (
    !capture?.excerpt ||
    capture.source_url !== ambientReportUrl ||
    capture.raw_sha256 !== ambientReportSha256 ||
    capture.parser_version !== 'crea-malaysia-2019.v1'
  )
    return;
  let parsed;
  try {
    parsed = table.safeParse(JSON.parse(capture.excerpt.text));
  } catch {
    return;
  }
  if (!parsed.success) return;
  const { rows, ...description } = parsed.data;
  const row = rows.find((r) => r.endpoint === endpoint);
  if (
    !row ||
    !row.baseline.value ||
    !row.scenarios.every(
      (s) =>
        s.residual.value + s.avoided === row.baseline.value &&
        Math.abs(
          s.reductionPercent -
            100 * (1 - s.residual.value / row.baseline.value),
        ) < 1e-9,
    )
  )
    return;
  return { ...description, row, sourceId: source.id };
}

export const ambientAssignment: AssignmentDefinition = {
  id: 'research.ambient',
  version: 'ambient-2019.v2',
  capability: 'damage-evidence-research',
  agent: 'HazeOps',
  tools: [DAMAGE_DOCUMENT_ACQUIRE_TOOL],
  instructions:
    'Read the registered annual exposure scenarios for Malaysia. Retain every matching original and its table for the requested comparison.',
  async execute(services) {
    const { question, category } = z
      .object({ question: z.string(), category: z.string() })
      .parse(services.input);
    const phaseout = phaseoutQuestion(question, category);
    if (!phaseout && !ambientEndpoint(question, category))
      throw new Error('No matching annual ambient exposure scenario.');
    const sourceIds = phaseout
      ? phaseoutSources.map((source) => source.id)
      : ['crea-malaysia-2019'];
    const saved: Artifact[] = [];
    const unavailable: string[] = [];
    for (const source_id of sourceIds) {
      services.context.signal.throwIfAborted();
      let content;
      try {
        content = await services.tool(DAMAGE_DOCUMENT_ACQUIRE_TOOL, {
          source_id,
          selection: { period: { start: '2019-01-01', end: '2019-12-31' } },
        });
      } catch (error) {
        services.context.signal.throwIfAborted();
        if (
          error instanceof Error &&
          ('code' in error || error.message === 'deadline_exceeded')
        )
          throw error;
        unavailable.push(
          'Could not retrieve the registered original for ' + source_id + '.',
        );
        continue;
      }
      services.context.signal.throwIfAborted();
      saved.push(
        services.save('damage.evidence.capture', content, {
          evidence_origin: 'external_source',
        }),
      );
    }
    if (unavailable.length)
      saved.push(services.save('evidence.gap', { gaps: unavailable }));
    const comparison = ambientComparison(question, category, saved);
    return {
      status: 'completed',
      outputs: saved.map((source) => exactEvidenceRef(source)),
      summary: comparison
        ? 'Retained a published conditional exposure comparison.'
        : 'The retained report needs source verification.',
      support: 'partial',
      uncertainty: [
        ...unavailable,
        'Historical exposure scenarios require a separate implementation study and review.',
      ],
    };
  },
};
