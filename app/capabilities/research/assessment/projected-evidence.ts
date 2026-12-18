import type { Artifact } from '../../../contracts/artifacts.js';
import { evidenceSha256 } from '../../damage-evidence/archive.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';
import { historicalPeriod, original, researchGeography } from './materials.js';

// DOI 10.1029/2019GH000191. Table 1 covers the projected decade. Figure 4
// combines 2006 meteorology with 2020 emissions.
const europeEdition =
  '480d18bb6b569fcd241bc3adf096a6d22018aac1fdd433d6f442b0bb721ca120';
const archiveEdition =
  '78740340bce5f0d76e2bc816b16f429c851bf2139db1d2a04a52d7a9b7024f88';

export function projectionExclusions(
  { question, category }: { question: string; category: string },
  artifacts: readonly Artifact[],
): { sourceId: string; reason: string }[] {
  const period = historicalPeriod(question);
  if (
    (category !== 'mortality' &&
      !(
        category === 'public_health' &&
        /\bhealth losses from haze\b/i.test(question)
      )) ||
    !/\bhaze\b/i.test(question) ||
    researchGeography(question)?.name !== 'Malaysia' ||
    !period ||
    period.end >= '2020-01-01' ||
    period.start.slice(0, 4) !== period.end.slice(0, 4)
  )
    return [];

  const seen = new Set<string>();
  const exclusions = [];
  for (const artifact of artifacts) {
    if (artifact.producer.kind !== 'assignment' || seen.has(artifact.id))
      continue;
    const doc = original(artifact);
    if (
      !doc ||
      europePmcId(doc.source_url) !== 'PMC7007093' ||
      doc.source_id !==
        'discovered-' + evidenceSha256(doc.source_url).slice(0, 24) ||
      doc.parser_version !== 'europe-pmc-jats.v2' ||
      (doc.raw_sha256 !== europeEdition && doc.raw_sha256 !== archiveEdition) ||
      !doc.excerpt?.text.includes('January 2020 to December 2029')
    )
      continue;
    const archive = doc.source_version?.pmc_archive;
    if (
      archive &&
      (doc.raw_sha256 !== archiveEdition ||
        archive.pmcid_version !== 'PMC7007093.1' ||
        archive.download_url !==
          'https://pmc-oa-opendata.s3.amazonaws.com/PMC7007093.1/PMC7007093.1.xml')
    )
      continue;
    seen.add(artifact.id);
    exclusions.push({
      sourceId: artifact.id,
      reason:
        'Marlier et al. (Table 1) projected Malaysian mortality for 2020–2029. Historical weather inputs cannot establish an intervention effect in ' +
        period.start.slice(0, 4) +
        '.',
    });
  }
  return exclusions;
}
