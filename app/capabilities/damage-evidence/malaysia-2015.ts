import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { evidenceSha256 } from './archive.js';
import { verifyMalaysiaFigure } from './malaysia-figures.js';
import type {
  AcquisitionSelection,
  EvidenceSourceDefinition,
  NormalizedEvidenceValue,
} from './contracts.js';

export const malaysia2015Parser = 'my-2015.v1';
export const malaysia2015Manifest = {
  file: 'case.json',
  size: 8384,
  sha256: '6a63dbedca35057c1920335f56c4e9a7ffdb100213544dd0f2ba9415c292dde8',
} as const;
export const malaysia2015Period = { start: '2015-01-01', end: '2015-12-31' };

interface FilePin {
  file: string;
  size: number;
  sha256: string;
}

type Release = FilePin & {
  id: string;
  title: string;
  url: string;
  locator: string;
} & (
    | { edition?: never; text: string }
    | { edition: 2016 | 2017; thousands: number; record: FilePin }
  );

const populationLocator =
  'PDF p. 2, Population and Vital Statistics, total population (thousands), 2015 total and footnote (a)';

// The transcriptions apply only to these exact PDF releases. The two MOH
// editions intentionally share an ID so a refresh compares the same series.
export const malaysia2015Sources: readonly Release[] = [
  {
    id: 'my-2015-study',
    title:
      'Kiely et al. (2021), Assessing costs of Indonesian fires and the benefits of restoring peatland',
    file: 'sources/study.pdf',
    size: 1285040,
    sha256: '7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86',
    url: 'https://link.springer.com/content/pdf/10.1038/s41467-021-27353-x.pdf',
    locator: 'PDF p. 2, pp. 4–5, p. 6 Figure 5 and pp. 7–8',
    text: 'The study values Malaysia’s modeled 2015 fire PM2.5 health burden at US$1.3 billion. It models targeted restoration of 2.49 million hectares in Sumatra and Kalimantan. The Malaysia segment in Figure 5 suggests approximately US$320 million avoided, digitized from the chart (40 of 498 pixels across a US$4 billion scale). The authors used an Indonesia-derived US$4,710 per DALY, which may understate losses in Malaysia.',
  },
  {
    id: 'my-2015-supplement',
    title: 'Kiely et al. (2021), supplementary information',
    file: 'sources/supplement.pdf',
    size: 411631,
    sha256: 'de149dc1293cace945bd02cc91caf76000e1539e705405f855a662a7c106f48e',
    url: 'https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/MediaObjects/41467_2021_27353_MOESM1_ESM.pdf',
    locator: 'PDF pp. 4–5, sections 4–5 and Table 5',
    text: 'The supplement describes the country allocation of health burdens and an emissions-based approximation. Regional mortality totals cannot be assigned to Malaysia alone.',
  },
  {
    id: 'my-2015-review',
    title: 'Nature Communications (2021), peer review file for Kiely et al.',
    file: 'sources/review.pdf',
    size: 417020,
    sha256: '1950776743f63b6c0e5cafe8c3a76160c36128424844a96c0749dfae133f3c36',
    url: 'https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/MediaObjects/41467_2021_27353_MOESM2_ESM.pdf',
    locator: 'PDF pp. 3–5, 14–15, 17–18 and 24, referees 2 and 3',
    text: 'The referees questioned the protected-area proxy for restored peatland and health valuation in Malaysia and Singapore. Their support for publication does not approve this chart extraction or per-resident calculation.',
  },
  {
    id: 'my-2015-thesis',
    title:
      'Laura Frances Kiely (2020), Peat and vegetation fires in Equatorial Asia',
    file: 'sources/thesis.pdf',
    size: 5913900,
    sha256: '0b4d45780fab4f9f566c9228e8164e9bef2361ee7771f5d34fc4266fa1286b2f',
    url: 'https://etheses.whiterose.ac.uk/id/eprint/28571/1/Kiely_L_SEE_PhD_2020.pdf',
    locator: 'PDF pp. 140, 144 and 150–151, chapter 4',
    text: 'The earlier thesis reports US$28.8 billion in combined 2015 losses and US$1.3 billion for Malaysia’s health burden. The later paper retains the rounded Malaysia estimate.',
  },
  {
    id: 'my-2015-population',
    title: 'Ministry of Health Malaysia, Health Facts 2016',
    edition: 2016,
    file: 'sources/moh-2016.pdf',
    size: 4616940,
    sha256: '2f51a68bc0167c80a43d0b64cd57c6af3322acf5d959aad5e91d8a7446a5b71a',
    url: 'https://www.moh.gov.my/images/04-penerbitan/health-facts/KKM%20HEALTH%20FACTS%202016.pdf',
    locator: populationLocator,
    thousands: 30485.2,
    record: {
      file: 'records/01-estimate.json',
      size: 814,
      sha256:
        'f78f41bfb1681650f3914479f2edfbe79ce5ce1bac2b16cd01d42a79730f11c7',
    },
  },
  {
    id: 'my-2015-population',
    title: 'Ministry of Health Malaysia, Health Facts 2017',
    edition: 2017,
    file: 'sources/moh-2017.pdf',
    size: 4767195,
    sha256: 'bc3ab272cb44bd51c58ee91c0b7e6b2528e7a592408d082cd28d5cebc0346f77',
    url: 'https://myhdw.moh.gov.my/public/documents/20186/150084/HEALTH+FACTS+2017/98041185-ce34-4877-9ea1-4d5341e43187?version=1.1&download=true',
    locator: populationLocator,
    thousands: 31186.1,
    record: {
      file: 'records/02-final.json',
      size: 862,
      sha256:
        'f482e49073581549a5f369fc88a2298e6671053a577d0e2456e9aae1c8350740',
    },
  },
];

function releaseFor(source: EvidenceSourceDefinition) {
  const release = malaysia2015Sources.find(
    (item) => item.id === source.id && item.url === source.endpoint,
  );
  if (!release) throw new Error('Unknown Malaysia 2015 source release.');
  return release;
}

function checkPin(pin: FilePin, bytes: Uint8Array) {
  if (bytes.byteLength !== pin.size || evidenceSha256(bytes) !== pin.sha256)
    throw new Error(`SHA-256 integrity check failed for ${pin.file}.`);
}

/** Only fixed, host-selected paths are read. Never expose a local path in a capture. */
export async function localMalaysia2015(
  source: EvidenceSourceDefinition,
  directory: string,
  signal: AbortSignal,
) {
  const release = releaseFor(source);
  async function read(pin: FilePin) {
    signal.throwIfAborted();
    const handle = await open(join(directory, pin.file), 'r').catch(() => {
      throw new Error(`Missing or unreadable Malaysia evidence ${pin.file}.`);
    });
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== pin.size)
        throw new Error(`File integrity check failed for ${pin.file}.`);
      return await handle.readFile({ signal });
    } finally {
      await handle.close();
    }
  }
  checkPin(malaysia2015Manifest, await read(malaysia2015Manifest));
  if (release.edition) checkPin(release.record, await read(release.record));
  // The same PDF pin and normalization run for local and HTTPS acquisitions.
  return {
    bytes: await read(release),
    response: {
      status: null,
      headers: new Headers({ 'content-type': 'application/pdf' }),
    },
    redirects: [],
  };
}

export function normalizeMalaysia2015(
  source: EvidenceSourceDefinition,
  raw: Uint8Array,
  selection: AcquisitionSelection,
) {
  const release = releaseFor(source);
  checkPin(release, raw);
  verifyMalaysiaFigure(release.id, raw);
  const values: NormalizedEvidenceValue[] = [];
  if (!release.edition)
    return {
      values,
      gaps: [],
      excerpt: { text: release.text, locator: release.locator },
    };
  if (
    selection.period.start !== malaysia2015Period.start ||
    selection.period.end !== malaysia2015Period.end ||
    selection.district ||
    selection.state ||
    selection.latitude !== undefined ||
    selection.longitude !== undefined ||
    selection.age !== 'overall' ||
    selection.ethnicity !== 'overall' ||
    selection.sex !== 'both'
  )
    throw new Error(
      'Health Facts requires the 2015 national population, all residents.',
    );
  values.push({
    input: 'population',
    value: release.thousands * 1000,
    unit: 'people',
    period: { ...malaysia2015Period },
    geography: { level: 'country', name: 'Malaysia', boundary_version: null },
    strata: { sex: 'both', age: 'overall', ethnicity: 'overall' },
    currency: null,
    price_year: null,
    source_locator: release.locator,
    transformation: {
      operation: 'multiply',
      factor: 1000,
      original_value: release.thousands,
      original_unit: 'thousand_persons',
    },
  });
  return { values, gaps: [], excerpt: null };
}
