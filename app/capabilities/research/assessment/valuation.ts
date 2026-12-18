import type { Artifact } from '../../../contracts/artifacts.js';
import { damageInputsSchema } from '../../../contracts/damage-account.js';
import type { DamageApplicability } from '../../../contracts/damage-evidence-review.js';
import { contractHash } from '../../../contracts/json.js';
import { researchValuationSchema } from '../../../contracts/research-valuation.js';
import { independentlyCheckDamageAccount } from '../../damage-appraisal/checker.js';
import { compileDamageAccount } from '../../damage-appraisal/methods.js';
import {
  assertScientificInputBindings,
  retainedArtifact,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import { renderExactDecimal } from '../../damage-reduction-planning/exact-comparison.js';
import { exact, product } from './exact.js';
import type { AssessmentInput } from './evidence.js';
import type { currentDecision, retainedOriginals } from './historical.js';

export interface ResearchValuation {
  view: 'financial_loss' | 'social_welfare';
  currency: 'MYR';
  priceYear: number;
  period: { start: string; end: string };
  valuationDate: string;
  basis: string;
  endpoint: string;
  unit: string;
  amount: string;
  physical: string;
  sourceIds: string[];
  proportional: boolean;
  sourceLocator: string;
  components: string[];
  unitValue: string;
  assumptions: string[];
}

type Physical = {
  scope: DamageApplicability;
  baseline: string;
  output: Artifact;
  sourceIds: string[];
};

export function monetaryView(category: string) {
  if (category === 'financial_losses') return 'financial_loss';
  if (category === 'social_welfare') return 'social_welfare';
}

export function reviewedValuation(
  input: AssessmentInput,
  physical: Physical,
  artifacts: readonly Artifact[],
  checks: {
    currentDecision: typeof currentDecision;
    retainedOriginals: typeof retainedOriginals;
  },
) {
  const view = monetaryView(input.category);
  // This accounting path measures financing or welfare. A resource payment
  // does not itself establish a loss of earnings, wages or GDP.
  if (
    !view ||
    /\b(?:income|wages?|earnings|gdp)\b/i.test(input.question.normalize('NFKC'))
  )
    return;
  const method =
    view === 'financial_loss' ? 'financial-incidence.v1' : 'social-welfare.v1';
  const matches = artifacts.flatMap((artifact) => {
    const parsed = researchValuationSchema.safeParse(artifact.content);
    return parsed.success &&
      parsed.data.method === method &&
      sameEvidenceRef(parsed.data.baseline, physical.output)
      ? [{ artifact, record: parsed.data }]
      : [];
  });
  if (matches.length !== 1) return;
  const { artifact, record } = matches[0]!;
  const decision = checks.currentDecision(
    artifact,
    method,
    [record.baseline, record.account_inputs, ...record.source_refs],
    artifacts,
    input.now,
  );
  if (!decision) return;
  try {
    const inputs = damageInputsSchema.parse(
      retainedArtifact(record.account_inputs, artifacts).content,
    );
    const { scope, effects, coverage, incidence } = inputs;
    const {
      reporting,
      effect_period: period,
      historical_scenario_id: scenario,
    } = scope;
    if (
      !reporting ||
      reporting.reporting_type !== 'historical_account' ||
      contractHash(reporting.applicability) !== contractHash(physical.scope) ||
      reporting.scientific_bindings.length !== 1 ||
      !sameEvidenceRef(
        reporting.scientific_bindings[0]!.method_output,
        physical.output,
      ) ||
      !physical.sourceIds.includes(
        reporting.scientific_bindings[0]!.expert_review.id,
      ) ||
      scope.endpoints.length !== 1 ||
      scope.endpoints[0] !== physical.scope.endpoint ||
      scope.currency !== 'MYR' ||
      scope.price_year !== Number(period.start.slice(0, 4)) ||
      scope.price_year !== Number(period.end.slice(0, 4)) ||
      scope.price_year !== Number(scope.valuation_date.slice(0, 4)) ||
      coverage.some((c) => c.origin === 'synthetic') ||
      effects.some((e) => e.origin === 'synthetic')
    )
      return;
    // One selected historical effect. Resource financing and welfare are
    // separate views. A boundary-crossing transfer has no linear mapping.
    const selected = effects.filter(
      (e) => e.included && e.scenario_id === scenario,
    );
    const effect = selected[0];
    if (
      selected.length !== 1 ||
      !effect ||
      effect.accounting_lens !== 'social_welfare' ||
      effect.status !== 'available' ||
      exact(String(effect.quantity)) !== exact(physical.baseline)
    )
      return;
    const unitValue = inputs.unit_values.find(
      (v) => v.unit_value_id === effect.unit_value_id,
    );
    const entries = incidence.filter((e) => e.effect_id === effect.effect_id);
    if (
      !unitValue ||
      entries.some(
        (e) =>
          e.financing_type === 'transfer' &&
          e.payer_in_boundary !== e.recipient_in_boundary,
      )
    )
      return;
    const shares = entries.filter(
      (e) => e.financing_type === 'resource_financing',
    );
    const sources = [
      ...unitValue.source_refs,
      ...shares.flatMap((e) => e.source_refs),
    ];
    const proportional = record.proportionality;
    if (
      sources.some(
        (ref) => !record.source_refs.some((r) => sameEvidenceRef(r, ref)),
      ) ||
      (proportional.supported &&
        !record.source_refs.some((r) =>
          sameEvidenceRef(r, proportional.source),
        ))
    )
      return;
    const sourceIds = [
      ...new Set([
        ...physical.sourceIds,
        ...decision.sourceIds,
        ...checks.retainedOriginals(inputs.source_refs, artifacts),
      ]),
    ];
    assertScientificInputBindings(
      inputs,
      artifacts,
      new Date(input.now).toISOString(),
    );
    const components = compileDamageAccount(inputs);
    if (
      components['damage.coverage'].status !==
        'complete_for_declared_imported_scope' ||
      !independentlyCheckDamageAccount(inputs, components).valid
    )
      return;
    const totals =
      view === 'financial_loss'
        ? components['damage.incidence'].financing_totals
        : components['damage.welfare'].totals;
    const rows = totals.filter(
      (row) =>
        row.scenario_id === scenario &&
        row.currency === scope.currency &&
        row.price_year === scope.price_year,
    );
    const rate = exact(String(unitValue.amount));
    if (rate === null || rate <= 0n || rows.length !== 1) return;
    const amount = product(exact(physical.baseline)!, rate);
    if (
      amount === null ||
      amount <= 0n ||
      exact(String(rows[0]!.amount)) !== amount
    )
      return;
    if (view === 'financial_loss' || shares.length) {
      let financed = 0n;
      for (const s of shares) {
        const part = exact(String(s.amount));
        if (part === null) return;
        financed += part;
      }
      if (financed !== amount) return;
    }
    const valuation: ResearchValuation = {
      view,
      currency: scope.currency,
      priceYear: scope.price_year,
      period,
      valuationDate: scope.valuation_date,
      basis: record.basis,
      endpoint: effect.endpoint_id,
      unit: effect.unit,
      amount: renderExactDecimal(amount),
      physical: physical.baseline,
      sourceIds,
      proportional: proportional.supported,
      sourceLocator: record.source_locator,
      components: unitValue.included_components,
      unitValue: renderExactDecimal(rate),
      assumptions: [
        unitValue.transfer_assumptions,
        unitValue.discount_assumptions,
        ...(proportional.supported
          ? [proportional.locator + ' — ' + proportional.rationale]
          : []),
      ],
    };
    return { valuation, expiresAt: decision.expiresAt };
  } catch {
    // Missing originals, scientific disagreement or accounting errors
    // withhold the valuation. The reviewed physical observation stays intact.
    return;
  }
}
