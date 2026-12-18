import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import type { DamageEvidenceMaintenance } from '../../app/capabilities/damage-evidence-maintenance/index.js';
import { researchInvestigationSchema } from '../../app/contracts/research-preview.js';
import { malaysia2015Sources } from '../../app/capabilities/damage-evidence/malaysia-2015.js';
import { setup } from './helpers/research-reuse.js';

const folder = process.env.HAZE_MY_2015_DIRECTORY;
const question =
  'How could Malaysia have reduced health losses from haze in 2015 by at least 10%?';

it('reports a gap if a registered original fails its integrity check without falling back to the network', async () => {
  const { service, repo, registry, directory, searches } = await setup();
  let network = 0;
  for (const t of createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory,
    malaysia2015Directory: directory,
    fetch: () => {
      network++;
      throw new Error('No remote fallback');
    },
  }))
    if (t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL) registry.tools.set(t.id, t);
  const task = service.mutation(identity, randomUUID(), question, (store) =>
    service.investigate(store, question, 'public_health', undefined),
  );
  await expect
    .poll(
      () => {
        service.tick(identity);
        return repo.byTask(task.task_id)?.finished_at;
      },
      { timeout: 18000 },
    )
    .toBeTruthy();
  const item = repo.byTask(task.task_id)!;
  expect(item.assessment).toMatchObject({
    status: 'gap',
    baseline: null,
    highestPotential: [],
  });
  expect(item.assessment?.peatland).toBeUndefined();
  expect(service.detail(repo, item.id)).not.toHaveProperty(
    'regional_model_check',
  );
  expect(item.assessment?.screening?.votes).toHaveLength(4);
  expect(item.assessment?.gaps.join(' ')).toMatch(/original Kiely/);
  expect(network + searches.length).toBe(0);
}, 30000);

if (folder)
  it('replays the genuine MOH revision through Manager, maintenance, memory and a new assessment', async () => {
    const { runtime, service, repo, registry, searches } = await setup();
    const maintenance = runtime.extension('damage-evidence-maintenance')!
      .service as DamageEvidenceMaintenance;
    service.attach(maintenance);
    const offline: typeof fetch = () => {
      throw new Error('Offline check attempted a network request.');
    };
    for (const t of createDamageEvidenceTools({
      mode: 'live',
      archiveRoot: maintenance.archive.root,
      fetch: offline,
      malaysia2015Directory: folder,
      malaysia2015Edition: 2016,
      onCapture: (result, request, context) => {
        maintenance.track(result.capture, request, context);
        return Promise.resolve();
      },
    }))
      if (
        [DAMAGE_DATA_ACQUIRE_TOOL, DAMAGE_DOCUMENT_ACQUIRE_TOOL].includes(t.id)
      )
        registry.tools.set(t.id, t);
    const reply = (await runtime.managerChat(
      {
        schema_version: 'haze.manager.chat.request.v1',
        turn_id: randomUUID(),
        conversation_id: randomUUID(),
        message: '@task ' + question,
      },
      randomUUID(),
    )) as { kind: string; task?: { task_id: string } };
    expect(reply.kind).toBe('task_admitted');
    const taskId = reply.task!.task_id;
    const id = repo.byTask(taskId)!.objective_id;
    async function current() {
      await expect
        .poll(
          () => {
            service.tick(identity);
            const task = runtime.store.read(
              repo.objective(id).task_id!,
              identity,
            );
            if (task.status === 'failed') return task.error?.message;
            return repo.currentForObjective(id).length === 1 ? 'ready' : '';
          },
          { timeout: 45000, interval: 300 },
        )
        .toBeTruthy();
      const task = runtime.store.read(repo.objective(id).task_id!, identity);
      expect(task.status, JSON.stringify(task.error)).toBe('completed');
      const record = repo.currentForObjective(id)[0]!;
      expect(record.charged.tool_calls).toBeLessThanOrEqual(40);
      expect(record.assessment?.screening?.votes).toHaveLength(4);
      const reviews = record.assessment!.screening!.votes.map((ref) =>
        runtime.store.artifact(ref.id, identity, ref),
      );
      expect(reviews.map((r) => r.content)).toMatchObject([
        { area: 'epidemiology', state: 'needs_review' },
        { area: 'economics', state: 'needs_review' },
        { area: 'statistics', state: 'needs_review' },
        { area: 'red-team', state: 'needs_review' },
      ]);
      const [health, economy, statistics, challenge] = reviews.map((r) =>
        record.assessment!.history.find((s) => s.sources.includes(r.id)),
      );
      expect(health?.result).toMatch(/DALY/i);
      expect(statistics?.result).toMatch(/paired uncertainty/i);
      expect(challenge?.result).toMatch(/proxy/i);
      expect(economy?.sources).toContain(
        record.assessment!.peatland!.sourceIds.population,
      );
      expect(economy?.result).toContain(
        record.assessment!.peatland!.edition === 2016 ? '10.50' : '10.26',
      );
      expect(record.assessment).toMatchObject({
        baseline: null,
        highestPotential: [],
        mostRobust: [],
        operationalAuthority: false,
        scientificallyQualified: false,
        peatland: {
          baselineUSD: 1300000000,
          avoidedUSD: 320000000,
          remainingUSD: 980000000,
          precision: {
            method: 'chart-resolution.v1',
            study: { segment: 40, scale: 498 },
            thesis: { segment: 18, scale: 219 },
            rangeOverlap: true,
            outcome: 'above',
          },
          scientificallyQualified: false,
        },
      });
      expect(task.result?.answer).toMatch(/320 million/);
      for (const source of malaysia2015Sources) {
        if (
          source.edition &&
          source.edition !== record.assessment!.peatland!.edition
        ) {
          expect(task.result?.answer).not.toContain(source.url);
          continue;
        }
        expect(task.result?.answer).toContain(source.title);
        expect(task.result?.answer).toContain(source.locator);
        expect(task.result?.answer).toContain(source.url);
      }
      expect(task.result?.answer).toMatch(/24\.6%/);
      expect(task.result?.answer).toMatch(/23\.2%.*26\.4%.*precision/i);
      expect(task.result?.answer).not.toMatch(/most robust|highest potential/i);
      expect(
        researchInvestigationSchema.parse(record).assessment?.peatland,
      ).toBeDefined();
      expect(service.library.isCurrent(repo.scope, record.id)).toBe(true);
      return record;
    }
    const original = await current();
    const details = researchInvestigationSchema.parse(
      service.detail(repo, original.id),
    );
    const check = {
      method: 'kiely-regional-mortality.v1',
      geography: 'Equatorial Asia',
      year: 2015,
      unit: 'modeled deaths',
      monthly: { with_fires: 369294, no_fires: 325253, attributable: 44041 },
      fortnightly: {
        with_fires: 329178,
        no_fires: 273359,
        attributable: 55819,
      },
      restoration: { remaining: 43905, avoided: 11914 },
      approximation: { remaining: 43530, avoided: 12289 },
      ranking_eligible: false,
    };
    expect(details).toHaveProperty('regional_model_check', check);
    for (const altered of [
      { geography: 'Malaysia' },
      { ranking_eligible: true },
      { restoration: { remaining: 43905, avoided: 44041 - 43905 } },
      { approximation: check.restoration },
    ]) {
      expect(
        researchInvestigationSchema.safeParse({
          ...details,
          regional_model_check: { ...check, ...altered },
        }).success,
      ).toBe(false);
    }
    expect(details.assessment?.sha256).toBe(original.assessment!.sha256);
    expect(details.assessment?.highestPotential).toEqual([]);
    expect(details.assessment?.mostRobust).toEqual([]);
    expect(original.assessment?.peatland?.limitations.join(' ')).toMatch(
      /reference 97.*count.*density/i,
    );
    const published = (id: string) =>
      service.library.search(repo.scope, id, {
        kind: 'simulation',
        geography: 'Malaysia',
      }).items;
    const [estimate] = published(original.id);
    expect(estimate).toMatchObject({
      kind: 'simulation',
      status: 'gap',
      verification: ['conditional'],
      episode: 'August–October 2015',
      unit: '2015 USD',
    });
    expect(estimate!.summary).toMatch(/peatland restoration/i);
    expect(estimate!.projectedResult).toMatch(/24\.6%.*10\.50/);
    expect
      .soft(estimate!.nextEvidence?.join(' '))
      .toMatch(
        /FINNpeatSM.*regional.*10\.5285\/fdae44ed-8b22-4935-b889-b4b271138385/i,
      );
    expect(estimate!.sources).toHaveLength(5);
    expect(
      service.library.search(repo.scope, original.id, { kind: 'plan' }).items,
    ).toEqual([]);
    expect(
      service.library.search(repo.scope, original.id, { kind: 'action' })
        .items[0]?.mechanism,
    ).toBe('peatland restoration');
    const prepared = service.library.prepareQuery(repo.scope, question);
    const repeat = service.mutation(identity, randomUUID(), question, (store) =>
      service.investigate(store, question, 'public_health', prepared),
    );
    const second = runtime.store.read(repeat.task_id, identity);
    const pins = Object.values(original.assessment!.peatland!.sourceIds);
    expect(second.original_request.context_refs.map((r) => r.id)).toEqual(
      expect.arrayContaining(pins),
    );
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(second.id)?.finished_at;
        },
        { timeout: 30000 },
      )
      .toBeTruthy();
    const repeated = repo.byTask(second.id)!;
    expect(repeated.current).toBe(true);
    expect(repeated.assessment?.peatland?.sourceIds).toEqual(
      original.assessment!.peatland!.sourceIds,
    );
    expect(repeated.assessment?.sha256).not.toBe(original.assessment!.sha256);
    async function ask(text: string) {
      const otherReply = (await runtime.managerChat(
        {
          schema_version: 'haze.manager.chat.request.v1',
          turn_id: randomUUID(),
          conversation_id: randomUUID(),
          message: '@task ' + text,
        },
        randomUUID(),
      )) as { kind: string; task?: { task_id: string } };
      expect(otherReply.kind).toBe('task_admitted');
      return otherReply.task!;
    }
    const paraphrase =
      'Which actions could have reduced health losses from haze in Malaysia in 2015 by at least 10%?';
    const suggested = await ask(paraphrase);
    const request = runtime.store.read(
      suggested.task_id,
      identity,
    ).original_request;
    expect(request.objective).toBe(paraphrase);
    expect(request.context_refs.map((ref) => ref.id).sort()).toEqual(
      [...pins].sort(),
    );
    expect(request.scope).toHaveProperty('reuse.kind', 'discovery');
    expect(request.scope).not.toHaveProperty('reuse.review');
    expect(request.scope).not.toHaveProperty('reuse.actions');
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(suggested.task_id)?.finished_at;
        },
        { timeout: 30000 },
      )
      .toBeTruthy();
    const proposed = repo.byTask(suggested.task_id)!;
    expect(proposed.charged.tool_calls).toBe(0);
    expect(proposed.assessment?.peatland?.sourceIds).toEqual(
      original.assessment!.peatland!.sourceIds,
    );
    expect(proposed.assessment?.sha256).not.toBe(original.assessment!.sha256);
    expect(proposed.assessment?.screening?.votes).toHaveLength(4);
    expect(proposed.assessment?.scientificallyQualified).toBe(false);
    // The per-resident question asks for a different view and needs its own capture.
    const independent = await ask(
      'Which actions could have reduced haze health costs per resident in Malaysia in 2015?',
    );
    expect(
      runtime.store.read(independent.task_id, identity).original_request.scope,
    ).not.toHaveProperty('reuse');
    expect(repo.byTask(independent.task_id)).toBeTruthy();
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(independent.task_id)?.finished_at;
        },
        { timeout: 30000 },
      )
      .toBeTruthy();
    const sibling = repo.byTask(independent.task_id)!;
    expect(sibling.assessment?.peatland?.edition).toBe(2016);
    expect(sibling.assessment!.peatland!.sourceIds.population).not.toBe(
      original.assessment!.peatland!.sourceIds.population,
    );
    expect(service.library.isCurrent(repo.scope, sibling.id)).toBe(true);
    const settings = repo.state().settings;
    runtime.store.transaction(() => {
      service.configure(repo, 1, {
        ...settings,
        concurrency: 1,
        categories: settings.categories.map((c) => ({ ...c, enabled: false })),
        daily: { model_calls: 150, tool_calls: 150, searches: 0 },
      });
      service.promote(repo, id, repo.objective(id).revision);
      service.control(repo, 2, 'start');
    });
    const estimated = await current();
    expect(estimated.assessment?.peatland).toMatchObject({
      edition: 2016,
      population: 30485200,
      perResidentUSD: {
        baseline: '42.64',
        remaining: '32.15',
        avoided: '10.50',
      },
    });
    const sub = maintenance
      .view(identity)
      .subscriptions.find((s) => s.task_id === estimated.task_id)!;
    expect(sub.request.source_id).toBe('my-2015-population');
    const update = () =>
      maintenance.refresh(sub.request, identity, new AbortController().signal, {
        fetch: offline,
        malaysia2015Directory: folder,
        malaysia2015Edition: 2017,
        sleep: async () => {},
      });
    const before = repo.objective(id).revision;
    await update();
    expect(repo.objective(id).revision).toBe(before + 1);
    expect(service.library.isCurrent(repo.scope, estimated.id)).toBe(false);
    expect(repo.attempt(estimated.id).current).toBe(false);
    expect(service.detail(repo, repeated.id).current).toBe(false);
    expect(service.detail(repo, repeated.id)).not.toHaveProperty(
      'regional_model_check',
    );
    expect(service.library.isCurrent(repo.scope, sibling.id)).toBe(false);
    expect(service.library.isCurrent(repo.scope, proposed.id)).toBe(false);
    expect(service.detail(repo, sibling.id).current).toBe(false);
    const final = await current();
    expect(service.detail(repo, final.id)).toHaveProperty(
      'regional_model_check',
      check,
    );
    const change = researchInvestigationSchema.parse(
      service.detail(repo, final.id),
    ).revision_comparison;
    expect(change?.previous_id).toBe(estimated.id);
    expect(change?.rows).toEqual(
      expect.arrayContaining([
        { label: 'Health Facts edition', before: '2016', after: '2017' },
        { label: 'Residents', before: '30,485,200', after: '31,186,100' },
        {
          label: 'Avoided loss per resident (2015 USD)',
          before: '10.50',
          after: '10.26',
        },
      ]),
    );
    expect(change?.note).toMatch(/national.*unchanged/i);
    expect(repo.attempt(final.id)).not.toHaveProperty('revision_comparison');
    expect(published(estimated.id)).toEqual([]);
    expect(published(final.id)[0]?.projectedResult).toMatch(/24\.6%.*10\.26/);
    expect(final.assessment?.peatland).toMatchObject({
      edition: 2017,
      population: 31186100,
      perResidentUSD: {
        baseline: '41.69',
        remaining: '31.42',
        avoided: '10.26',
      },
    });
    expect(final.assessment?.peatland?.sourceIds.population).not.toBe(
      estimated.assessment?.peatland?.sourceIds.population,
    );
    expect(repo.attempt(original.id).assessment?.peatland?.population).toBe(
      30485200,
    );
    await update();
    expect(repo.objective(id).revision).toBe(before + 1);
    expect(searches).toHaveLength(0);
    const snapshot = [estimated, final].map((r) => ({
      current: service.detail(repo, r.id).current,
      investigation: r.id,
      objectiveRevision: r.objective_revision,
      revisionComparison: service.detail(repo, r.id).revision_comparison,
      comparison: r.assessment!.peatland,
      history: r.assessment!.history,
      sources: r.assessment!.sources,
    }));
    expect(snapshot.map((s) => s.current)).toEqual([false, true]);
    if (process.env.HAZE_EXPORT_REPLAY === 'true')
      await writeFile(
        'tmp/malaysia-2015-agent-replay.json',
        JSON.stringify(
          {
            question,
            mode: 'Offline replay of original PDFs through the live research workflow with a scripted Manager',
            expertDecision: null,
            results: snapshot,
          },
          null,
          2,
        ) + '\n',
      );
  }, 150000);
else
  it.skip('Malaysia 2015 original PDFs require HAZE_MY_2015_DIRECTORY', () => {});
