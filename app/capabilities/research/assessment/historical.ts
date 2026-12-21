import type { Artifact, ArtifactRef } from '../../../contracts/artifacts.js';
import { damageInputsSchema } from '../../../contracts/damage-account.js';
import {
  damageMethodOutputSchema,
  damageScientificReviewSchema,
  damagePublishedEffectSchema,
  type DamageApplicability,
} from '../../../contracts/damage-evidence-review.js';
import { contractHash } from '../../../contracts/json.js';
import {
  checkScientificReview,
  exactEvidenceRef,
  retainedArtifact,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import type { AssessmentInput } from './evidence.js';
import {
  historicalPeriod,
  original,
  researchGeography,
  withoutHistoricalPeriod,
} from './materials.js';
import { monetaryView, reviewedValuation } from './valuation.js';
import { exact } from './exact.js';
import {
  attributableContrastSchema,
  reconciliationSchema,
  researchDecisionSchema,
} from '../../../contracts/research-evidence.js';
import { renderExactDecimal } from '../../damage-reduction-planning/exact-comparison.js';
import { replayContrast } from './checker.js';
import {
  invalidComparisonConstraints,
  moneyPattern,
  normaliseOptimisationIntent,
  targetPattern,
} from './constraints.js';

const outcomes: Record<
  string,
  { endpoint: string[]; unit: string[]; terms: RegExp }
> = {
  mortality: {
    endpoint: ['mortality', 'deaths', 'premature_deaths'],
    unit: ['deaths', 'expected_deaths'],
    terms: /\b(deaths?|mortality|fatalities|lives)\b/i,
  },
  public_health: {
    endpoint: ['illness_cases', 'hospital_admissions', 'asthma_cases'],
    unit: ['cases', 'admissions'],
    terms: /\b((?:illness|asthma)(?: cases?)?|(?:hospital )?admissions?)\b/i,
  },
  productivity: {
    endpoint: ['lost_workdays', 'workdays_lost'],
    unit: ['days', 'workdays'],
    terms: /\b(work[ -]?days?|productivity|absenteeism)\b/i,
  },
};

// A numerical conclusion needs a single supported reading of the request.
// Remove the matched scope first. Additional qualifiers may narrow a
// population, location or comparator and must stay unresolved.
const comparisonWords = new Set(
  'a about across actions affected air all an among and are as assess at attributable attributed avoid avoided baseline be been budget burden by can change compare comparison could cost costs cut damage did do due during effect episode estimate estimated estimates evidence expected exposure feasible fewer find for from had has have haze historical how impact in intervention interventions is least local lost lower management many measured more much of on options ordinary over plan please pollution potential premature prevent prevented published reduce reduced reducing reduction reductions related research review scenario scenarios smoke strategies target that the their this through to under until usual verify was ways we were what which with within would'.split(
    ' ',
  ),
);

function omitTerm(text: string, term: string) {
  return (' ' + text.trim().replace(/\s+/g, ' ') + ' ').replace(
    ' ' + term.trim().toLowerCase() + ' ',
    ' ',
  );
}

function matchesExposure(scope: DamageApplicability) {
  const scenario = scope.comparison_scenario
    .toLowerCase()
    .trim()
    .replace(/[-_]+/g, ' ');
  const exposure = scope.exposure_duration.toLowerCase().trim();
  const { start, end } = scope.occurrence_period;
  const days = 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
  const duration = /^(\d+) days?$/.exec(exposure);
  if (duration) {
    if (Number(duration[1]) !== days) return false;
  } else {
    const dated = historicalPeriod(exposure);
    if (
      !dated ||
      dated.start !== start ||
      dated.end !== end ||
      withoutHistoricalPeriod(exposure).replace(
        /\b(?:from|through|to|until|during)\b|[\s–—-]/g,
        '',
      )
    )
      return false;
  }
  if (scope.attribution_basis === 'selected_fire')
    return /^(?:no (?:selected )?fires?|without (?:the )?(?:selected )?fires?|fire free)$/.test(
      scenario,
    );
  if (scope.attribution_basis === 'all_pm25')
    return /^(?:no (?:ambient )?pm2\.?5|reference exposure|theoretical minimum risk exposure)$/.test(
      scenario,
    );
  return (
    scope.attribution_basis === 'published_haze' &&
    /^(?:no haze|without haze|haze free)$/.test(scenario)
  );
}

export function applicable(input: AssessmentInput, scope: DamageApplicability) {
  if (!matchesExposure(scope) || invalidComparisonConstraints(input.question))
    return false;
  const q = normaliseOptimisationIntent(input.question.normalize('NFKC'))
    .toLowerCase()
    .replace(targetPattern, ' ')
    .replace(moneyPattern, ' ')
    .replace(/[’']s\b/g, '');
  const matches = Object.entries(outcomes).filter(([, o]) => o.terms.test(q));
  if (matches.length !== 1) return false;
  const [category, outcome] = matches[0]!;
  const view = monetaryView(input.category);
  if (
    (!view && category !== input.category) ||
    !outcome.endpoint.includes(scope.endpoint) ||
    !outcome.unit.includes(scope.unit)
  )
    return false;
  if (category === 'public_health') {
    const endpoint = /\badmissions?\b/.test(q)
      ? 'hospital_admissions'
      : /\basthma\b/.test(q)
        ? 'asthma_cases'
        : /\billness\b/.test(q)
          ? 'illness_cases'
          : undefined;
    if (
      scope.endpoint !== endpoint ||
      scope.unit !==
        (endpoint === 'hospital_admissions' ? 'admissions' : 'cases')
    )
      return false;
  }
  const period = historicalPeriod(q);
  if (
    !period ||
    period.start !== scope.occurrence_period.start ||
    period.end !== scope.occurrence_period.end
  )
    return false;
  const place = researchGeography(q);
  if (!place) return false;
  if (place.level === 'country') {
    if (scope.geography.level !== 'country' || scope.geography.code !== 'MY')
      return false;
  } else if (
    place.name.toLowerCase() !== scope.geography.code.toLowerCase() ||
    (place.level === 'place'
      ? !['state', 'district'].includes(scope.geography.level)
      : place.level !== scope.geography.level)
  )
    return false;

  const fire = /\b(?:fires?|wildfires?|peat|burning)\b/g;
  const pm =
    /\b(?:(?:all(?:[ -]sources?)?|ambient) pm\s*2\.?5|pm\s*2\.?5 (?:from )?all[ -]sources?)\b/g;
  const isFire = fire.test(q),
    isAmbient = pm.test(q);
  if (isFire && isAmbient) return false;
  const attribution = isFire
    ? 'selected_fire'
    : isAmbient
      ? 'all_pm25'
      : 'published_haze';
  if (scope.attribution_basis !== attribution) return false;

  let rest = withoutHistoricalPeriod(q)
    .replace(/^@task\b/, ' ')
    .replace(/^\s*(?:please )?(?:investigate|calculate|quantify)\b/, ' ')
    .replace(
      /\b(?:using|use|consult|search|with) (?:the )?(?:web|internet|(?:online|public|external|attached|provided) (?:sources?|evidence|records?))\b/g,
      ' ',
    )
    .replace(outcome.terms, ' ')
    .replace(fire, ' ')
    .replace(pm, ' ')
    .replace(/\bmalaysian?\b/g, ' ')
    .replace(/\bkeep costs?\b/, ' ')
    .replace(/[\s,.:?!()–—-]+/g, ' ');
  if (view) {
    const requested =
      view === 'financial_loss'
        ? /\b(?:financial|income|economic) (?:loss|losses)\b/
        : /\b(?:social )?welfare (?:loss|losses)\b/;
    if (!requested.test(rest)) return false;
    rest = rest.replace(requested, ' ');
  }
  if (place.level !== 'country') {
    rest = omitTerm(rest, place.name);
    if (place.state) rest = omitTerm(rest, place.state);
    rest = omitTerm(rest, scope.geography.level);
  }
  const population = omitTerm(rest, scope.population);
  if (
    population.trim() === rest.trim().replace(/\s+/g, ' ') &&
    !/^(?:all (?:residents|ages)|general population|total population)$/i.test(
      scope.population,
    )
  )
    return false;
  return population
    .trim()
    .split(/\s+/)
    .every((word) => !word || comparisonWords.has(word));
}

function supportedRecord(item: Artifact) {
  if (item.kind === 'damage.evidence.capture') {
    const capture = original(item);
    return (
      capture?.stage === 'validated' && capture.normalized_values.length > 0
    );
  }
  if (item.kind === 'damage.method-output')
    return damageMethodOutputSchema.safeParse(item.content).success;
  if (item.kind === 'damage.scientific-review')
    return (
      item.producer.kind === 'user' &&
      item.evidence_origin === 'user_supplied' &&
      damageScientificReviewSchema.safeParse(item.content).success
    );
  if (item.kind === 'damage.published-effect')
    return (
      item.producer.kind !== 'assignment' &&
      damagePublishedEffectSchema.safeParse(item.content).success
    );
  if (item.kind === 'damage.inputs')
    return damageInputsSchema.safeParse(item.content).success;
  if (
    !['source.import', 'damage.original-evidence'].includes(item.kind) ||
    item.producer.kind === 'assignment'
  )
    return false;
  if (item.producer.kind === 'service') {
    return (
      damageMethodOutputSchema.safeParse(item.content).success ||
      damagePublishedEffectSchema.safeParse(item.content).success ||
      damageInputsSchema.safeParse(item.content).success
    );
  }
  const body = item.content;
  if (item.evidence_origin !== 'user_supplied') return false;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  // Re-importing a tool envelope cannot turn a discovery, an unparsed
  // document or an assignment's own acquisition log into an original.
  return (
    !(
      'capture' in body ||
      'assessment' in body ||
      'scientificallyQualified' in body
    ) &&
    !(
      typeof body.schema_version === 'string' &&
      /^haze\.(?:websearch\.|damage\.evidence\.capture\.|research\.acquisition\.)/.test(
        body.schema_version,
      )
    )
  );
}

export function retainedOriginals(
  refs: readonly ArtifactRef[],
  artifacts: readonly Artifact[],
) {
  const visited = new Set<string>();
  const pending = [...refs];
  while (pending.length) {
    const ref = pending.pop()!;
    const item = retainedArtifact(ref, artifacts);
    if (visited.has(item.id)) continue;
    if (
      item.evidence_origin === 'synthetic_fixture' ||
      item.external_candidates?.length ||
      (typeof item.content === 'object' &&
        item.content !== null &&
        !Array.isArray(item.content) &&
        (item.content.synthetic === true ||
          item.content.origin === 'synthetic' ||
          item.content.evidence_origin === 'synthetic_fixture')) ||
      !supportedRecord(item)
    )
      throw new Error('Unverified evidence ancestry.');
    visited.add(item.id);
    pending.push(...item.dependencies);
  }
  return [...visited];
}

export function currentDecision(
  subject: Artifact,
  method: string,
  refs: ArtifactRef[],
  artifacts: readonly Artifact[],
  now: number,
) {
  if (subject.producer.kind === 'assignment' || !refs.length) return;
  const decisions = artifacts.flatMap((artifact) => {
    const decision = researchDecisionSchema.safeParse(artifact.content);
    return decision.success && sameEvidenceRef(decision.data.subject, subject)
      ? [{ artifact, record: decision.data }]
      : [];
  });
  if (!decisions.length) return;
  const ids = new Set<string>();
  let expiry = Infinity;
  for (const { artifact, record } of decisions) {
    if (
      artifact.producer.kind !== 'user' ||
      artifact.evidence_origin !== 'user_supplied' ||
      record.method !== method ||
      record.verdict !== 'applicable' ||
      record.unresolved_questions.length ||
      Date.parse(record.decided_at) > now ||
      Date.parse(record.expires_at) <= now ||
      record.inputs.length !== refs.length ||
      !refs.every((r) =>
        record.inputs.some((other) => sameEvidenceRef(other, r)),
      )
    )
      return;
    try {
      for (const id of retainedOriginals(
        [subject, artifact, ...refs],
        artifacts,
      ))
        ids.add(id);
    } catch {
      return;
    }
    expiry = Math.min(expiry, Date.parse(record.expires_at));
  }
  return {
    expiresAt: new Date(expiry).toISOString(),
    sourceIds: [...ids],
    reviewedAt: decisions[0]!.record.decided_at,
  };
}

function reviewedReconciliation(
  originals: ArtifactRef[],
  artifacts: readonly Artifact[],
  now: number,
) {
  const candidates = artifacts.flatMap((artifact) => {
    const parsed = reconciliationSchema.safeParse(artifact.content);
    if (
      !parsed.success ||
      !parsed.data.estimates.some((r) =>
        originals.some((o) => sameEvidenceRef(r, o)),
      )
    )
      return [];
    return [{ artifact, record: parsed.data }];
  });
  const item = candidates[0];
  if (!item || candidates.length !== 1) return;
  const { record, artifact } = item;
  if (
    record.estimates.length !== originals.length ||
    !originals.every((o) =>
      record.estimates.some((r) => sameEvidenceRef(o, r)),
    ) ||
    !originals.some((o) => sameEvidenceRef(o, record.selected))
  )
    return;
  const decision = currentDecision(
    artifact,
    record.method,
    record.estimates,
    artifacts,
    now,
  );
  if (!decision) return;
  return {
    ...decision,
    selected: record.selected,
    rationale: record.rationale,
    overlap: record.shared_sources,
    claim: contractHash({ resolution: exactEvidenceRef(artifact), originals }),
  };
}

export function reviewedBaseline(
  input: AssessmentInput,
  artifacts: readonly Artifact[],
) {
  const accepted: {
    scope: DamageApplicability;
    method: string;
    baseline: string;
    sourceIds: string[];
    expiresAt: string;
    reviewedAt: string;
    output: Artifact;
    locator: string;
    uncertainty: string;
  }[] = [];
  const issues = new Set<string>();
  for (const artifact of artifacts) {
    const pair = attributableContrastSchema.safeParse(artifact.content);
    if (pair.success && applicable(input, pair.data.applicability)) {
      const {
        method,
        source_refs,
        observed,
        counterfactual,
        observed_locator,
        reference_locator,
        uncertainty,
        applicability: scope,
      } = pair.data;
      const current = currentDecision(
        artifact,
        method,
        source_refs,
        artifacts,
        input.now,
      );
      if (!current) {
        issues.add(
          'The matched burden contrast needs a current independent expert decision on its exact inputs.',
        );
        continue;
      }
      const amount = exact(observed)! - exact(counterfactual)!;
      const baseline = renderExactDecimal(amount);
      if (amount <= 0n || !replayContrast(observed, counterfactual, baseline)) {
        issues.add(
          'The matched burdens did not reconstruct a positive attributable baseline.',
        );
        continue;
      }
      accepted.push({
        scope,
        method,
        baseline,
        output: artifact,
        locator: observed_locator + ' and ' + reference_locator,
        uncertainty,
        ...current,
      });
      continue;
    }
    const parsed = damageMethodOutputSchema.safeParse(artifact.content);
    if (!parsed.success) continue;
    const { quantity, invocation } = parsed.data;
    const scope = invocation.applicability;
    if (!applicable(input, scope)) {
      issues.add(
        'The retained estimate does not match the requested population, period, geography, attribution, endpoint or units.',
      );
      continue;
    }
    if (quantity <= 0 || exact(String(quantity)) === null) {
      issues.add(
        'A positive baseline with supported decimal precision is required.',
      );
      continue;
    }
    const decisions = artifacts.flatMap((review) => {
      const result = damageScientificReviewSchema.safeParse(review.content);
      return result.success &&
        sameEvidenceRef(result.data.reviewed_output, artifact)
        ? [{ review, decision: result.data }]
        : [];
    });
    if (!decisions.length)
      issues.add(
        'The published effect lacks an expert decision for this exact version.',
      );
    const valid: typeof accepted = [];
    for (const { review, decision } of decisions) {
      try {
        const sourceIds = retainedOriginals(
          [artifact, review, ...invocation.inputs],
          artifacts,
        );
        const checked = checkScientificReview({
          output: artifact,
          review,
          artifacts,
          applicability: scope,
          now: new Date(input.now).toISOString(),
        });
        const published = damagePublishedEffectSchema.parse(
          retainedArtifact(invocation.source_location.artifact, artifacts)
            .content,
        );
        if (
          !checked.qualified ||
          published.quantity !== quantity ||
          published.source_refs.some(
            (r) => retainedArtifact(r, artifacts).kind === 'websearch.capture',
          )
        ) {
          issues.add(
            'Scientific review is missing, expired, rejected or unresolved for the matched published estimate.',
          );
          continue;
        }
        valid.push({
          scope,
          method: invocation.method_id,
          baseline: String(quantity),
          sourceIds,
          expiresAt: decision.expires_at,
          reviewedAt: decision.decided_at,
          output: artifact,
          locator: invocation.source_location.locator,
          uncertainty: invocation.uncertainty.basis,
        });
      } catch {
        issues.add(
          'An original, exact review or method input is missing, untrusted or changed.',
        );
      }
    }
    // No approval can outvote dissent attached to this exact claim.
    if (valid.length && valid.length === decisions.length)
      accepted.push(...valid);
  }
  const estimates = [
    ...new Map(accepted.map((a) => [a.output.id, a])).values(),
  ].sort((a, b) => a.output.id.localeCompare(b.output.id));
  const originals = estimates.map((a) => exactEvidenceRef(a.output));
  const disputeClaim = contractHash({ category: input.category, originals });
  const first = estimates[0];
  const incompatible =
    first &&
    estimates.some((e) => contractHash(e.scope) !== contractHash(first.scope));
  const disagrees =
    first && estimates.some((e) => exact(e.baseline) !== exact(first.baseline));
  const decision =
    disagrees && !incompatible
      ? reviewedReconciliation(originals, artifacts, input.now)
      : undefined;
  const selected =
    decision &&
    estimates.find((e) => sameEvidenceRef(e.output, decision.selected));
  const reconciliation =
    decision && selected
      ? {
          ...decision,
          result:
            'Estimates of ' +
            estimates.map((e) => e.baseline).join(', ') +
            ' ' +
            selected.scope.unit +
            '. Reviewed selection of ' +
            selected.baseline +
            '.',
        }
      : undefined;
  const conflict = !!(incompatible || (disagrees && !selected));
  if (conflict)
    issues.add(
      'Reviewed historical estimates disagree. Reconcile their scope, shared sources and methods before comparison.',
    );
  const routes = selected ? [selected, ...estimates] : estimates;
  const published = routes.find((r) => r.method !== 'paired-burdens.v1');
  const computed = routes.find((r) => r.method === 'paired-burdens.v1');
  const sharedSources =
    published && computed
      ? published.sourceIds.filter((id) => computed.sourceIds.includes(id))
      : [];
  const physical =
    conflict || !first
      ? undefined
      : {
          ...(selected ?? published ?? first),
          comparableOutputs: selected
            ? [exactEvidenceRef(selected.output)]
            : originals,
          difference:
            published && computed
              ? renderExactDecimal(
                  exact(computed.baseline)! - exact(published.baseline)!,
                )
              : null,
          published: published?.baseline ?? null,
          computed: computed?.baseline ?? null,
          sharedSources,
          method: [...new Set(accepted.map((r) => r.method))].join(' + '),
          sourceIds: [
            ...new Set([
              ...accepted.flatMap((r) => r.sourceIds),
              ...(decision?.sourceIds ?? []),
            ]),
          ],
          expiresAt: new Date(
            Math.min(
              ...accepted.map((r) => Date.parse(r.expiresAt)),
              decision ? Date.parse(decision.expiresAt) : Infinity,
            ),
          ).toISOString(),
        };
  const money =
    physical &&
    reviewedValuation(input, physical, artifacts, {
      currentDecision,
      retainedOriginals,
    });
  if (monetaryView(input.category) && !money)
    issues.add(
      'A monetary estimate needs one separately reviewed historical valuation with the same endpoint, non-overlapping components, original sources, period and MYR price year.',
    );
  return {
    accepted: physical && {
      ...physical,
      ...(money
        ? {
            valuation: money.valuation,
            sourceIds: money.valuation.sourceIds,
            expiresAt: new Date(
              Math.min(
                Date.parse(physical.expiresAt),
                Date.parse(money.expiresAt),
              ),
            ).toISOString(),
          }
        : {}),
    },
    conflict,
    disputeClaim,
    reconciliation,
    issues: [...issues],
  };
}
