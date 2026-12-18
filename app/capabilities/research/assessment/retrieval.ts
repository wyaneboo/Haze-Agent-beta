import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import { webSearchCaptureSchema } from '../../../contracts/web-search.js';
import { exactEvidenceRef } from '../../damage-evidence-review/science.js';
import { damageEvidenceSource } from '../../damage-evidence/registry.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';
import {
  approvedDocumentUrl,
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../damage-evidence/tools.js';
import { categoriesFor, categorySchema, publicEpisode } from '../policy.js';
import { interventionQuery, regionalCapture } from './regional.js';
import { regionalSearchSuffix } from '../../../adapters/haze-sources/europe-pmc.js';
export { interventionQuery } from './regional.js';
import { WEB_SEARCH_TOOL_ID } from '../../evidence-collection/web-search.js';
import { inspectCoverage } from './coverage.js';
import { mortalityCitation } from './citations.js';
import { koplitzRequest, koplitzSources } from './koplitz.js';
import { reviewScope } from '../publications.js';
import { fieldStudySearch } from './restoration-feasibility.js';
import {
  historicalPeriod,
  original,
  researchGeography,
  searchLeads,
} from './materials.js';

type Scope = {
  question: string;
  category: string;
  recentTopics?: readonly string[] | undefined;
  catalog?: 'europepmc' | undefined;
};
type Check = {
  key: string;
  tool: string;
  request: unknown;
  action: string;
  rationale: string;
  source?: Artifact;
};

export function inspectOriginals(scope: Scope, inputs: Artifact[]) {
  const evidence = inputs.map(exactEvidenceRef);
  const { coverage, leads } = inspectCoverage({ ...scope, evidence }, inputs);
  return { ...coverage, mechanisms: leads.length, leads };
}
type Coverage = ReturnType<typeof inspectOriginals>;

function contextChecks(
  { question, category }: Scope,
  coverage: Coverage,
): Check[] {
  const period = historicalPeriod(question);
  if (!period) return [];
  const year = period.start.slice(0, 4);
  const annual =
    period.start === year + '-01-01' && period.end === year + '-12-31';
  const monthly =
    period.start.endsWith('-01') &&
    new Date(Date.UTC(Number(year), Number(period.start.slice(5, 7)), 0))
      .toISOString()
      .slice(0, 10) === period.end;
  const checks: Check[] = [];
  function add(
    source_id: string,
    geography: { state?: string; district?: string },
  ) {
    const source = damageEvidenceSource(source_id);
    const field = source.supported_inputs[0]!;
    if (
      source.kind !== 'numerical' ||
      source.access_requirements.length ||
      coverage.context.includes(field) ||
      (source.period.start && period!.start < source.period.start) ||
      (source.period.end && period!.end > source.period.end)
    )
      return;
    checks.push({
      key: source_id,
      tool: DAMAGE_DATA_ACQUIRE_TOOL,
      request: { source_id, selection: { period, ...geography } },
      action: 'Check ' + source.title,
      rationale:
        'The independent calculation lacks ' +
        field.replaceAll('_', ' ') +
        ' for this geography and period.',
    });
  }
  // Only send named public selectors to the registry. Do not translate a
  // national month into district exposure, or an annual count into a month.
  const location = researchGeography(question);
  if (monthly && location?.level === 'country')
    add('malaysia-monthly-pollution', {});
  if (
    annual &&
    category === 'financial_losses' &&
    location?.level === 'state' &&
    location.name === 'Selangor'
  )
    add('dosm-selangor-wages', { state: 'Selangor' });
  if (
    annual &&
    location?.level === 'district' &&
    location.state &&
    !/\b(?:city|valley|region|station|children|adults|workers|men|women)\b/i.test(
      question,
    )
  ) {
    const geography = { district: location.name, state: location.state };
    if (category === 'mortality') add('dosm-district-deaths', geography);
    add('dosm-district-population', geography);
  }
  return checks;
}

export function documentKey(url: string) {
  const parsed = new URL(url);
  parsed.hash = '';
  return parsed.href;
}

export function nextCheck(
  scope: Scope,
  inputs: Artifact[],
  coverage: Coverage,
  tried: Set<string>,
  allowed: (tool: string) => boolean,
  remaining = 0,
): Check | undefined {
  const context =
    allowed(DAMAGE_DATA_ACQUIRE_TOOL) &&
    contextChecks(scope, coverage).find((check) => !tried.has(check.key));
  if (context && coverage.endpointDocuments) return context;
  if (!allowed(DAMAGE_DOCUMENT_ACQUIRE_TOOL)) return context || undefined;
  const seen = new Set(
    inputs.flatMap((a) => {
      const retained = original(a);
      return retained ? [documentKey(retained.source_url)] : [];
    }),
  );
  const citation =
    !coverage.primaryStudy &&
    mortalityCitation(scope, coverage.readings, inputs);
  if (citation) {
    for (const source of koplitzSources) {
      const key = documentKey(source.url);
      if (tried.has(key) || seen.has(key)) continue;
      return {
        key,
        source: citation,
        tool: DAMAGE_DOCUMENT_ACQUIRE_TOOL,
        request: koplitzRequest(source.id),
        action:
          source === koplitzSources[0]
            ? 'Check the cited Koplitz et al. Malaysia estimate and confidence interval'
            : 'Check the Koplitz et al. supplement for population and exposure',
        rationale:
          'Trace the mortality citation to the primary study and its methods before assessing whether it applies.',
      };
    }
  }
  const period = historicalPeriod(scope.question);
  const { place } = publicEpisode(scope.question);
  const primaryId = reviewScope(scope)?.pmcid;
  const restorationReview =
    scope.catalog === 'europepmc' && primaryId === 'PMC8639972';
  let repeat: Check | undefined;
  // The web search tool permits one search per assignment. Leave
  // a step to check an original. The provider sees public selectors only.
  if (
    !restorationReview &&
    remaining >= 2 &&
    !tried.has('intervention-search') &&
    allowed(WEB_SEARCH_TOOL_ID) &&
    categorySchema.safeParse(scope.category).success
  ) {
    // A single search slot should not go to the first phrase every day.
    // Prefer untried topics, then the least recently searched one. Only
    // grounded designs or explicitly identified research topics can initiate a search.
    const recent = scope.recentTopics ?? [];
    const regionalQueries = new Set(
      scope.catalog === 'europepmc'
        ? inputs.map((a) => regionalCapture(a)?.query)
        : [],
    );
    function order(lead: Coverage['leads'][number]) {
      const subject = lead.design?.topic ?? lead.searchTopic;
      const at = subject ? recent.indexOf(contractHash(subject)) : -1;
      return at < 0 ? recent.length : at;
    }
    for (const lead of [...coverage.leads].sort(
      (a, b) => order(b) - order(a),
    )) {
      const topic = lead.design?.topic ?? lead.searchTopic;
      if (!topic) continue;
      const source = inputs.find((a) => a.id === lead.sourceId);
      if (!source || source.producer.kind !== 'assignment') continue;
      const key = 'intervention-search';
      const request = interventionQuery(scope, topic);
      if (regionalQueries.has(request.query + regionalSearchSuffix)) continue;
      if (
        inputs.some(
          (a) =>
            a.kind === 'websearch.capture' &&
            a.producer.kind === 'assignment' &&
            a.dependencies.some(
              (r) =>
                r.id === source.id &&
                r.version === source.version &&
                r.sha256 === source.sha256,
            ) &&
            webSearchCaptureSchema.safeParse(a.content).data?.query ===
              request.query &&
            searchLeads(a).length,
        )
      )
        continue;
      const followUp = {
        key,
        source,
        tool: WEB_SEARCH_TOOL_ID,
        request,
        action: 'Look for independent evaluations of ' + topic,
        rationale:
          'An original describes this approach. Check feasibility, adverse effects and studies showing no benefit before comparing outcomes.',
      };
      if (remaining === 2 || order(lead) === recent.length) return followUp;
      // Save the last two slots for this search and an original. Until
      // then an unread intervention paper could reveal a different option.
      repeat = followUp;
      break;
    }
  }
  const needOutcome = !coverage.endpointDocuments;
  const needIntervention = !coverage.mechanisms;
  let choice: Check | undefined;
  let best = 0;
  for (const source of inputs) {
    for (const lead of searchLeads(source)) {
      if (primaryId && europePmcId(lead.url) === primaryId) continue;
      if (!approvedDocumentUrl(lead.url)) continue;
      const key = documentKey(lead.url);
      if (tried.has(key) || seen.has(key)) continue;
      // A title can identify a discovery window but cannot set the scope of an effect.
      // An undated catalogue search may select an article by its publication
      // date. This is a document retrieval selector only. Neither the clinical
      // scope nor episode discovery reads it as an occurrence period.
      const publication =
        scope.catalog === 'europepmc' &&
        europePmcId(lead.url) &&
        lead.published_date
          ? historicalPeriod(lead.published_date)
          : undefined;
      const window = period ?? historicalPeriod(lead.title) ?? publication;
      if (!window) continue;
      const text = lead.title + ' ' + lead.snippet;
      const location = publicEpisode(text).place;
      if (place && location && place !== location) continue;
      const targeted = coverage.leads.some(
        (l) =>
          (l.design || l.searchTopic) &&
          source.dependencies.some((ref) => ref.id === l.sourceId),
      );
      if (targeted) {
        const described = historicalPeriod(lead.title);
        if (
          period &&
          described &&
          (period.start !== described.start || period.end !== described.end)
        )
          continue;
      }
      const outcome = categoriesFor(text).some(
        (category) => category === scope.category,
      );
      const intervention =
        /\b(?:interventions?|polic(?:y|ies)|trials?|mitigation|protection|programmes?|prevention)\b/i.test(
          text,
        );
      if (repeat && !intervention) continue;
      const implementation =
        /\b(?:costs?|uptake|adoption|feasibility|reach|participation|effectiveness)\b/i.test(
          text,
        );
      const focus = targeted
        ? 'evaluation'
        : repeat
          ? 'intervention'
          : needOutcome && outcome
            ? 'outcome'
            : needIntervention && intervention
              ? 'intervention'
              : !needIntervention && implementation
                ? 'implementation'
                : !coverage.documents ||
                    (scope.catalog === 'europepmc' && europePmcId(lead.url))
                  ? 'original'
                  : undefined;
      if (!focus) continue;
      const score =
        {
          evaluation: 14,
          outcome: 10,
          intervention: 6,
          implementation: 5,
          original: 1,
        }[focus] +
        Number(!!place && location === place) +
        Number(text.includes(window.start.slice(0, 4)));
      if (score <= best) continue;
      best = score;
      const articleId = europePmcId(lead.url);
      choice = {
        key,
        source,
        tool: DAMAGE_DOCUMENT_ACQUIRE_TOOL,
        request: {
          source_id: 'discovered-document',
          discovered_url: lead.url,
          selection: { period: window },
        },
        action: articleId
          ? 'Check the original publication for ' + articleId
          : 'Check the original publication on ' + new URL(lead.url).hostname,
        rationale: {
          evaluation:
            'Read the original evaluation and check its scope. A search result alone cannot establish an effect.',
          outcome:
            'Check the requested outcome in an original passage before matching an estimate.',
          intervention:
            'Look for a feasible intervention in an original study.',
          implementation:
            'Check participation, costs and evidence for the proposed mechanism.',
          original: 'A discovery link needs a readable original passage.',
        }[focus],
      };
    }
  }
  if (choice || repeat) return choice ?? repeat;
  // Spend at most the same one follow-up slot as other interventions.
  // Finish the Malaysian papers first and leave room to read an original.
  if (
    restorationReview &&
    remaining >= 2 &&
    !tried.has('intervention-search') &&
    allowed(WEB_SEARCH_TOOL_ID)
  ) {
    const field = fieldStudySearch(scope, inputs);
    if (field)
      return {
        ...field,
        key: 'intervention-search',
        tool: WEB_SEARCH_TOOL_ID,
        action: 'Check how peatland rewetting worked in Sumatra and Kalimantan',
        rationale:
          'The Malaysian comparison uses protected areas as a proxy. Inspect field studies for feasibility separately from the health loss calculation.',
      };
  }
  return context || undefined;
}
