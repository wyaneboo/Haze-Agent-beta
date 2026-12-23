import { z } from 'zod';
import { projectFailure, taskMessage } from './research-failure.js';
import { artifactRefSchema } from './artifacts.js';
import { timestampSchema } from './common.js';
import {
  categorySchema,
  settingsSchema,
  researchAdvanceTarget,
  researchRunNextTarget,
  researchReplacementTarget,
} from './research.js';
import {
  pairedSummarySchema,
  peatlandReviewSchema,
} from './peatland-review.js';
import { articleReviewSubjectSchema } from './research-article-review.js';
import { operationalFeasibilitySchema } from './research-evidence.js';

// Read projections intentionally allow additional persisted fields and older
// investigations that predate evidence coverage and shared objection clocks.
const text = z.string();
const strings = z.array(text);
const count = z.int().nonnegative();
// Reported numbers remain separate from validated measurements and scores.
export const reportedQuantitySchema = z
  .object({
    state: z.literal('needs_review'),
    method: z.literal('reported-quantity.v1'),
    sourceId: z.uuid(),
    rawSha256: z.string().regex(/^[a-f0-9]{64}$/),
    locator: text.min(1),
    geography: text.min(1),
    year: z.int().min(1900).max(2099),
    mentionedMonth: z
      .enum([
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December',
      ])
      .optional(),
    excess: z.literal(true).optional(),
    intervention: text.min(1).max(60).optional(),
    citation: text.optional(),
    measure: z.enum([
      'deaths',
      'hospital_admissions',
      'lost_workdays',
      'valued_health_loss_usd',
    ]),
    scenario: z.enum(['usual', 'intervention', 'unspecified']),
    value: count,
    interval: z
      .object({ level: z.literal(95), lower: count, upper: count })
      .optional(),
  })
  .refine(
    ({ value, interval }) =>
      !interval || (interval.lower <= value && value <= interval.upper),
  );
export type ReportedQuantity = z.infer<typeof reportedQuantitySchema>;
export const primaryStudySchema = z
  .object({
    state: z.literal('needs_review'),
    sourceId: z.uuid(),
    supplementId: z.uuid(),
    citationSourceId: z.uuid(),
    year: z.literal(2015),
    value: count,
    lower: count,
    upper: count,
    locator: text.min(1),
    supplementLocator: text.min(1),
    exposure: text.min(1),
    population: text.min(1),
    doi: text.min(1),
  })
  .refine(
    (s) =>
      s.lower <= s.value &&
      s.value <= s.upper &&
      new Set([s.sourceId, s.supplementId, s.citationSourceId]).size === 3,
  );
export const publicationArchiveSchema = z.object({
  download_url: z.url(),
  pmcid_version: text,
  metadata_url: z.url(),
  license_code: text,
  metadata_sha256: text.regex(/^[a-f0-9]{64}$/),
});
const budget = z.object({
  limit: count,
  charged: count,
  reserved: count,
  available: count,
});
// Safe display fields for new investigations. Provider credentials, URL and
// the full execution snapshot stay on the server.
const managerModelSchema = z.strictObject({
  provider: z.enum([
    'ollama',
    'nvidia',
    'openai',
    'openai-compatible',
    'nightshift',
    'offline',
    'injected',
    'fixture',
    'replay',
    'unavailable',
  ]),
  model: z.string().max(256).nullable(),
  connection: z.enum(['network', 'loopback']).optional(),
});
export type ManagerModel = z.infer<typeof managerModelSchema>;
export const researchStatusSchema = z.object({
  state: z.enum(['stopped', 'running', 'paused']),
  mode: text,
  manager_models: z
    .strictObject({
      scheduled: managerModelSchema,
      one_off: managerModelSchema,
      ordinary: managerModelSchema.optional(),
    })
    .optional(),
  discovery_provider: z
    .enum(['tavily', 'europepmc', 'unconfigured'])
    .optional(),
  local_cases: z
    .array(z.object({ category: categorySchema, question: text }))
    .optional(),
  revision: count,
  settings_revision: count,
  settings: settingsSchema,
  defaults: settingsSchema,
  last_activity: timestampSchema.nullable(),
  next_due: timestampSchema.nullable(),
  run_next: researchRunNextTarget
    .extend({ category: categorySchema })
    .optional(),
  reason: text,
  backlog: count,
  active: count,
  owned_work: z
    .array(
      z.object({
        task_id: text,
        category: categorySchema,
        status: text,
        parked: z.boolean(),
        advance: researchAdvanceTarget.extend({ reason: text }).optional(),
      }),
    )
    .max(20)
    .optional(),
  remote_pending: strings,
  remote_attempts: z
    .array(
      z.object({
        task_id: text,
        state: z.enum(['pending', 'unknown']),
        paused: z.boolean(),
        replacement: researchReplacementTarget
          .extend({ question: text })
          .optional(),
        replacement_authorised: z.literal(true).optional(),
      }),
    )
    .optional(),
  categories: z.record(text, z.number()),
  budget: z.object({
    model_calls: budget,
    searches: budget,
    tool_calls: budget,
    reset_at: timestampSchema,
    minimum: z.object({
      max_model_calls: count,
      max_tool_calls: count,
      max_searches: count.optional(),
    }),
  }),
});

const objective = z.object({
  id: text,
  question: text,
  category: categorySchema,
  origin: z.enum(['user', 'autonomous']),
  ongoing: z.boolean(),
  revision: count,
  status: text,
  task_id: text.nullable(),
  investigation_id: text.nullable(),
  next_due: timestampSchema.nullable(),
  reason: text.transform(taskMessage),
  updated_at: timestampSchema,
});
export const researchObjectivesSchema = z.object({
  items: z.array(objective),
  total: count,
});

const investigation = z.object({
  id: text,
  objective_id: text,
  objective_revision: count,
  task_id: text,
  run_id: text,
  trigger: text,
  status: text,
  started_at: timestampSchema,
  finished_at: timestampSchema.nullable(),
  summary: text,
  failure: z.object({ code: text, message: text }).optional(),
  gaps: strings,
  current: z.boolean(),
  predecessor: text.nullable(),
  settings_revision: count,
});
export const researchHistorySchema = z.object({
  items: z.array(investigation.transform((item) => projectFailure(item))),
  total: count,
});

const candidate = z.object({
  id: text,
  name: text,
  action: text,
  owner: text,
  trigger: text,
  uptake: text.nullable(),
  costMYR: text,
  feasibility: operationalFeasibilitySchema.optional(),
  approvals: strings,
  adverseEffects: strings,
  constraints: strings,
  dependencies: strings,
  sourceIds: strings,
  assumptions: strings,
  remaining: text.nullable(),
  avoided: text.nullable(),
  netBenefitMYR: text.nullish(),
  breakEvenUptake: text.nullish(),
  independentlyChecked: z.boolean(),
  claim: text,
  centralPercent: z.number().nullable(),
  worstPercent: z.number().nullable(),
  passes: count,
  unresolved: count,
  robust: z.boolean(),
  gaps: strings,
  version: count,
  cases: z
    .array(
      z.object({
        id: text,
        remaining: text.nullable(),
        met: z.boolean().nullable(),
      }),
    )
    .max(100),
});
const objections = z.array(
  z.object({
    candidate: text,
    version: count,
    reviewer: text,
    reason: text,
    state: text,
  }),
);

const estimate = z
  .object({
    value: z.number(),
    lower: z.number(),
    upper: z.number(),
  })
  .refine(({ value, lower, upper }) => lower <= value && value <= upper);
const ambient = z.object({
  sourceId: text,
  sourceUrl: z.url({ protocol: /^https?$/ }),
  locator: text,
  scope: text,
  row: z.object({
    endpoint: text,
    label: text,
    population: text,
    unit: text,
    baseline: estimate,
    scenarios: z.array(
      z.union([
        z.object({
          year: z.int(),
          limit: z.number(),
          residual: estimate,
          avoided: z.number(),
          reductionPercent: z.number(),
        }),
        z.object({
          phaseoutExposureBenefitPercent: z.union([
            z.literal(25),
            z.literal(50),
            z.literal(100),
          ]),
          sourceId: text,
          residual: estimate,
          avoided: z.number(),
          reductionPercent: z.number(),
        }),
      ]),
    ),
  }),
  limitations: strings,
});

const peatland = z.object({
  paired: pairedSummarySchema.optional(),
  review: peatlandReviewSchema.optional(),
  precision: z
    .object({
      method: z.literal('chart-resolution.v1'),
      study: z.object({ segment: z.literal(40), scale: z.literal(498) }),
      thesis: z.object({ segment: z.literal(18), scale: z.literal(219) }),
      rangeOverlap: z.boolean(),
      lowerPercent: z.number().min(0).max(100),
      upperPercent: z.number().min(0).max(100),
      outcome: z.enum(['above', 'sensitive', 'below']),
    })
    .optional(),
  baselineUSD: z.number().positive(),
  remainingUSD: z.number().nonnegative(),
  avoidedUSD: z.number().nonnegative(),
  reductionPercent: z.number().min(0).max(100),
  population: z.int().positive(),
  edition: z.union([z.literal(2016), z.literal(2017)]),
  perResidentUSD: z.object({
    baseline: text,
    remaining: text,
    avoided: text,
  }),
  limitations: strings,
  sourceIds: z.object({
    study: text,
    supplement: text,
    review: text,
    thesis: text,
    population: text,
  }),
  scientificallyQualified: z.literal(false),
});

const valuation = z.object({
  view: z.enum(['financial_loss', 'social_welfare']),
  currency: z.literal('MYR'),
  priceYear: z.int(),
  period: z.object({ start: z.iso.date(), end: z.iso.date() }),
  valuationDate: z.iso.date(),
  basis: text,
  endpoint: text,
  unit: text,
  amount: text,
  physical: text,
  sourceIds: strings,
  proportional: z.boolean(),
  sourceLocator: text,
  components: strings,
  unitValue: text,
  assumptions: strings,
});

const assessment = z.object({
  synthetic: z.boolean(),
  status: z.enum(['gap', 'held', 'provisional', 'shortfall']),
  gaps: strings,
  baseline: text.nullable(),
  unit: text,
  highestPotential: strings,
  mostRobust: strings,
  candidates: z.array(candidate),
  previousProposals: z.array(candidate).optional(),
  valuation: valuation.optional(),
  account: z
    .object({
      geography: text,
      period: text,
      population: text,
      pollutant: text,
      unit: text.optional(),
      comparator: text.optional(),
      computed: text.nullable(),
      published: text.nullable(),
      difference: text.nullable(),
      method: text,
    })
    .nullish(),
  evidence: z
    .object({
      exposure: z.object({
        workers: text,
        observed: text.nullable(),
        reference: text,
        units: text,
      }),
      method: z.object({
        formula: text,
        rate: text,
        reconciliation: text,
        exclusions: text,
        validRange: text,
      }),
      publication: z.object({ method: text, uncertainty: text }),
      wage: z.object({ perDay: text, basis: text }),
    })
    .nullish(),
  historical: z
    .object({
      methodOutput: text,
      locator: text,
      uncertainty: text,
      reviewedAt: timestampSchema.optional(),
      expiresAt: timestampSchema,
    })
    .optional(),
  coverage: z
    .object({
      discovered: count,
      documents: count,
      context: strings,
      readings: z.array(reportedQuantitySchema).max(12).optional(),
      primaryStudy: primaryStudySchema.optional(),
      articleComparison: z
        .object({
          verdict: z.enum(['applicable', 'rejected', 'unresolved']),
          usual: z.int().positive(),
          remaining: count,
          avoided: z.int().optional(),
          measure: text,
          intervention: text,
          sourceId: z.uuid(),
          reviewId: z.uuid(),
          expiresAt: timestampSchema,
          reason: text,
          limitations: strings,
          unresolved: strings,
          population: text,
          comparator: text,
          attribution: text,
        })
        .refine((c) =>
          c.verdict === 'applicable'
            ? c.avoided === c.usual - c.remaining && !c.unresolved.length
            : c.avoided === undefined,
        )
        .optional(),
      excluded: z
        .array(z.object({ sourceId: z.uuid(), reason: text.min(1) }))
        .optional(),
      observations: z
        .array(
          z.object({
            input: text,
            value: z.number(),
            unit: text,
            period: z.object({ start: z.iso.date(), end: z.iso.date() }),
            geography: z.object({ name: text, level: text }),
            sourceId: text,
            locator: text,
          }),
        )
        .optional(),
    })
    .optional(),
  leads: z
    .array(
      z.object({
        mechanism: text,
        sourceId: text,
        locator: text,
        stage: z.literal('exploratory'),
        searchTopic: text.optional(),
        checks: z
          .array(z.object({ sourceId: text, locator: text, flags: strings }))
          .max(3)
          .optional(),
        design: z
          .object({
            topic: text,
            scope: text,
            start: text,
            end: text,
            implementer: text,
            action: text,
            check: text,
          })
          .optional(),
        question: text.optional(),
        needed: strings.optional(),
      }),
    )
    .optional(),
  ambient: ambient.optional(),
  peatland: peatland.optional(),
  manifest: z.object({ method: text, assumption: text }).nullish(),
  objections: objections.optional(),
  sources: z.array(
    z.object({
      id: text,
      locator: text,
      sha256: text,
      version: count.optional(),
      parser: text.optional(),
      retrieved: text.optional(),
      published: text.nullish(),
      rawHash: text.optional(),
      archive: publicationArchiveSchema.optional(),
      validated: z.boolean().optional(),
    }),
  ),
  reviews: z.array(
    z.object({
      candidate: text,
      version: count,
      claim: text,
      reviewer: text,
      verdict: z.enum(['pass', 'hold']),
      reason: text,
    }),
  ),
  screening: z
    .object({
      calculation: artifactRefSchema,
      proposal: artifactRefSchema,
      votes: z.array(artifactRefSchema),
    })
    .optional(),
  history: z.array(
    z.object({
      action: text,
      result: text,
      rationale: text,
      sources: strings.optional(),
    }),
  ),
  sha256: text,
  caseCount: count,
  targetPercent: z.number(),
  targetRelation: z.literal('greater_than').optional(),
  input: z
    .object({ budgetMYR: z.number().nonnegative().optional() })
    .optional(),
  tolerancePercent: z.number(),
});
// A check of one published model version, outside the national assessment.
// Refuse transposed geographies and differences between unmatched model runs.
const regionalModelCheck = z.strictObject({
  method: z.literal('kiely-regional-mortality.v1'),
  geography: z.literal('Equatorial Asia'),
  year: z.literal(2015),
  unit: z.literal('modeled deaths'),
  monthly: z.strictObject({
    with_fires: z.literal(369294),
    no_fires: z.literal(325253),
    attributable: z.literal(44041),
  }),
  fortnightly: z.strictObject({
    with_fires: z.literal(329178),
    no_fires: z.literal(273359),
    attributable: z.literal(55819),
  }),
  restoration: z.strictObject({
    remaining: z.literal(43905),
    avoided: z.literal(11914),
  }),
  approximation: z.strictObject({
    remaining: z.literal(43530),
    avoided: z.literal(12289),
  }),
  ranking_eligible: z.literal(false),
});
const investigationDetail = investigation.extend({
  paired_update: z.literal(true).optional(),
  regional_model_check: regionalModelCheck.optional(),
  related_investigation: z
    .object({
      id: z.uuid(),
      task_id: text,
      kind: z.enum(['comparison', 'literature']),
      status: text,
      current: z.boolean(),
    })
    .optional(),
  article_review: z
    .object({
      question: text,
      subjects: z.array(articleReviewSubjectSchema).min(1).max(6),
    })
    .optional(),
  revision_comparison: z
    .object({
      previous_id: text,
      rows: z.array(z.object({ label: text, before: text, after: text })),
      note: text.optional(),
    })
    .optional(),
  assessment: assessment.nullable(),
  resolution: z
    .object({
      status: z.enum([
        'pending',
        'resolved',
        'expired',
        'exhausted',
        'no_progress',
      ]),
      iterationsUsed: count,
      maxIterations: count,
      objectionRounds: count,
      dispute: z.object({
        deadline: count.nullable(),
        rounds: count,
        objections,
      }),
    })
    .optional(),
  activities: z.array(
    z.object({
      role: text,
      status: text,
      discipline: z
        .enum([
          'epidemiology',
          'economics',
          'statistics',
          'environment',
          'operations',
          'behaviour',
          'red-team',
        ])
        .optional(),
    }),
  ),
  sources: z.array(artifactRefSchema),
});
export const researchInvestigationSchema = investigationDetail.transform(
  (item) => projectFailure(item),
);
export const researchLibrarySchema = z.object({
  items: z.array(
    z
      .object({
        id: text.optional(),
        staleReason: text.nullish(),
        synthetic: z.boolean().optional(),
        kind: text.optional(),
        investigation_id: text,
        status: text.optional(),
        projectedResult: text.optional(),
        passCount: count.optional(),
        caseCount: count.optional(),
        verification: strings.optional(),
        nextEvidence: strings.optional(),
        summary: text,
        reasons: strings,
      })
      .transform((entry) => {
        if (entry.status !== 'failed' && entry.status !== 'timed_out')
          return entry;
        const { summary, gaps } = projectFailure({
          status: entry.status,
          summary: entry.summary,
          gaps: entry.nextEvidence ?? [],
        });
        return { ...entry, summary, nextEvidence: gaps };
      }),
  ),
  degraded: z.boolean(),
  nextOffset: count.nullable(),
});

export type Status = z.infer<typeof researchStatusSchema>;
export type Objective = z.infer<typeof objective>;
export type Assessment = z.infer<typeof assessment>;
export type Candidate = z.infer<typeof candidate>;
export type InvestigationDetail = z.infer<typeof researchInvestigationSchema>;
export type Match = z.infer<typeof researchLibrarySchema>['items'][number];
