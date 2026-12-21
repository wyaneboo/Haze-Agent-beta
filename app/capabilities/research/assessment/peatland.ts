import { z } from 'zod';
import type { Artifact } from '../../../contracts/artifacts.js';
import type { AssignmentDefinition } from '../../../orchestration/ports.js';
import {
  malaysia2015Manifest,
  malaysia2015Sources,
} from '../../damage-evidence/malaysia-2015.js';
import { contractHash } from '../../../contracts/json.js';
import {
  peatlandDecisionSchema,
  peatlandPairsSchema,
  peatlandPairsVersion,
  type PairedSummary,
  peatlandReviewVersion,
  type PeatlandReview,
} from '../../../contracts/peatland-review.js';
import {
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../damage-evidence/tools.js';
import { exactEvidenceRef } from '../../damage-evidence-review/science.js';
import { original } from './materials.js';
import {
  actionRequest,
  invalidComparisonConstraints,
  normaliseOptimisationIntent,
  targetPattern,
} from './constraints.js';
import {
  studyFigure,
  thesisFigure,
} from '../../damage-evidence/malaysia-figures.js';
import { exact, fraction } from './exact.js';
import { EXACT_DECIMAL_SCALE } from '../../damage-reduction-planning/exact-comparison.js';

export const malaysia2015Question =
  'How could Malaysia have reduced health losses from haze in 2015?';

const vocabulary = new Set(
  'a about affected all an annual annualized as assess at attributable avoid avoided baseline be been benefit benefits burden by can case compare comparison cost costs could damage did due during economic estimate estimated estimates evidence exposure fewer fire fires for from goal had has have haze health historical how if impact impacts in is least loss losses malaysia malaysian many million monetary much national nationwide of on or outcome outcomes peat peatland peatlands per please pollution potential prevent prevented price proposal proposals published reduce reduced reduction reductions reference report research resident residents restoration restored restoring results risk scenario scenarios season smoke target that the their this to under usd using valuation value was we were what which with without would year'.split(
    ' ',
  ),
);

/** No transposition to a shorter episode, locality, death count or medical bill. */
export function peatlandQuestion(question: string, category: string) {
  if (category !== 'public_health' || invalidComparisonConstraints(question))
    return false;
  const text = normaliseOptimisationIntent(question.normalize('NFKC'))
    .toLowerCase()
    .replace(/[’']s\b/g, '');
  if (
    !/\bmalaysian?\b/.test(text) ||
    !/\b2015\b/.test(text) ||
    !/\b(?:haze|fires?)\b/.test(text) ||
    !/\bhealth\b/.test(text) ||
    !/\b(?:loss(?:es)?|costs?|valuation|damage|value)\b/.test(text)
  )
    return false;
  // Beneficiaries are in Malaysia. The published intervention was in Indonesia.
  if (
    /\bwithout\b/.test(text.replace(/\bwith and without\b/, 'with')) ||
    /\b(?:malaysian? (?:peat|restor)|(?:restoration|restor(?:ed|ing)(?: (?:the )?peat(?:lands?)?)?|peat(?:lands?)?) (?:in |of )?malaysia\b)/.test(
      text,
    )
  )
    return false;
  const remaining = text
    .trimStart()
    .replace(actionRequest, '')
    .replace(
      /\b(restoring|restoration of) 2\.49 million hectares(?: of peatlands?)? in (?:sumatra and kalimantan|kalimantan and sumatra)\b/,
      'peatland restoration',
    )
    .replace(
      /\b(peat(?:land)? restoration|restoring peatlands?) in (?:indonesia|sumatra and kalimantan|kalimantan and sumatra)\b/,
      '$1',
    )
    .replace(/\b2015\b/, ' ')
    .replace(/\baug(?:ust)?\s*(?:to|through|[-–—])\s*oct(?:ober)?\b/, ' ')
    .replace(targetPattern, ' ')
    .replace(/\b(?:fire )?pm\s*2\.?5\b/, ' ');
  return remaining
    .split(/[\s,.:?!()/-]+/)
    .every((word) => !word || vocabulary.has(word));
}

// Verified transcription of Kiely et al. p. 2 and the embedded image of Fig. 5
// at x=911. The protected-area proxy and the chart digitisation limit precision.
export function nationalHealthLoss() {
  const baselineUSD = 1_300_000_000;
  const { segment: segmentPixels, scale: tickDistance } = studyFigure;
  const avoidedUSD =
    Math.round((segmentPixels * 4_000_000_000) / tickDistance / 10_000_000) *
    10_000_000;
  return {
    baselineUSD,
    remainingUSD: baselineUSD - avoidedUSD,
    avoidedUSD,
    reductionPercent: (100 * avoidedUSD) / baselineUSD,
  };
}

// Test the resolution of the printed inputs only. Each endpoint can move
// half a pixel. The text reports the baseline to the nearest USD 0.1 billion.
export function chartPrecision(
  targetPercent: number,
  relation?: 'greater_than',
) {
  const { segment, scale } = studyFigure;
  const low = (segment - 1) * 4000;
  const high = (segment + 1) * 4000;
  const lowDenominator = (scale + 1) * 1350;
  const highDenominator = (scale - 1) * 1250;
  const target = exact(fraction(targetPercent))!;
  const meets = (numerator: number, denominator: number) => {
    const delta =
      BigInt(numerator) * EXACT_DECIMAL_SCALE - BigInt(denominator) * target;
    return relation ? delta > 0n : delta >= 0n;
  };
  const outcome = meets(low, lowDenominator)
    ? ('above' as const)
    : meets(high, highDenominator)
      ? ('sensitive' as const)
      : ('below' as const);
  const rangeOverlap =
    (segment - 1) * (thesisFigure.scale - 1) <=
      (thesisFigure.segment + 1) * (scale + 1) &&
    (thesisFigure.segment - 1) * (scale - 1) <=
      (segment + 1) * (thesisFigure.scale + 1);
  return {
    method: 'chart-resolution.v1' as const,
    study: { ...studyFigure },
    thesis: { ...thesisFigure },
    rangeOverlap,
    lowerPercent: (100 * low) / lowDenominator,
    upperPercent: (100 * high) / highDenominator,
    outcome,
  };
}

const checks = [
  [
    'study',
    'Locate the Malaysian baseline and the restoration scenario',
    'Only Malaysia’s health segment of Figure 5 belongs in the comparison.',
  ],
  [
    'supplement',
    'Check the population and country allocation',
    'Regional DALYs cannot be assigned to Malaysia.',
  ],
  [
    'review',
    'Check the peer review decisions',
    'A recommendation for publication leaves application-specific approval open.',
  ],
  [
    'thesis',
    'Compare the earlier analysis with the publication',
    'Changes to total regional losses do not revise the Malaysian health baseline.',
  ],
  [
    'population',
    'Identify the 2015 resident denominator',
    'Only per-resident values use this auxiliary series.',
  ],
] as const;
type Role = (typeof checks)[number][0];
const period = { start: '2015-01-01', end: '2015-12-31' };

function matched(artifacts: readonly Artifact[], role: Role) {
  const id = 'my-2015-' + role;
  const matches = artifacts.filter((a) => original(a)?.source_id === id);
  const artifact = matches[0];
  if (!artifact || matches.length !== 1) return;
  const record = original(artifact);
  if (!record || record.parser_version !== 'my-2015.v1') return;
  const source = malaysia2015Sources.find(
    (s) =>
      s.id === id &&
      s.url === record.source_url &&
      s.sha256 === record.raw_sha256,
  );
  if (!source) return;
  const watcher =
    role === 'population' &&
    artifact.producer.kind === 'service' &&
    artifact.producer.id === 'damage-evidence-maintenance';
  if (!watcher && artifact.producer.kind !== 'assignment') return;
  if (role === 'population') {
    const [row] = record.normalized_values;
    if (
      !source.edition ||
      record.stage !== 'validated' ||
      record.normalized_values.length !== 1 ||
      row?.input !== 'population' ||
      row.unit !== 'people' ||
      row.geography.level !== 'country' ||
      row.geography.name !== 'Malaysia' ||
      row.period.start !== period.start ||
      row.period.end !== period.end ||
      row.value !== (source.edition === 2016 ? 30485200 : 31186100)
    )
      return;
  } else if (!record.excerpt?.text) return;
  return { artifact, record, source };
}

// These pinned transcriptions have a different geographic scope and endpoint
// from the national valuation. Keep this comparison outside the assessment,
// target, review verdict and ranking, including when reopening older records.
export function regionalMortalityCheck(
  artifacts: readonly Artifact[],
  sourceIds: Record<Role, string>,
) {
  for (const role of ['thesis', 'study', 'supplement'] as const) {
    const input = matched(artifacts, role);
    if (!input || input.artifact.id !== sourceIds[role]) return;
  }
  // Thesis, Appendix A.7, Table A.2 (PDF pp. 202–204). Each meteorology
  // setting has its own no-fire reference.
  const baseline = (with_fires: number, no_fires: number) => ({
    with_fires,
    no_fires,
    attributable: with_fires - no_fires,
  });
  const monthly = baseline(369294, 325253);
  const fortnightly = baseline(329178, 273359);
  // The article (pp. 5, 7) and Table S5 use the latter baseline.
  // Table S5 estimates avoided deaths from a linear emissions relationship.
  const intervention = (remaining: number) => ({
    remaining,
    avoided: fortnightly.attributable - remaining,
  });
  return {
    method: 'kiely-regional-mortality.v1',
    geography: 'Equatorial Asia',
    year: 2015,
    unit: 'modeled deaths',
    monthly,
    fortnightly,
    restoration: intervention(43905),
    approximation: intervention(43530),
    ranking_eligible: false,
  } as const;
}

/** Routing by envelope is separate from validating the contents. A malformed
 * form must lead to a visible gap without suppressing the published evidence. */
function isSubmission(a: Artifact, version: string) {
  const { content } = a;
  return (
    a.kind === 'source.import' &&
    a.producer.kind === 'user' &&
    !!content &&
    typeof content === 'object' &&
    !Array.isArray(content) &&
    content.schema_version === version
  );
}

export function isPeatlandInput(a: Artifact) {
  return (
    isSubmission(a, peatlandReviewVersion) ||
    isSubmission(a, peatlandPairsVersion)
  );
}

function originalSubmission(a: Artifact) {
  return (
    a.evidence_origin === 'user_supplied' &&
    a.producer.id === a.identity.principal &&
    a.media_type === 'application/json' &&
    !!a.original_byte_sha256 &&
    !a.dependencies.length &&
    a.sha256 === contractHash(a.content)
  );
}

// Report the observed spread of paired differences. These are neither
// independent approvals nor draws from the operational readiness grid.
export function pairedLosses(
  artifacts: readonly Artifact[],
  now: number,
): PairedSummary | undefined {
  const records = artifacts.filter((a) =>
    isSubmission(a, peatlandPairsVersion),
  );
  const [first] = records;
  if (!first) return;
  const sourceIds = records.map((a) => a.id);
  if (records.length !== 1) return { state: 'conflict', sourceIds };
  const parsed = peatlandPairsSchema.safeParse(first.content);
  if (
    !parsed.success ||
    !originalSubmission(first) ||
    !malaysia2015Sources.some(
      (s) => s.id === 'my-2015-study' && s.sha256 === parsed.data.study_sha256,
    ) ||
    !(
      Date.parse(parsed.data.issued_at) <=
      Math.min(now, Date.parse(first.created_at))
    )
  )
    return { state: 'invalid', sourceIds };
  const { draws, issued_at } = parsed.data;
  const avoided = draws.map((d) => d.baseline - d.remaining);
  const percentages = draws.map(
    (d) => ((d.baseline - d.remaining) * 100) / d.baseline,
  );
  return {
    state: 'reported',
    sourceIds,
    draws: draws.length,
    issuedAt: issued_at,
    minAvoidedUSD: Math.min(...avoided),
    maxAvoidedUSD: Math.max(...avoided),
    minReduction: Math.min(...percentages),
    maxReduction: Math.max(...percentages),
  };
}

// A different filename, row order or issue date alone does not change the
// evidence. Compare the two arms within each draw, including interior values.
export function samePairedDraws(previous: Artifact, next: Artifact) {
  const a = peatlandPairsSchema.parse(previous.content).draws;
  const b = peatlandPairsSchema.parse(next.content).draws;
  if (a.length !== b.length) return false;
  const rows = new Map(a.map((row) => [row.id, row]));
  return b.every(({ id, baseline, remaining }) => {
    const before = rows.get(id);
    return before?.baseline === baseline && before.remaining === remaining;
  });
}

export function peatlandReview(
  artifacts: readonly Artifact[],
  edition: 2016 | 2017,
  now: number,
): PeatlandReview | undefined {
  const forms = artifacts.filter((a) => isSubmission(a, peatlandReviewVersion));
  const first = forms[0];
  if (!first) return;
  const sourceIds = forms.map((a) => a.id);
  if (forms.length !== 1) return { state: 'conflict', sourceIds };
  const parsed = peatlandDecisionSchema.safeParse(first.content);
  if (!parsed.success || !originalSubmission(first))
    return { state: 'invalid', sourceIds };
  const record = parsed.data;
  const decided = Date.parse(record.decided_at);
  const expiry = Date.parse(record.expires_at);
  if (!(
    decided <= now &&
    decided <= Date.parse(first.created_at) &&
    expiry > decided
  ))
    return { state: 'invalid', sourceIds };
  if (expiry <= now) return { state: 'expired', sourceIds };
  // Bind to publisher bytes and the immutable case. Capture IDs change when
  // the same release is reacquired. Never transfer a decision across releases.
  if (
    record.edition !== edition ||
    record.sha256.manifest !== malaysia2015Manifest.sha256 ||
    !checks.every(([role]) =>
      malaysia2015Sources.some(
        (s) =>
          s.id === 'my-2015-' + role &&
          s.sha256 === record.sha256[role] &&
          (role !== 'population' ||
            (s.edition === edition &&
              s.record.sha256 === record.sha256.population_record)),
      ),
    )
  )
    return { state: 'mismatch', sourceIds };
  return {
    state: 'recorded',
    sourceIds,
    national: record.national.verdict,
    perResident: record.per_resident.verdict,
    decidedAt: record.decided_at,
    expiresAt: record.expires_at,
  };
}

export function peatlandComparison(
  artifacts: readonly Artifact[],
  now: number,
  precisionTarget?: number,
  targetRelation?: 'greater_than',
) {
  const sources = {} as Record<Role, string>;
  for (const [role] of checks) {
    const match = matched(artifacts, role);
    if (!match) return;
    sources[role] = match.artifact.id;
  }
  const denominator = matched(artifacts, 'population')!;
  const population = denominator.record.normalized_values[0]!.value;
  const edition = denominator.source.edition!;
  const review = peatlandReview(artifacts, edition, now);
  const paired = pairedLosses(artifacts, now);
  const national = nationalHealthLoss();
  const rate = (amount: number) => (amount / population).toFixed(2);
  return {
    ...national,
    ...(precisionTarget === undefined
      ? {}
      : { precision: chartPrecision(precisionTarget, targetRelation) }),
    ...(review ? { review } : {}),
    ...(paired ? { paired } : {}),
    population,
    edition,
    perResidentUSD: {
      baseline: rate(national.baselineUSD),
      remaining: rate(national.remainingUSD),
      avoided: rate(national.avoidedUSD),
    },
    sourceIds: sources,
    scientificallyQualified: false as const,
    limitations: [
      'Annualized fire PM2.5 exposure represents long-term health loss, including disability. The baseline includes fires outside Indonesia.',
      'The 2015 USD 4,710 value per DALY was transferred from Indonesia. It may understate Malaysian losses.',
      'Restoration was simulated using protected areas as a proxy. Actual fire risk could differ.',
      'Figure 5 supports an approximate value only. No Malaysia-specific paired uncertainty interval was published.',
      'The population release affects only the supplementary per-resident calculation. The study used gridded population.',
      'Reference 97 names GPWv4 Population Count, but its DOI (10.7927/H4NP22DQ) identifies Population Density. Confirm which grid was used and how people per cell were calculated before reconstructing the effect.',
    ],
  };
}

export const peatlandAssignment: AssignmentDefinition = {
  id: 'research.peatland',
  version: 'my-2015.v1',
  agent: 'HazeOps',
  capability: 'damage-evidence-research',
  instructions:
    'Verify the Malaysian 2015 fire-season health valuation, restoration scenario, publication history and the separate resident denominator.',
  tools: [DAMAGE_DOCUMENT_ACQUIRE_TOOL, DAMAGE_DATA_ACQUIRE_TOOL],
  async execute(services) {
    const scope = z
      .object({
        question: z.string(),
        category: z.string(),
        deadline: z.number(),
        maxIterations: z.int(),
        iterationsUsed: z.int().default(0),
      })
      .parse(services.input);
    if (!peatlandQuestion(scope.question, scope.category))
      throw new Error('No matching national comparison.');
    const inputs = [...services.context.inputs];
    const outputs = [];
    const steps = [];
    for (const [role, action, rationale] of checks) {
      services.context.signal.throwIfAborted();
      if (
        steps.length >= scope.maxIterations - scope.iterationsUsed ||
        Date.now() >= scope.deadline
      )
        break;
      let found = matched(inputs, role);
      if (!found) {
        let content;
        try {
          content = await services.tool(
            role === 'population'
              ? DAMAGE_DATA_ACQUIRE_TOOL
              : DAMAGE_DOCUMENT_ACQUIRE_TOOL,
            {
              source_id: 'my-2015-' + role,
              selection: { period },
            },
          );
        } catch (error) {
          services.context.signal.throwIfAborted();
          if (
            error instanceof Error &&
            ('code' in error || error.message === 'deadline_exceeded')
          )
            throw error;
          steps.push({
            action,
            rationale,
            result:
              'The registered ' +
              role +
              ' original is missing, changed or unavailable. Verify the source before proceeding.',
            sources: [],
          });
          break;
        }
        services.context.signal.throwIfAborted();
        const artifact = services.save('damage.evidence.capture', content, {
          evidence_origin: 'external_source',
        });
        outputs.push(exactEvidenceRef(artifact));
        inputs.push(artifact);
        found = matched(inputs, role);
      }
      steps.push({
        action,
        rationale,
        result: found
          ? found.source.locator
          : 'The exact source version could not be confirmed.',
        sources: found ? [found.artifact.id] : [],
      });
      if (!found) break;
    }
    const ids = new Set(steps.flatMap((s) => s.sources));
    if (steps.length)
      outputs.push(
        exactEvidenceRef(
          services.save(
            'research.acquisition',
            {
              schema_version: 'haze.research.acquisition.v1',
              steps,
            },
            {
              evidence_origin: 'derived',
              dependencies: inputs
                .filter((a) => ids.has(a.id))
                .map(exactEvidenceRef),
            },
          ),
        ),
      );
    if (!outputs.length)
      outputs.push(
        exactEvidenceRef(
          services.save('evidence.gap', {
            gaps: ['The retrieval window ended.'],
          }),
        ),
      );
    return {
      status: 'completed',
      support: 'partial',
      outputs,
      summary:
        'Checked ' +
        ids.size +
        ' of the five required original records for this release.',
      uncertainty: [
        'The journal review applies to publication. The project-specific review remains open.',
      ],
    };
  },
};
