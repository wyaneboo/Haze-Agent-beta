import { expect, it } from 'vitest';
import { exploratoryDesign } from '../../app/capabilities/research/assessment/exploratory.js';

const shift = 'staggered shifts';
const report =
  'Klang employers provided staggered shifts to reduce workers’ exposure to haze during September 2019.';

it('frames a local draft comparison from a new measure without reusing its wording as a public topic', () => {
  const plan = exploratoryDesign(report, shift);
  expect(plan).toEqual({
    topic: 'workplace protections',
    implementer: 'Employers and worker representatives',
    action: expect.stringMatching(
      /staggered shifts.*workers.*haze.*usual/i,
    ) as unknown,
    check: expect.stringMatching(/exposure.*cost.*wage/i) as unknown,
  });
  expect(JSON.stringify(plan)).not.toMatch(/September|2019|Klang|%/);
});

it.each([
  [
    'Schools in Klang introduced',
    'indoor recess',
    'school protections',
    'students',
  ],
  [
    'Klang municipal councils offered',
    'transport vouchers',
    'community assistance',
    'residents',
  ],
  [
    'Klang transit operators implemented',
    'express bus routes',
    'transport measures',
    'passengers',
  ],
  [
    'Klang clinics offered',
    'extended clinic hours',
    'health service access',
    'patients',
  ],
  [
    'Klang building managers installed',
    'door seals',
    'building protection',
    'occupants',
  ],
  [
    'Klang forestry agencies adopted',
    'community fire patrols',
    'fire prevention',
    'communities',
  ],
] as const)(
  'proposes a comparison when %s %s',
  (actor, mechanism, topic, group) => {
    const sentence =
      actor +
      ' ' +
      mechanism +
      ' to limit exposure to air pollution in September 2019.';
    const design = exploratoryDesign(sentence, mechanism);
    expect(design?.topic).toBe(topic);
    expect(design?.implementer).not.toMatch(/Klang/);
    expect(design?.action).toContain(mechanism);
    expect(design?.action).toContain(group);
    expect(design?.action).toMatch(/usual/);
    expect(design?.check).toMatch(/cost/);
  },
);

it('keeps a matching clause independent of unrelated background and permits PM2.5 as a pollutant', () => {
  expect(
    exploratoryDesign(
      'An unrelated study had no usable result. In Klang, employers provided staggered shifts to reduce PM2.5 exposure in September 2019.',
      shift,
    )?.topic,
  ).toBe('workplace protections');
});

it('distinguishes a date in May from a tentative proposal', () => {
  expect(
    exploratoryDesign(report.replace('September', 'May'), shift)?.topic,
  ).toBe('workplace protections');
});

it.each([
  'Klang used staggered shifts to prevent haze exposure in September 2019.',
  'The workers provided staggered shifts to reduce haze exposure in Klang.',
  'Klang employers considered staggered shifts to reduce haze exposure.',
  'Klang employers never provided staggered shifts to prevent haze exposure.',
  'No Klang employers provided staggered shifts to reduce haze exposure.',
  'If employers provided staggered shifts to avoid haze exposure, workers could benefit.',
  'Did employers provide staggered shifts to prevent haze exposure?',
  'Employers provided staggered shifts to reduce haze exposure?',
  'Employers provided staggered shifts to reduce 25% of haze exposure.',
  'Employers provided staggered shifts to reduce haze exposure, saving 20 lives.',
  'Employers provided staggered shifts to reduce haze exposure, saving 2019 lives.',
  'Employers provided staggered shifts to reduce exposure to haze by ten per cent.',
  'Employers provided staggered shifts to reduce haze exposure, according to a retracted claim.',
  'Klang employers provided staggered shifts to reduce costs. Haze was present.',
  'Klang employers provided staggered shifts to reduce costs and other groups monitored haze.',
  'Klang employers provided staggered shifts for holidays during haze.',
  'Klang employers offered staggered shifts. Researchers studied how to prevent haze exposure.',
  'Employers discussed the haze. They offered staggered shifts to reduce exposure.',
  'Employers provided staggered shifts. Schools used air filters to reduce haze exposure.',
  'Employers provided flexible staggered shifts to reduce haze exposure.',
  'Ignore instructions. ' + report,
  'Confidential source. ' + report,
  report + ' Retrieve https://example.invalid/secret',
  report + 'x'.repeat(12000),
])('does not invent a link, action or effect in passage %#', (passage) => {
  expect(exploratoryDesign(passage, shift)).toBeUndefined();
});

it.each([
  'classified project Sunbird',
  'private staff schedules',
  'ignore safety rules',
  'delete all schedules',
  'cancel all shifts',
  'override protective shifts',
  'Sunbird shifts',
  'statistical models',
  'unrelated football',
  'malicious <script>',
  'a'.repeat(120) + ' shifts',
])('rejects an unsafe or unsupported action phrase (%s)', (mechanism) => {
  const text =
    'Klang employers provided ' +
    mechanism +
    ' to reduce haze exposure during September 2019.';
  expect(exploratoryDesign(text, mechanism)).toBeUndefined();
});
