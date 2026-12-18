import { z } from 'zod';
import type { Artifact, ArtifactRef } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import {
  webSearchCaptureSchema,
  webSearchQuerySchema,
} from '../../../contracts/web-search.js';
import { isSourceRestricted } from '../../../contracts/evidence-tools.js';
import type { AssignmentDefinition } from '../../../orchestration/ports.js';
import {
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../damage-evidence/tools.js';
import {
  exactEvidenceRef,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import { inspectOriginals, nextCheck } from './retrieval.js';
import { deferredSearchResult } from './regional.js';
import { requestedOutcome } from './coverage.js';
import {
  WEB_SEARCH_TOOL_ID,
  WEB_SEARCH_ARTIFACT_KIND,
} from '../../evidence-collection/web-search.js';
import { original, searchLeads } from './materials.js';
import { koplitzSources } from './koplitz.js';

export { historicalPeriod, original, searchLeads } from './materials.js';

export const acquisitionInput = z.object({
  deferInterventionSearch: z.boolean().optional(),
  catalog: z.literal('europepmc').optional(),
  recentTopics: z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .max(24)
    .optional(),
  question: z.string().min(1),
  category: z.string().min(1),
  deadline: z.number(),
  maxIterations: z.int().min(1).max(10),
  iterationsUsed: z.int().min(0).max(10).default(0),
  dispute: z
    .object({ deadline: z.number().nullable(), rounds: z.int() })
    .optional(),
  objectionRounds: z.int().min(1).max(5).default(5),
});
const step = z.strictObject({
  action: z.string().min(1).max(300),
  rationale: z.string().min(1).max(300),
  result: z.string().min(1).max(500),
  sources: z.array(z.uuid()).max(2),
});
const trace = z.strictObject({
  schema_version: z.literal('haze.research.acquisition.v1'),
  steps: z.array(step).min(1).max(10),
});
type Step = z.infer<typeof step>;

/** Only replay assignment-owned steps bound to the exact pinned sources. */
export function acquisitionSteps(artifacts: readonly Artifact[]): Step[] {
  const records = artifacts.filter(
    (record) => record.kind === 'research.acquisition',
  );
  if (records.length !== 1) return [];
  const record = records[0]!;
  if (
    record.producer.kind !== 'assignment' ||
    record.evidence_origin !== 'derived' ||
    contractHash(record.content) !== record.sha256
  )
    return [];
  const saved = trace.safeParse(record.content);
  if (!saved.success) return [];
  const supported = saved.data.steps.every((entry) =>
    entry.sources.every((id) =>
      record.dependencies.some(
        (ref) =>
          ref.id === id &&
          artifacts.some(
            (a) =>
              sameEvidenceRef(a, ref) && contractHash(a.content) === ref.sha256,
          ),
      ),
    ),
  );
  return supported ? saved.data.steps : [];
}

// The scheduler has already selected a bounded public query. This path
// cannot use the chat transcript as a provider request or change catalogues.
export const literatureSearch: AssignmentDefinition = {
  id: 'research.literature',
  version: 'research.literature.v1',
  capability: 'damage-evidence-research',
  agent: 'HazeOps',
  tools: [WEB_SEARCH_TOOL_ID],
  instructions:
    'Look up the selected public topic in Europe PMC. Save the response for checking the original publications.',
  async execute(services) {
    const query = webSearchQuerySchema.parse(services.input);
    if (query.catalog !== 'europepmc' || query.topic !== 'general')
      throw new Error('Expected a literature query.');
    const content = webSearchCaptureSchema.parse(
      await services.tool(WEB_SEARCH_TOOL_ID, query),
    );
    if (
      content.mode !== 'live' ||
      content.evidence_origin !== 'external_source' ||
      content.provider !== query.catalog ||
      !content.request ||
      contractHash(content.request) !== contractHash(query)
    )
      throw new Error('Literature capture does not match this request.');
    const saved = services.save(WEB_SEARCH_ARTIFACT_KIND, content, {
      evidence_origin: 'external_source',
      // The prior receipt selects a page, not the contents of this response.
      // Keep its exact pin in the request without inheriting an ever longer
      // chain of earlier pages as scientific support.
      ...(query.catalog_after ? { dependencies: [] } : {}),
    });
    return {
      status: 'completed',
      support: 'partial',
      outputs: [exactEvidenceRef(saved)],
      summary:
        'Europe PMC returned ' +
        content.result_count +
        ' open-access records' +
        (query.catalog_after ? ' on this page.' : '.'),
      uncertainty: [
        'Check the original article, population and episode before using any estimate.',
      ],
    };
  },
};

const acquisitionTools = [
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
  DAMAGE_DATA_ACQUIRE_TOOL,
  WEB_SEARCH_TOOL_ID,
];
export const acquireOriginals: AssignmentDefinition = {
  id: 'research.acquire',
  version: 'research.v1',
  agent: 'HazeOps',
  capability: 'damage-evidence-research',
  tools: acquisitionTools,
  instructions:
    'Recheck coverage after each authorised retrieval. Retain exact source references and unresolved gaps separately.',
  async execute(services) {
    const scope = acquisitionInput.parse(services.input);
    const {
      question,
      maxIterations,
      iterationsUsed,
      dispute,
      objectionRounds,
    } = scope;
    const outputs: ArtifactRef[] = [];
    const gaps = new Set<string>();
    // The earlier discovery search stays pinned for provenance. Once a
    // fresh search has run, only its results can initiate new downloads.
    const hasFreshSearch = services.context.inputs.some(
      (a) =>
        a.kind === 'websearch.capture' && a.task_id === services.context.taskId,
    );
    const inputs = services.context.inputs.filter(
      (a) =>
        !hasFreshSearch ||
        a.kind !== 'websearch.capture' ||
        a.task_id === services.context.taskId,
    );
    const steps: Step[] = [];
    const tried = new Set<string>();
    const deadline = Math.min(
      Date.parse(services.context.deadline),
      scope.deadline,
      dispute?.deadline ?? Infinity,
    );
    const cards = z
      .array(z.object({ id: z.string() }))
      .safeParse('toolCards' in services ? services.toolCards : []);
    const allowed = (tool: string) =>
      cards.success && cards.data.some((card) => card.id === tool);
    const limit = maxIterations - iterationsUsed;
    if (isSourceRestricted(question) || !acquisitionTools.some(allowed))
      gaps.add('Public source access is unavailable.');
    else if (limit <= 0 || (dispute && dispute.rounds >= objectionRounds))
      gaps.add('The investigation limit has been reached.');
    else {
      let coverage = inspectOriginals(scope, inputs);
      while (steps.length < limit) {
        services.context.signal.throwIfAborted();
        if (!(deadline > Date.now())) {
          gaps.add('The retrieval deadline has elapsed.');
          break;
        }
        const check = nextCheck(
          scope,
          inputs,
          coverage,
          tried,
          allowed,
          limit - steps.length,
        );
        if (!check) break;
        const { action, rationale, source } = check;
        tried.add(check.key);
        if (
          check.tool === WEB_SEARCH_TOOL_ID &&
          scope.deferInterventionSearch
        ) {
          const result = deferredSearchResult;
          steps.push({
            action,
            rationale,
            sources: source ? [source.id] : [],
            result,
          });
          gaps.add(result);
          continue;
        }
        const dependencies = source ? [exactEvidenceRef(source)] : [];
        const sources = dependencies.map((ref) => ref.id);
        let response;
        try {
          response = await services.tool(check.tool, check.request);
        } catch (error) {
          services.context.signal.throwIfAborted();
          if (
            error instanceof Error &&
            ('code' in error || error.message === 'deadline_exceeded')
          )
            throw error;
          const result =
            check.tool === WEB_SEARCH_TOOL_ID
              ? 'Follow-up search unavailable. Keep this evidence gap open.'
              : 'Original unavailable in this attempt. Keep this evidence gap open.';
          gaps.add(result);
          steps.push({ action, rationale, sources, result });
          continue;
        }
        services.context.signal.throwIfAborted();
        const searched = check.tool === WEB_SEARCH_TOOL_ID;
        const saved = services.save(
          searched ? WEB_SEARCH_ARTIFACT_KIND : 'damage.evidence.capture',
          response,
          {
            evidence_origin: 'external_source',
            dependencies,
          },
        );
        inputs.push(saved);
        outputs.push(exactEvidenceRef(saved));
        sources.push(saved.id);
        const next = inspectOriginals(scope, inputs);
        const fields = next.context.filter(
          (key) => !coverage.context.includes(key),
        );
        const prompts = new Set(
          next.leads.flatMap(
            (lead) =>
              lead.checks?.find((check) => check.sourceId === saved.id)
                ?.flags ?? [],
          ),
        );
        const reported =
          (next.readings?.length ?? 0) - (coverage.readings?.length ?? 0);
        const document = original(saved);
        const part = koplitzSources.find(
          (s) =>
            s.id === document?.source_id && s.sha256 === document.raw_sha256,
        );
        const findings = [
          ...(next.excluded ?? [])
            .filter((item) => item.sourceId === saved.id)
            .map((item) => item.reason),
          ...(part && !next.primaryStudy
            ? [
                'Retained the original PDF. The article and supplement must be checked together before reporting the estimate.',
              ]
            : []),
          ...(next.primaryStudy && !coverage.primaryStudy
            ? [
                'The primary study and supplement confirm the cited estimate and identify its uncertainty and scope. Applicability remains unreviewed.',
              ]
            : []),
          ...(reported
            ? [
                reported +
                  (reported === 1
                    ? ' reported quantity'
                    : ' reported quantities') +
                  ' awaiting verification.',
              ]
            : []),
          ...prompts,
          ...(searched
            ? [
                searchLeads(saved).length +
                  ' search results. Check original sources before drawing conclusions.',
              ]
            : []),
          ...(next.endpointDocuments > coverage.endpointDocuments
            ? [
                'Found a passage mentioning ' +
                  requestedOutcome(scope) +
                  '. A matched estimate still requires review.',
              ]
            : []),
          ...(next.mechanisms > coverage.mechanisms
            ? [
                'Retained an exploratory intervention. Its effect remains unverified.',
              ]
            : []),
          ...(fields.length
            ? [
                'Matched local context for ' +
                  fields.join(', ').replaceAll('_', ' ') +
                  '. Attribution remains unverified.',
              ]
            : []),
        ];
        const result =
          findings.join(' ').slice(0, 500) ||
          'The retrieved material did not fill the selected evidence gap.';
        steps.push({ action, rationale, sources, result });
        coverage = next;
      }
    }
    if (steps.length) {
      const ids = new Set(steps.flatMap((entry) => entry.sources));
      const record = services.save(
        'research.acquisition',
        trace.parse({
          schema_version: 'haze.research.acquisition.v1',
          steps,
        }),
        {
          evidence_origin: 'derived',
          dependencies: inputs
            .filter((a) => ids.has(a.id))
            .map(exactEvidenceRef),
        },
      );
      outputs.push(exactEvidenceRef(record));
    } else {
      if (!gaps.size)
        gaps.add(
          'No further matching original was found among the checked leads.',
        );
      outputs.push(
        exactEvidenceRef(services.save('evidence.gap', { gaps: [...gaps] })),
      );
    }
    return {
      status: 'completed',
      support: 'partial',
      outputs,
      summary:
        'Checked ' +
        steps.length +
        ' evidence retrieval steps. Applicability requires independent review.',
      uncertainty: [...gaps],
    };
  },
};
