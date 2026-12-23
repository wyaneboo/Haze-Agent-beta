import { z } from 'zod';
import { TaskError } from '../../contracts/tasks.js';
import {
  researchControlSchema as control,
  researchAdvanceSchema as advance,
  researchRunNextSchema as runNext,
  researchSettingsRequestSchema as settings,
  researchPromoteSchema as promote,
  researchPairedUpdateSchema as pairedUpdate,
  researchReplaceSchema as replace,
  researchObjectiveRequestSchema as create,
} from '../../contracts/research.js';
import type {
  TaskRuntimeExtension,
  TaskRuntimeExtensionHost,
  TaskExtensionHttpRequest,
} from '../../orchestration/ports.js';
import { ResearchCoordinator } from './coordinator.js';
import { invalid, missing, categoryFor } from './policy.js';

export { ResearchCoordinator };
const prefix = '/api/research';
const uuid = z.uuid();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    invalid(
      'Invalid research request. Check ' +
        (parsed.error.issues[0]?.path.join('.') || 'the request fields') +
        '.',
    );
  return parsed.data;
}
function page(query: URLSearchParams, fields: string[] = []) {
  for (const key of query.keys())
    if (
      !['limit', 'offset', ...fields].includes(key) ||
      query.getAll(key).length !== 1
    )
      invalid('Use supported query parameters only once.');
  const count = (name: string, fallback: number, min: number, max: number) => {
    const value = query.get(name);
    if (value === null) return fallback;
    if (
      !/^(0|[1-9]\d*)$/.test(value) ||
      Number(value) < min ||
      Number(value) > max
    )
      invalid('Invalid page bounds.');
    return Number(value);
  };
  return {
    limit: count('limit', 10, 1, 30),
    offset: count('offset', 0, 0, 1000000),
  };
}
function route(
  service: ResearchCoordinator,
  request: TaskExtensionHttpRequest,
) {
  const { pathname, method, query, identity, key, body } = request;
  const path = pathname.slice(prefix.length);
  const objective = /^\/objectives\/([^/]+)\/(history|promote|paired)$/.exec(
    path,
  );
  const detail = /^\/investigations\/([^/]+)$/.exec(path);
  const repo = service.repository(identity);
  const ok = (body: unknown) => ({ status: 200, body });
  if (method === 'GET') {
    if (path === '/objectives') {
      const paging = page(query, ['task_id']);
      return ok(
        repo.list(
          paging,
          query.has('task_id') ? parse(uuid, query.get('task_id')) : undefined,
        ),
      );
    }
    if (path === '/library') {
      const paging = page(query, ['q', 'kind']);
      const kind = query.has('kind')
        ? parse(
            z.enum(['investigation', 'action', 'plan', 'simulation']),
            query.get('kind'),
          )
        : undefined;
      const result = service.library.search(
        repo.scope,
        parse(z.string().max(512), query.get('q') ?? ''),
        { ...paging, kind, includeStale: true },
      );
      return ok({
        ...result,
        items: result.items.map((entry) => ({
          ...entry,
          investigation_id: entry.investigationId,
        })),
      });
    }
    if (objective && objective[2] === 'history')
      return ok(service.history(repo, parse(uuid, objective[1]), page(query)));
    if (query.size) invalid('Unsupported research query.');
    if (path === '/status') return ok(service.status(repo));
    if (detail) return ok(service.detail(repo, parse(uuid, detail[1])));
  } else if (method === 'POST') {
    if (query.size)
      invalid('Research mutations do not accept query parameters.');
    if (!key || !/^[\x21-\x7e]{1,200}$/.test(key))
      invalid('Supply an Idempotency-Key.');
    const creation = path === '/objectives' ? parse(create, body) : undefined;
    const prepared = creation
      ? service.library.prepareQuery(repo.scope, creation.question)
      : undefined;
    return service.mutation(identity, key, { path, body }, (store) => {
      if (path === '/control') {
        const input = parse(control, body);
        return ok(
          service.control(store, input.expected_revision, input.action),
        );
      }
      if (path === '/advance')
        return ok(service.advance(store, parse(advance, body)));
      if (path === '/run-next')
        return ok(service.runNext(store, parse(runNext, body)));
      if (path === '/replace')
        return ok(service.replace(store, parse(replace, body)));
      if (path === '/settings') {
        const input = parse(settings, body);
        return ok(
          service.configure(store, input.expected_revision, input.settings),
        );
      }
      if (creation) {
        const input = creation;
        const category =
          input.category ??
          categoryFor(input.question) ??
          invalid('Specify one outcome for each research comparison.');
        return {
          status: 201,
          body: service.investigate(store, input.question, category, prepared, {
            context_refs: input.context_refs ?? [],
          }),
        };
      }
      if (objective && objective[2] === 'paired') {
        return {
          status: 201,
          body: service.updatePairedEvidence(
            store,
            parse(uuid, objective[1]),
            parse(pairedUpdate, body),
          ),
        };
      }
      if (objective && objective[2] === 'promote') {
        const input = parse(promote, body);
        return ok(
          service.promote(
            store,
            parse(uuid, objective[1]),
            input.expected_revision,
          ),
        );
      }
      return missing();
    });
  } else throw new TaskError(405, 'method_not_allowed', 'Method not allowed.');
  return missing();
}
export function createResearchExtension(
  env: NodeJS.ProcessEnv,
  clock?: () => number,
) {
  return (host: TaskRuntimeExtensionHost): TaskRuntimeExtension => {
    const service = new ResearchCoordinator(host, env, clock);
    return {
      id: 'research',
      service,
      handlesHttp: (path) => path === prefix || path.startsWith(prefix + '/'),
      handleHttp: (request) => route(service, request),
      prepareChatTask: (request, identity) =>
        service.prepareChat(request, identity),
      yieldSlot: (identity) => service.yieldSlot(identity),
      mutateTask: (context, perform) => service.mutate(context, perform),
      recover: (identity) => service.recover(identity),
      close: () => service.close(),
      taskViews: {
        research: (id, identity) => {
          const repo = service.repository(identity);
          const item = repo.byTask(id);
          return item ? service.detail(repo, item.id) : null;
        },
      },
    };
  };
}
