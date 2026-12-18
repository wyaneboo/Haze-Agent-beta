import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

// PMC10686100.1 supplements, byte-checked against the country workbooks in
// the authors' EDMOND deposit doi:10.17617/3.T7XAXH, version 2.
const originals = [
  [
    'ref',
    6,
    73405,
    '5bb3962e59767aece27fddec041e285a6fc3161dce46e6d8f0655327fcecef1f',
    'reference exposure',
  ],
  [
    'noFFQ',
    5,
    73324,
    '5e2ada46e74c4b12be127e8c746a163f4a2014582a2d21f234f5a985af3a475f',
    '25% of the exposure reduction from fossil fuel phase-out',
  ],
  [
    'noFFH',
    4,
    73094,
    '5b0f52a743485eb556158cbcbd1bdc20c7a379142298963c546d3d04f425c54b',
    '50% of the exposure reduction from fossil fuel phase-out',
  ],
  [
    'noFF',
    3,
    70744,
    'db1c4eb15413ee6841ca6a5101e20c37a569af4c36f1acceffa0a569509e854f',
    'full fossil fuel phase-out',
  ],
] as const;

export const phaseoutSources = Object.freeze(
  originals.map(([scenario, number, size, sha256, description]) =>
    Object.freeze({
      scenario,
      id: 'bmj-2019-' + scenario,
      url:
        'https://pmc-oa-opendata.s3.amazonaws.com/PMC10686100.1/lelj077784.ww' +
        number +
        '.xlsx',
      size,
      sha256,
      description,
    }),
  ),
);

export type PhaseoutScenario = (typeof originals)[number][0];
export interface PhaseoutReport {
  scenario: PhaseoutScenario;
  value: number;
  lower: number;
  upper: number;
  locator: string;
}

// The pinned files use DEFLATE with both sizes in the ZIP local header.
// Read only the two known XML members. Never unpack an arbitrary workbook.
function member(bytes: Buffer, name: string, maxOutputLength: number) {
  const offset = bytes.indexOf(name) - 30;
  if (
    offset < 0 ||
    bytes.readUInt32LE(offset) !== 0x04034b50 ||
    bytes.readUInt16LE(offset + 8) !== 8 ||
    bytes.readUInt16LE(offset + 26) !== name.length
  )
    throw new Error('Unexpected BMJ workbook layout.');
  const start = offset + 30 + name.length + bytes.readUInt16LE(offset + 28);
  const end = start + bytes.readUInt32LE(offset + 18);
  return inflateRawSync(bytes.subarray(start, end), {
    maxOutputLength,
  }).toString('utf8');
}

export function phaseoutReport(
  bytes: Uint8Array,
  scenario: string,
): PhaseoutReport | undefined {
  const source = phaseoutSources.find((item) => item.scenario === scenario);
  if (!source || bytes.byteLength !== source.size) return;
  const workbook = Buffer.from(bytes);
  if (createHash('sha256').update(workbook).digest('hex') !== source.sha256)
    return;

  const strings = Array.from(
    member(workbook, 'xl/sharedStrings.xml', 10_000).matchAll(
      /<si><t(?: xml:space="preserve")?>([^<]*)<\/t><\/si>/g,
    ),
    (match) => match[1]!.trim(),
  );
  const sheet = member(workbook, 'xl/worksheets/sheet1.xml', 271_000);
  const cells = new Map<string, string | number>();
  for (const [, address, shared, raw] of sheet.matchAll(
    /<c r="((?:A|AI|AJ|AK)(?:1|177))"( t="s")?><v>(\d+(?:\.\d+)?)<\/v><\/c>/g,
  )) {
    const value = shared ? strings[Number(raw)] : Number(raw);
    if (value === undefined || cells.has(address!)) return;
    cells.set(address!, value);
  }
  if (
    cells.get('A1') !== 'country' ||
    cells.get('A177') !== 'Malaysia' ||
    cells.get('AI1') !== 'NCD+LRI+LRI5-_' + scenario ||
    cells.get('AJ1') !== 'CI lower limit' ||
    cells.get('AK1') !== 'CI upper limit'
  )
    return;
  const value = cells.get('AI177'),
    lower = cells.get('AJ177'),
    upper = cells.get('AK177');
  if (
    typeof value !== 'number' ||
    typeof lower !== 'number' ||
    typeof upper !== 'number' ||
    !(0 <= lower && lower <= value && value <= upper && Number.isFinite(upper))
  )
    return;
  return {
    scenario: source.scenario,
    value,
    lower,
    upper,
    locator:
      'Lelieveld et al. (BMJ 2023, doi:10.1136/bmj-2023-077784), ' +
      source.url.split('/').at(-1) +
      ', Sheet 1, A177 Malaysia, AI1:AK1 and AI177:AK177 (2019 PM2.5 deaths and 95% CI)',
  };
}
