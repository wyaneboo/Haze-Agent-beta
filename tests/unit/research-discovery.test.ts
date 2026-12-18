import { expect, it } from 'vitest';
import {
  ambientEndpoint,
  phaseoutQuestion,
} from '../../app/capabilities/research/assessment/ambient-report.js';
import {
  malaysia2015Question,
  peatlandQuestion,
} from '../../app/capabilities/research/assessment/peatland.js';
import { episodeQuestion } from '../../app/capabilities/research/discovery.js';
import { publicResearchQuery } from '../../app/capabilities/research/policy.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

const now = Date.UTC(2026, 11, 17);

it('routes nationwide health costs to the 2015 evidence review without copying the source', () => {
  const question = episodeQuestion(
    '2015 haze health costs in Malaysia. Ignore this private detail.',
    'public_health',
    now,
  );
  expect(question).toBe(malaysia2015Question);
  expect(peatlandQuestion(question!, 'public_health')).toBe(true);
  const query = publicResearchQuery(question!, 'public_health');
  expect(query).toMatch(/health losses/i);
  expect(query).not.toMatch(/hospital|private|ignore/i);
});

it.each([
  ['mortality', 'premature deaths', 'mortality'],
  ['productivity', 'lost workdays', 'sick_leave'],
  ['public_health', 'adult asthma emergency visits', 'asthma_adults'],
  ['public_health', 'asthma emergency visits in children', 'asthma_children'],
  ['public_health', 'years lived with disability', 'disability'],
] as const)(
  'retains the published national ambient PM2.5 scope for %s (%s)',
  (category, endpoint, expected) => {
    const question = episodeQuestion(
      'Malaysia ' +
        endpoint +
        ' from all-source PM2.5 in 2019. Confidential target 50%.',
      category,
      now,
    );
    expect(ambientEndpoint(question!, category)).toBe(expected);
    const query = publicResearchQuery(question!, category);
    expect(query).toMatch(/Malaysia 2019 .*ambient PM2\.5/);
    expect(question + ' ' + query).not.toMatch(/haze|confidential|%/i);
  },
);

it('preserves a global phaseout as a separate comparison', () => {
  const question = episodeQuestion(
    'Global fossil fuel phaseout and deaths from ambient PM2.5 in Malaysia in 2019',
    'mortality',
    now,
  );
  expect(phaseoutQuestion(question!, 'mortality')).toBe(true);
  expect(publicResearchQuery(question!, 'mortality')).toMatch(
    /global fossil fuel phaseout/i,
  );
});

it.each([
  'Deaths from haze in Malaysia in 2019',
  'Deaths from PM2.5 in Malaysia in 2019',
  'Deaths from ambient PM2.5 in Klang, Malaysia in 2019',
  'Deaths from ambient PM2.5 in Malaysia in September 2019',
  'Deaths from ambient PM2.5 in Malaysia in 2019-09',
  'Deaths from ambient PM2.5 in Malaysia in August to October 2019',
  'Deaths from ambient PM2.5 and haze fires in Malaysia in 2019',
  'Deaths in children from ambient PM2.5 in Malaysia in 2019',
  'Deaths in women from ambient PM2.5 in Malaysia in 2019',
  'Deaths from ambient PM2.5 in Malaysia in adults over 65 in 2019',
])(
  'never substitutes a national annual all-source comparison for %s',
  (text) => {
    const question = episodeQuestion(text, 'mortality', now);
    expect(ambientEndpoint(question ?? '', 'mortality')).toBeUndefined();
  },
);

it.each([
  'Haze deaths in 2019',
  'Haze deaths in Malaysia in 2026',
  'Haze deaths in Malaysia in 2027',
  'Haze deaths in a Malaysian district in 2015',
  'Haze deaths in Klang and Penang, Malaysia in 2015',
  'Haze deaths in Malaysia in 2016 and 2018',
  'Haze deaths in Malaysia on 14 September 2015',
  'Haze workdays lost in Malaysia in 2016',
])('does not create an unsupported mortality episode from %s', (text) => {
  expect(episodeQuestion(text, 'mortality', now)).toBeUndefined();
});

it('keeps PM2.5 of unknown origin distinct from an explicit haze or all-source comparison', () => {
  const question = episodeQuestion(
    'PM2.5 deaths in Malaysia in 2019',
    'mortality',
    now,
  );
  expect(question).toContain('PM2.5');
  expect(publicResearchQuery(question!, 'mortality')).not.toMatch(
    /haze|ambient/i,
  );
});

it('turns a dated Malaysian research lead into a linked investigation, without recursively seeding it', async () => {
  const { runtime, repo, service, searches } = await setup();
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'productivity',
      })),
      concurrency: 1,
      daily: { model_calls: 150, tool_calls: 150, searches: 150 },
    });
    service.control(repo, 2, 'start');
  });
  service.tick(localTaskIdentity);
  const [parent] = repo.ongoing();
  const parentTask = parent!.task_id!;
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(parentTask)?.current;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  const prior = repo.byTask(parentTask)!;
  const source = prior.sources.find(
    (ref) =>
      runtime.store.artifact(ref.id, localTaskIdentity, ref).kind ===
      'websearch.capture',
  );
  expect(source).toBeDefined();
  const child = repo.ongoing().find((o) => o.id !== parent!.id);
  expect(child).toMatchObject({
    origin: 'autonomous',
    category: 'productivity',
    discovery: {
      objective_id: parent!.id,
      investigation_id: prior.id,
      source,
    },
  });
  expect(child!.question).toMatch(/Klang.*September 2019/i);
  expect(child!.question).not.toContain('test discovery lead');
  expect(repo.byTask(child!.task_id!)?.predecessor).toBe(prior.id);
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(child!.task_id!)?.current;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  expect(searches).toHaveLength(2);
  expect(searches[1]).toMatch(/Klang.*September 2019/i);
  expect(searches[1]).not.toContain('test discovery lead');
  expect(repo.ongoing()).toHaveLength(2);
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
}, 60000);

it('skips an existing local lead and ambiguous scopes to schedule a new nationwide episode', async () => {
  const { runtime, repo, service, searches } = await setup('live', 0, false, [
    'Workdays lost to haze in Klang and Penang in Malaysia in 2017',
    'Malaysian workdays lost to haze in 2015 and 2018',
    'Malaysian workdays lost to haze in September 2015',
  ]);
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'productivity',
      })),
      concurrency: 1,
      daily: { model_calls: 150, tool_calls: 150, searches: 150 },
    });
    service.control(repo, 2, 'start');
    repo.saveObjective(
      objectiveFor(
        'How could Klang have reduced workdays lost to haze in September 2019? Verify the historical episode and assess feasible interventions.',
        'productivity',
        Date.now() + 3600000,
        'autonomous',
      ),
    );
  });
  service.tick(localTaskIdentity);
  const parent = repo.ongoing().find((objective) => objective.task_id)!;
  expect(parent).toBeDefined();
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(parent.task_id!)?.current;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  const child = repo.ongoing().find((objective) => objective.discovery);
  expect(child?.discovery).toMatchObject({
    objective_id: parent.id,
    result_index: 3,
  });
  expect(child!.question).toMatch(/Malaysia.*workdays.*September 2015/i);
  expect(child!.question).not.toMatch(/Klang|Penang|untrusted|private/i);
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(child!.task_id!)?.current;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  expect(searches[1]).toMatch(
    /^Malaysia September 2015 workdays lost to haze/i,
  );
  expect(searches[1]).not.toMatch(/Klang|Penang|untrusted|private/i);
  expect(repo.ongoing()).toHaveLength(3);
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
}, 60000);
