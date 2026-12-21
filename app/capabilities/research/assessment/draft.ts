import type { ResearchAssessment } from '../assessment.js';
import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import { exactEvidenceRef } from '../../damage-evidence-review/science.js';

function proposals(value: ResearchAssessment) {
  return value.candidates.map(
    ({
      id,
      version,
      name,
      action,
      claim,
      owner,
      trigger,
      costMYR,
      feasibility,
      dependencies,
      approvals,
      constraints,
      adverseEffects,
      uptake,
      gaps,
    }) => ({
      id,
      version,
      name,
      action,
      claim,
      owner,
      trigger,
      costMYR,
      ...(feasibility && { feasibility }),
      dependencies,
      approvals,
      constraints,
      adverseEffects,
      uptake,
      gaps,
    }),
  );
}

// The producer can supply a reproducible calculation, not a verdict on its own work.
export function draft(value: ResearchAssessment) {
  const { input, synthetic, baseline, unit, account, sources, manifest } =
    value;
  return {
    status: 'unreviewed',
    ...(value.ambient || value.peatland
      ? { comparisonHash: contractHash(value.ambient ?? value.peatland) }
      : {}),
    ...(value.peatland?.precision
      ? { chartPrecision: value.peatland.precision }
      : {}),
    ...(value.coverage?.readings?.length
      ? { readings: value.coverage.readings }
      : {}),
    ...(value.coverage?.primaryStudy
      ? { primaryStudy: value.coverage.primaryStudy }
      : {}),
    ...(value.coverage?.articleComparison
      ? { articleComparison: value.coverage.articleComparison }
      : {}),
    input,
    synthetic,
    baseline,
    unit,
    account,
    sources,
    manifest,
  };
}

export function proposalDraft(
  value: ResearchAssessment,
  calculation: Artifact,
) {
  return {
    calculation: exactEvidenceRef(calculation),
    proposals: proposals(value),
    ...(value.leads?.length ? { exploratory: value.leads } : {}),
    gaps: value.gaps,
  };
}
