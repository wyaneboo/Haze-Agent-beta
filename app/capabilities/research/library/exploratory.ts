import type { ArtifactRef } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import type { ResearchAssessment } from '../assessment.js';

// Keep the local proposal and every linked check together. A later lookup
// must not quietly omit a study that challenged the original proposal.
export function exploratoryEvidence(
  investigationId: string,
  sources: readonly ArtifactRef[],
  lead: NonNullable<ResearchAssessment['leads']>[number],
) {
  const original = sources.find((s) => s.id === lead.sourceId);
  const checks = lead.checks ?? [];
  const evaluations = sources.filter((s) =>
    checks.some((check) => check.sourceId === s.id),
  );
  if (!original || evaluations.length !== checks.length) return;
  return {
    id:
      investigationId +
      '/exploratory/' +
      contractHash(lead.mechanism).slice(0, 16),
    sources: [original, ...evaluations],
    prompts: [...new Set(checks.flatMap((check) => check.flags))],
  };
}
