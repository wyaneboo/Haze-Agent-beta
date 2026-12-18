import type { Artifact } from '../../../contracts/artifacts.js';
import { webSearchCaptureSchema } from '../../../contracts/web-search.js';
import { sameEvidenceRef } from '../../damage-evidence-review/science.js';
import type { AssessmentInput } from './evidence.js';
import {
  historicalPeriod,
  original,
  originalPassages,
  researchGeography,
  searchLeads,
} from './materials.js';
import { categoriesFor } from '../policy.js';
import { mentionsOutcome, reviewScope } from '../publications.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';
import { hypothesis, knownIntervention } from './hypotheses.js';
import { exploratoryDesign } from './exploratory.js';
import { reportedQuantities } from './readings.js';
import { referencedStudy } from './citations.js';
import { projectionExclusions } from './projected-evidence.js';
import { fieldStudyExclusions } from './restoration-feasibility.js';
import { readingChecks, type ReadingCheck } from './cross-checks.js';

/** Retain tightly bounded phrases as leads. Never infer an effect from text. */
function interventionLeads(text: string) {
  const phrases: string[] = [];
  const pattern =
    /\b(?:used|tested|evaluated|provided|introduced|implemented|adopted|installed|offered|offering|restoring|increased|(?:estimated|evaluated|studied|assessed|modelled|modeled) the (?:impact|effect|benefits?) of)\s+((?:(?:N95|P2) )?[\p{L}][\p{L} -]{3,90}?)\s+(?:to (?:help |reduce|prevent|limit|avoid|mitigate|protect)|during |for |in |among |on )/giu;
  for (const match of text.matchAll(pattern)) {
    const mechanism = match[1]!.trim();
    const before = text
      .slice(Math.max(0, match.index - 100), match.index)
      .split(/[.!?]/)
      .at(-1)!;
    if (
      /\b(?:never|no|not|neither|without|falsely|incorrectly|if)\b/i.test(
        before,
      )
    )
      continue;
    // A noun phrase can be part of the paper's method rather than a
    // proposed action. Keep only a recognised measure or an institution
    // taking a concrete action for a matching exposure problem.
    if (!knownIntervention(mechanism) && !exploratoryDesign(text, mechanism))
      continue;
    phrases.push(mechanism);
    if (phrases.length === 6) break;
  }
  return phrases;
}

// A compatible health valuation can suggest an additional lookup, never a
// mortality effect. Only use a self-contained fire or haze method statement
// without its own local or temporal qualifiers. Dated designs go through
// hypothesis(), which requires its own matching episode.
function unscopedMethods(text: string) {
  const methods = new Set<string>();
  const actor =
    /^(?:To [a-z -]{1,60}, )?(?:[Ww]e|[Rr]esearchers|[Tt]he (?:study|authors)|[Ee]mployers) /;
  const outcome =
    /^(?:on|for|during|to (?:help )?(?:reduce|prevent|limit|avoid|mitigate)) (?:fires?|wildfires?|smoke|haze|smog)(?: (?:and|the|associated|caused|by|fires?|smoke|health|economic|loss(?:es)?|damages?|impacts?|exposure|risks?))*$/i;
  for (const sentence of text.split(/[!?\n;]|\.(?!\d)/u)) {
    const statement = sentence.trim();
    if (
      !actor.test(statement) ||
      /\b(?:(?:19|20)\d{2}|in|at|across|among|within|outside|throughout|since|between|from|before|after)\b/i.test(
        statement,
      )
    )
      continue;
    for (const mechanism of interventionLeads(statement)) {
      const tail = statement
        .slice(statement.indexOf(mechanism) + mechanism.length)
        .trim();
      if (outcome.test(tail)) methods.add(mechanism);
    }
  }
  return methods;
}

export const endpoints = {
  mortality: 'deaths',
  public_health: 'illness cases',
  financial_losses: 'financial losses',
  social_welfare: 'welfare losses',
  productivity: 'lost workdays',
};
export function requestedOutcome(input: {
  question: string;
  category: string;
}) {
  return (
    reviewScope(input)?.outcome ??
    endpoints[input.category as keyof typeof endpoints] ??
    input.category
  );
}
export function inspectCoverage(
  input: Pick<AssessmentInput, 'question' | 'category' | 'evidence'>,
  artifacts: readonly Artifact[],
) {
  const endpoint = requestedOutcome(input);
  const review = reviewScope(input);
  const period = historicalPeriod(input.question);
  const links = new Set<string>();
  const documents = new Set<string>();
  const readings: ReturnType<typeof reportedQuantities> = [];
  const texts = new Map<string, NonNullable<ReturnType<typeof original>>>();
  const endpointDocuments = new Set<string>();
  const geography = researchGeography(input.question);
  const rows = new Set<string>();
  const observations: {
    input: string;
    value: number;
    unit: string;
    period: { start: string; end: string };
    geography: { name: string; level: string };
    sourceId: string;
    locator: string;
  }[] = [];
  const rejected = new Set<string>();
  const leads = new Map<
    string,
    {
      sourceId: string;
      locator: string;
      mechanism: string;
      design?: NonNullable<ReturnType<typeof hypothesis>>;
      searchTopic?: string;
      checks?: ReadingCheck[];
      stage: 'exploratory';
      question: string;
      needed: string[];
    }
  >();
  const refs = input.evidence ?? [];
  const matches = refs.map((ref) =>
    artifacts.find((a) => sameEvidenceRef(a, ref)),
  );
  const evidence = matches.filter((a): a is Artifact => !!a);
  const excluded = [
    ...projectionExclusions(input, evidence),
    ...fieldStudyExclusions(evidence),
  ];
  const sources = refs.map((ref, index) => {
    const pinned = matches[index];
    const retained = pinned && original(pinned);
    if (retained && excluded.some((item) => item.sourceId === ref.id)) {
      documents.add(retained.raw_sha256);
    } else if (retained) {
      if (retained.excerpt?.text.trim()) {
        texts.set(ref.id, retained);
        const newlyRead = documents.has(retained.raw_sha256)
          ? []
          : reportedQuantities(input, ref.id, retained, 12 - readings.length);
        readings.push(...newlyRead);
        documents.add(retained.raw_sha256);
        const methods =
          period &&
          input.category === 'mortality' &&
          /\bhaze\b/i.test(input.question) &&
          reportedQuantities(
            { question: input.question, category: 'financial_losses' },
            ref.id,
            retained,
            1,
          ).some((r) => r.measure === 'valued_health_loss_usd')
            ? unscopedMethods(retained.excerpt.text)
            : undefined;
        for (const passage of originalPassages(
          retained,
          retained.excerpt.text,
        )) {
          const described = historicalPeriod(passage);
          if (
            (review
              ? mentionsOutcome(review, passage)
              : categoriesFor(passage).some(
                  (category) => category === input.category,
                ) &&
                /\b(?:haze|smog|fire|air pollution|PM2\.?5)\b/i.test(
                  passage,
                )) &&
            (!period ||
              (described?.start === period.start &&
                described.end === period.end)) &&
            (!geography ||
              passage.toLowerCase().includes(geography.name.toLowerCase()))
          )
            endpointDocuments.add(retained.raw_sha256);
          const proposals = new Set(interventionLeads(passage));
          for (const item of newlyRead) {
            if (
              item.intervention &&
              passage.includes('with ' + item.intervention)
            )
              proposals.add(item.intervention);
          }
          for (const mechanism of proposals) {
            const design = hypothesis(input.question, passage, mechanism);
            const searchTopic =
              !design && methods?.has(mechanism)
                ? knownIntervention(mechanism)?.topic
                : undefined;
            const existing = leads.get(mechanism.toLowerCase());
            if (
              existing
                ? !existing.design &&
                  (design || (!existing.searchTopic && searchTopic))
                : leads.size < 12
            )
              leads.set(mechanism.toLowerCase(), {
                sourceId: ref.id,
                locator: retained.excerpt.locator,
                mechanism,
                stage: 'exploratory',
                ...(design ? { design } : {}),
                ...(searchTopic ? { searchTopic } : {}),
                question:
                  'Would ' +
                  mechanism +
                  ' reduce ' +
                  endpoint +
                  ' compared with usual management?',
                needed: [
                  ...(searchTopic
                    ? [
                        'The study reports a health valuation. Check mortality separately before considering this intervention.',
                      ]
                    : []),
                  'A matched study measuring ' +
                    endpoint +
                    ' under usual management and the intervention.',
                  'Local reach, participation and adverse effects.',
                  'A responsible organisation, implementation trigger, approvals, capacity and cost.',
                  ...(design ? [design.check] : []),
                ],
              });
          }
        }
      }
      if (retained.stage === 'validated') {
        for (const v of retained.normalized_values) {
          if (
            !period ||
            v.period.start !== period.start ||
            v.period.end !== period.end ||
            geography?.level !== v.geography.level ||
            geography.name !== v.geography.name
          ) {
            rejected.add(
              'A retained ' +
                v.input +
                ' row has no exact geography and period match.',
            );
            continue;
          }
          rows.add(v.input);
          if (observations.length < 32) {
            const { source_locator, ...measurement } = v;
            observations.push({
              ...measurement,
              sourceId: ref.id,
              locator: source_locator,
            });
          }
        }
      }
    }
    return {
      ...ref,
      locator: retained?.source_url ?? ref.locator ?? 'artifact:' + ref.id,
      validated: false,
      synthetic: false,
      ...(retained
        ? {
            parser: retained.parser_version,
            retrieved: retained.retrieved_at,
            published: retained.document_published_at,
            rawHash: retained.raw_sha256,
            ...(retained.source_version?.pmc_archive
              ? { archive: retained.source_version.pmc_archive }
              : {}),
          }
        : {}),
    };
  });
  for (const lead of leads.values()) {
    if (!lead.design && !lead.searchTopic) continue;
    const checks = readingChecks(input.question, lead, texts);
    if (checks.length) lead.checks = checks;
  }
  const primaryStudy = referencedStudy(input, readings, evidence);
  // A dated search may depend on an earlier, broader catalogue. Keep that
  // reference for provenance without counting unrelated hits a second time.
  const searches = evidence.filter((a) => a.kind === 'websearch.capture');
  const previousPages = searches.map(
    (a) =>
      webSearchCaptureSchema.safeParse(a.content).data?.request?.catalog_after,
  );
  for (const search of searches) {
    if (
      previousPages.some((ref) => ref && sameEvidenceRef(ref, search)) ||
      searches.some(
        (next) =>
          next.task_id !== search.task_id &&
          next.dependencies.some((d) => sameEvidenceRef(search, d)) &&
          next.producer.kind === 'assignment' &&
          next.evidence_origin === 'external_source',
      )
    )
      continue;
    for (const lead of searchLeads(search)) links.add(lead.url);
  }
  const coverage = {
    discovered: links.size,
    documents: documents.size,
    endpointDocuments: endpointDocuments.size,
    context: [...rows].sort(),
    ...(readings.length ? { readings } : {}),
    ...(primaryStudy ? { primaryStudy } : {}),
    ...(excluded.length ? { excluded } : {}),
    ...(observations.length ? { observations } : {}),
  };
  const gaps = [...new Set(excluded.map((item) => item.reason))];
  if (review) {
    if (
      review.pmcid &&
      [...links].some((url) => europePmcId(url) === review.pmcid)
    )
      gaps.push(
        review.pmcid +
          ' is the publication already used in the comparison. Its catalogue entry cannot provide independent confirmation.',
      );
    gaps.push(
      'Check ' +
        review.intervention +
        ' against the same population and year. Obtain paired uncertainty for ' +
        endpoint +
        ' and verify whether the proposed change could be implemented.',
    );
  }
  if (primaryStudy) {
    gaps.push(
      'The primary study models annual smoke-attributable mortality in adults over 25. Check applicability and obtain a matched intervention comparison with paired uncertainty before scoring a reduction.',
    );
  } else if (readings.length) {
    gaps.push(
      'Check the reported quantities against the primary study, population, attribution and comparator. Obtain paired uncertainty before scoring a difference.',
    );
  }
  if (!period)
    gaps.push(
      'Specify the occurrence period for ' +
        endpoint +
        ' as a single year, month and year, or exact date in YYYY-MM-DD format. Keep a daily comparison on that day.',
    );
  if (!documents.size)
    gaps.push(
      links.size
        ? 'Search identified ' +
            links.size +
            ' links. Retrieve the original publication before extracting a baseline.'
        : 'Locate a matched original publication covering ' +
            endpoint +
            ' in the requested population and period.',
    );
  gaps.push(
    'Match a published estimate of ' +
      endpoint +
      ' to the requested attribution and usual management, or reconstruct it from reviewed inputs.',
  );
  gaps.push(...rejected);
  const missing = [
    'population',
    'ambient_pm25',
    ...(input.category === 'mortality' ? ['mortality_baseline'] : []),
    ...(input.category === 'financial_losses' ? ['wage_context'] : []),
  ].filter((key) => !rows.has(key));
  if (missing.length)
    gaps.push(
      'Missing local context for independent calculation — ' +
        missing.join(', ').replaceAll('_', ' ') +
        '.',
    );
  gaps.push(
    'Verify the reference exposure, applicable response method and its independent reconstruction.',
    'Check a matched intervention, its reach, uptake, costs and effect or paired residuals.',
    'A current human review is required for scientific qualification.',
  );
  return {
    coverage,
    sources,
    gaps,
    leads: [...leads.values()],
  };
}
