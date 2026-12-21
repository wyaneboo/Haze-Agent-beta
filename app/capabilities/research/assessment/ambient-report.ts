import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import {
  invalidComparisonConstraints,
  normaliseOptimisationIntent,
  targetPattern,
} from './constraints.js';

export const ambientReportUrl =
  'https://energyandcleanair.org/wp/wp-content/uploads/2022/06/HIA_AmbientAQ_Malaysia-FINAL.pdf';
export const ambientReportSize = 1888618;
export const ambientReportSha256 =
  '928dad913570e71e2bad6e997c41e43f82449869d9c3ec9584ded99eee0b0f91';

type Estimate = { value: number; lower: number; upper: number };
type Endpoint =
  | 'mortality'
  | 'sick_leave'
  | 'asthma_adults'
  | 'asthma_children'
  | 'disability';
type Scenario = {
  year: 2005 | 2021;
  limit: number;
  residual: Estimate;
  avoided: number;
  reductionPercent: number;
};

// Each interval is [start, end) in the text runs of PDF page 15 (object 91).
// Column order is observed 2019, WHO 2005, WHO 2021. Age groups and pollutant
// come from Table A-1 on PDF page 23. Omit unavailable asthma cells.
const layout = [
  [
    'mortality',
    'Non-communicable diseases and lower respiratory infections',
    '25–99',
    'premature deaths',
    16,
    20,
  ],
  ['sick_leave', 'Work absence', '20–65', 'sick leave days', 62, 68],
  [
    'asthma_adults',
    'Adult asthma emergency room visits',
    '18–99',
    'visits',
    45,
    47,
  ],
  [
    'asthma_children',
    'Child asthma emergency room visits',
    '0–17',
    'visits',
    50,
    52,
  ],
  [
    'disability',
    'Disability from COPD, diabetes and stroke',
    '25–99',
    'years lived with disability',
    69,
    75,
  ],
] as const;

// Reject unsupported qualifiers rather than transfer an annual national estimate.
const vocabulary = new Set(
  'a about air all an and annual annually as assessment at attributable avoid avoided baseline be been burden by can cases change compare comparison could days did due during economic effect estimate estimated estimates evidence exposure fewer for from goal guideline guidelines had has have health historical how if impact impacts in is least loss lost malaysia malaysian many meet meeting met national nationwide of on or outcome outcomes per physical please pollution prevent prevented projected proposal proposals published reduce reduced reduction reductions reference report research results risk scenario scenarios source sources standard standards target that the their this to under was we were what which who with would year'.split(
    ' ',
  ),
);

export function ambientEndpoint(
  question: string,
  category: string,
): Endpoint | undefined {
  if (invalidComparisonConstraints(question)) return;
  const text = normaliseOptimisationIntent(question.normalize('NFKC'))
    .toLowerCase()
    .replace(/[’']s\b/g, '');
  const pm =
    /\b(?:all[ -]sources?|ambient) pm\s*2\.?5\b|\bpm\s*2\.?5 (?:from )?all[ -]sources?\b/;
  if (!/\bmalaysian?\b/.test(text) || !/\b2019\b/.test(text) || !pm.test(text))
    return;
  let endpoint: Endpoint;
  let rest = text
    .replace(pm, ' ')
    .replace(/\b2019\b/, ' ')
    .replace(targetPattern, ' ');
  if (category === 'mortality' && /\b(?:deaths?|mortality)\b/.test(text)) {
    endpoint = 'mortality';
    rest = rest.replace(
      /\b(?:premature|deaths?|mortality|adult|adults)\b/g,
      ' ',
    );
  } else if (
    category === 'productivity' &&
    /\b(?:work[ -]?days?|sick (?:leave|days?)|work absence)\b/.test(text)
  ) {
    endpoint = 'sick_leave';
    rest = rest.replace(
      /\b(?:work[ -]?days?|sick (?:leave|days?)|work absence)\b/g,
      ' ',
    );
  } else if (
    category === 'public_health' &&
    /\b(?:ylds?|years lived with disabilit(?:y|ies))\b/.test(text)
  ) {
    endpoint = 'disability';
    rest = rest.replace(
      /\b(?:ylds?|years lived with disabilit(?:y|ies))\b/g,
      ' ',
    );
  } else if (
    category === 'public_health' &&
    /\basthma\b/.test(text) &&
    /\b(?:emergency(?: room| department)?|er) visits?\b/.test(text)
  ) {
    const adults = /\badults?\b/.test(text);
    const children = /\b(?:child|children)\b/.test(text);
    if (adults === children) return;
    endpoint = adults ? 'asthma_adults' : 'asthma_children';
    rest = rest.replace(
      /\b(?:adults?|child|children|asthma|emergency|room|department|er|visits?)\b/g,
      ' ',
    );
  } else return;
  if (
    rest.split(/[\s,.:?!()/-]+/).every((word) => !word || vocabulary.has(word))
  )
    return endpoint;
}

export function phaseoutQuestion(question: string, category: string) {
  const text = question.normalize('NFKC').toLowerCase();
  const intervention =
    /\b(?:(?:global|worldwide) (?:fossil[ -]fuels? phase[ -]?out|phase[ -]?out of fossil[ -]fuels?)|(?:phasing|phase) out fossil[ -]fuels? (?:globally|worldwide))\b/;
  if (!intervention.test(text) || /\badults?\b/.test(text)) return false;
  const scope = text
    .replace(intervention, ' ')
    .replace(/\b(?:ambient )?pm\s*2\.?5\b/, 'ambient pm2.5');
  return ambientEndpoint(scope, category) === 'mortality';
}

function estimate(value: number, lower: number, upper: number): Estimate {
  if (
    ![value, lower, upper].every(Number.isSafeInteger) ||
    lower < 0 ||
    lower > value ||
    value > upper
  ) {
    throw new Error('Invalid published estimate');
  }
  return { value, lower, upper };
}

function scenario(
  year: Scenario['year'],
  baseline: Estimate,
  residual: Estimate,
): Scenario {
  const avoided = baseline.value - residual.value;
  if (baseline.value <= 0 || avoided < 0) throw new Error('Invalid comparison');
  return {
    year,
    limit: year === 2005 ? 10 : 5,
    residual,
    avoided,
    reductionPercent: (100 * avoided) / baseline.value,
  };
}

export function ambientComparisons(numbers: readonly number[]) {
  if (numbers.length !== 6 && numbers.length !== 9)
    throw new Error('Unexpected table layout');
  const cell = (i: number) =>
    estimate(numbers[i]!, numbers[i + 1]!, numbers[i + 2]!);
  const baseline = cell(0);
  const scenarios = [scenario(2005, baseline, cell(3))];
  if (numbers.length === 9) scenarios.push(scenario(2021, baseline, cell(6)));
  return { baseline, scenarios };
}

// Decode only the pinned regular/bold font digits. Other glyphs delimit
// values apart from the thousands separator. No general PDF parsing.
function extract(bytes: Uint8Array) {
  const stream = inflateSync(bytes.subarray(1692950, 1698951), {
    maxOutputLength: 65628,
  });
  const runs = Array.from(
    stream.toString('latin1').matchAll(/BT\s+\/F\d+\s+([\s\S]*?)ET/g),
    (run) =>
      Array.from(run[1]!.matchAll(/<([A-F0-9]{4})> Tj/g), (m) => {
        const glyph = parseInt(m[1]!, 16);
        if (glyph === 0x422) return '';
        return glyph >= 0x40d && glyph <= 0x416 ? String(glyph - 0x40d) : ' ';
      }).join(''),
  );
  const rows = layout.map(([endpoint, label, ages, unit, first, end]) => {
    const numbers = runs
      .slice(first, end)
      .join(' ')
      .trim()
      .split(/\s+/)
      .map(Number);
    const hasSecond = !endpoint.startsWith('asthma_');
    if (numbers.length !== (hasSecond ? 9 : 6))
      throw new Error('Unexpected table layout');
    return {
      endpoint,
      label,
      population: 'Ages ' + ages,
      unit,
      pollutant: 'PM2.5' as const,
      ...ambientComparisons(numbers),
    };
  });
  return {
    sourceUrl: ambientReportUrl,
    sha256: ambientReportSha256,
    locator:
      'CREA and Greenpeace Malaysia (2022), both tables labelled Table 3 on PDF pages 14–15, Table A-1 on page 23, guideline levels on page 4',
    scope: 'Malaysia, 2019, all-source ambient PM2.5',
    rows,
    limitations: [
      'Annual national model estimates. Fire-specific, district and monthly effects remain unknown.',
      'Scenarios assume annual PM2.5 guideline levels in µg/m³. The 2021 guideline is a retrospective comparison. Neither scenario demonstrates an implemented policy or measured effect.',
      'Ranges apply to individual published estimates. Paired uncertainty for the differences and scenario pass rates is unavailable.',
      'The report gives no 2021 asthma visit estimates. Physical endpoints follow Table A-1. The economic discussion also mentions ozone for asthma. Costs are outside this comparison.',
      'The disability comparison uses table cells. The 2005 difference is 35.42% from those cells, while the narrative states 38%.',
    ],
    scientificallyQualified: false as const,
  };
}
export type AmbientReport = ReturnType<typeof extract>;

export function ambientReport(bytes: Uint8Array): AmbientReport | undefined {
  if (
    bytes.byteLength !== ambientReportSize ||
    createHash('sha256').update(bytes).digest('hex') !== ambientReportSha256
  )
    return;
  return extract(bytes);
}
