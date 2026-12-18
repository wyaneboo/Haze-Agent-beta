// After npm run build, use npm exec --package=@playwright/cli -- node scripts/verify-malaysia-review-form.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { peatlandDecisionSchema } from '../dist/contracts/peatland-review.js';

const require = createRequire(import.meta.url);
const { chromium } = require(
  require.resolve('playwright', {
    paths: [import.meta.dirname, ...process.env.PATH.split(delimiter)],
  }),
);
const bundle = process.env.HAZE_REVIEW_BUNDLE;
const folder = bundle
  ? pathToFileURL(bundle + '/')
  : new URL('../output/research/Malaysia_Haze_2015/', import.meta.url);
const template = JSON.parse(
  await readFile(new URL('decision-template.json', folder), 'utf8'),
);
assert.equal(peatlandDecisionSchema.safeParse(template).success, false);
const archive = bundle ?? process.env.HAZE_MY_2015_DIRECTORY;
if (archive) {
  const files = {
    manifest: 'case.json',
    study: 'sources/study.pdf',
    supplement: 'sources/supplement.pdf',
    review: 'sources/review.pdf',
    thesis: 'sources/thesis.pdf',
    population: 'sources/moh-2017.pdf',
    population_record: 'records/02-final.json',
  };
  for (const [name, path] of Object.entries(files)) {
    const digest = createHash('sha256')
      .update(await readFile(join(archive, path)))
      .digest('hex');
    assert.equal(template.sha256[name], digest, name);
  }
}
const url = new URL('review-form.html', folder);
await readFile(url, 'utf8');
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
});
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => {
    errors.push('Network attempted');
    return route.abort();
  });
  await page.goto(url.href);
  await page.getByText('Check the population grid.', { exact: true }).waitFor();
  const grid = JSON.parse(
    await readFile(new URL('population-grid-cross-check.json', folder), 'utf8'),
  );
  assert.equal(grid.sources.study.sha256, template.sha256.study);
  assert.equal(grid.sources.study.reference.doi, '10.7927/H4NP22DQ');
  if (bundle) {
    const { malaysia2015Sources } =
      await import('../dist/capabilities/damage-evidence/malaysia-2015.js');
    const links = await page
      .locator('a[href]')
      .evaluateAll((nodes) => nodes.map((node) => node.href));
    for (const source of malaysia2015Sources) {
      for (const pin of [source, source.record].filter(Boolean)) {
        const target = new URL(pin.file, folder);
        assert.ok(
          links.some((link) => link.split('#')[0] === target.href),
          pin.file,
        );
        assert.equal(
          createHash('sha256')
            .update(await readFile(target))
            .digest('hex'),
          pin.sha256,
        );
      }
    }
    for (const link of links) {
      assert.ok(link.startsWith(folder.href), link);
      await readFile(new URL(link.split('#')[0]));
    }
  }
  for (const width of [376, 1280]) {
    await page.setViewportSize({ width, height: 880 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    if (process.env.HAZE_EXPORT_REPLAY === 'true')
      await page.screenshot({
        path: 'tmp/malaysia-review-' + width + '.png',
        fullPage: true,
      });
  }
  const field = (name) => page.locator('[name="' + name + '"]');
  const submit = page.getByRole('button', { name: 'Download decision JSON' });
  const invalid = () =>
    page.evaluate(() => !document.querySelector('form').checkValidity());
  assert.equal(await invalid(), true);
  for (const key of ['national', 'per_resident'])
    assert.equal(await field(key).inputValue(), '');
  const when = (days) =>
    new Date(Date.now() + days * 86400000).toISOString().slice(0, 16);
  for (const [key, value] of Object.entries({
    reviewer: 'Software fixture only',
    qualification: 'Example only',
    disclosure: 'No real opinion',
    national_basis: 'No scientific decision. Fixture data.',
    per_resident_basis: 'Fixture only.',
    per_resident_questions: 'Check provenance.\nCheck rounding.',
    limitations: 'Illustrative data only.',
    decided: when(-2),
    expires: when(3),
  }))
    await field(key).fill(value);
  await field('national').selectOption('applicable');
  await field('per_resident').selectOption('unresolved');
  assert.equal(await invalid(), true);
  await field('independent').check();
  await field('national_questions').fill('Open issue');
  await submit.click();
  assert.equal(await invalid(), true);
  await field('national_questions').fill('');
  await field('expires').fill(when(-4));
  await submit.click();
  assert.equal(await invalid(), true);
  await field('expires').fill(when(3));
  await field('decided').fill(when(1));
  await submit.click();
  assert.equal(await invalid(), true);
  await field('decided').fill(when(-2));
  const ready = page.waitForEvent('download');
  await submit.click();
  const download = await ready;
  const raw = JSON.parse(await readFile(await download.path(), 'utf8'));
  await download.delete();
  const record = peatlandDecisionSchema.parse(raw);
  for (const key of [
    'case',
    'schema_version',
    'method',
    'edition',
    'intended_use',
    'sha256',
  ])
    assert.deepEqual(record[key], template[key]);
  assert.equal(record.national.verdict, 'applicable');
  assert.equal(record.per_resident.verdict, 'unresolved');
  assert.deepEqual(record.per_resident.unresolved_questions, [
    'Check provenance.',
    'Check rounding.',
  ]);
  assert.equal(
    Date.parse(record.decided_at) <= Date.now() &&
      Date.parse(record.expires_at) > Date.now(),
    true,
  );
  assert.deepEqual(errors, []);
  assert.equal(
    await page.evaluate(() => localStorage.length + sessionStorage.length),
    0,
  );
  console.log(
    'Passed offline rendering, required fields, separate decisions, date order, exact source hashes and schema. Fictional download deleted.',
  );
} finally {
  await browser.close();
}
