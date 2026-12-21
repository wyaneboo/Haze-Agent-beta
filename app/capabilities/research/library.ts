import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { ExecutionMode } from '../../orchestration/ports.js';
import type { ArtifactRef } from '../../contracts/artifacts.js';
import type { WorldModelStore } from '../../tasks/world-store.js';
import { migrationV1 } from './library/schema.ts';
import { embed, model } from './library/embedding.ts';
import { possibleNullResult } from './assessment/reading-prompts.ts';

export type LibraryScope = {
  principal: string;
  workspace: string;
  mode: ExecutionMode;
};
export type LibraryEntry = {
  objectiveId: string;
  investigationId: string;
  status: string;
  summary: string;
  synthetic: boolean;
  createdAt: string;
  validUntilMs?: number;
  id?: string;
  version?: number;
  kind?: 'action' | 'investigation' | 'plan' | 'simulation';
  projectId?: string;
  objectiveRevision?: number;
  parentId?: string;
  origin?: string;
  geography?: string;
  population?: string;
  episode?: string;
  category?: string;
  endpoint?: string;
  unit?: string;
  keywords?: string[];
  intervention?: string;
  mechanism?: string;
  objections?: string[];
  nextEvidence?: string[];
  baseline?: string;
  target?: number;
  projectedResult?: string;
  passCount?: number;
  caseCount?: number;
  verification?: string[];
  constraints?: string[];
  sources?: ArtifactRef[];
  details?: ArtifactRef[];
  staleReason?: string | null;
};
export type LibraryHit = LibraryEntry & {
  reasons: string[];
  staleReason: string | null;
};
const encoded = Symbol('library query');
export type PreparedLibraryQuery = Readonly<{
  tenant: string;
  query: string;
  model: string;
  [encoded]: string;
}>;
type Options = {
  kind?: LibraryEntry['kind'];
  prepared?: PreparedLibraryQuery | undefined;
  admission?: {
    id: string;
    category: string;
    inputs: readonly ArtifactRef[];
    grants: readonly string[];
  };
  offset?: number;
  limit?: number;
  byteBudget?: number;
  includeStale?: boolean;
  synthetic?: boolean;
  geography?: string;
  population?: string;
  endpoint?: string;
};
type FollowUp = {
  objectiveId: string;
  investigationId: string;
  fingerprint: string;
};
type ReuseContext = {
  geography: string;
  population: string;
  endpoint: string;
  synthetic: boolean;
};
type Checks = {
  permitted: boolean;
  methodCurrent: boolean;
  fresh: boolean;
  onHold: boolean;
  reviewed: boolean;
  originals: ArtifactRef[];
};

function tenantOf(scope: LibraryScope) {
  const key = [scope.principal, scope.workspace, scope.mode];
  if (!key.every((value) => typeof value === 'string' && value.trim()))
    throw new Error('Missing library scope');
  return JSON.stringify(key);
}
function hash(input: string) {
  return createHash('sha256').update(input).digest('hex');
}
function queryText(query: string) {
  return query.trim().slice(0, 512);
}
// Keep "no benefit" together. Matching either word separately also returns
// positive results. Older entries store only the neutral screening prompt.
const queryTerms = new RegExp(
  possibleNullResult.source + '|[\\p{L}\\p{N}]+',
  'giu',
);
function lexicalTerms(input: string) {
  const terms =
    input.replace(/\s+/g, ' ').match(queryTerms)?.slice(0, 24) ?? [];
  if (terms.some((term) => possibleNullResult.test(term)))
    terms.push('inconclusive');
  return (
    [...new Set(terms)].map((term) => '"' + term + '"').join(' OR ') || '""'
  );
}
function identity(ref: ArtifactRef): [string, number, string] {
  if (
    !ref.id ||
    !Number.isSafeInteger(ref.version) ||
    ref.version < 1 ||
    !/^[a-f0-9]{64}$/.test(ref.sha256)
  )
    throw new Error('Invalid library reference');
  return [ref.id, ref.version, ref.sha256];
}
function searchable(item: LibraryEntry) {
  return [
    item.summary,
    item.geography,
    item.population,
    item.episode,
    item.category,
    item.endpoint,
    item.unit,
    item.intervention,
    item.mechanism,
    ...(item.keywords ?? []),
    ...(item.objections ?? []),
    ...(item.nextEvidence ?? []),
  ].join(' ');
}
function bounded(n: number, max: number, min = 1) {
  if (!Number.isSafeInteger(n) || n < min)
    throw new Error('Invalid library bound');
  return Math.min(n, max);
}

type Stored = { entry: number; body: string };
export class ResearchLibrary {
  private readonly db: DatabaseSync;
  private readonly clock: () => number;
  private readonly world:
    Pick<WorldModelStore, 'recordsForArtifacts'> | undefined;
  constructor(
    db: DatabaseSync,
    world?: Pick<WorldModelStore, 'recordsForArtifacts'>,
    clock: () => number = Date.now,
  ) {
    this.db = db;
    this.clock = clock;
    this.world = world;
    this.atomic(() => db.exec(migrationV1));
  }

  // A savepoint lets the task owner commit or roll back the entire finalisation.
  private atomic<T>(write: () => T) {
    this.db.exec('SAVEPOINT research_library');
    try {
      const result = write();
      this.db.exec('RELEASE research_library');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK TO research_library; RELEASE research_library');
      throw error;
    }
  }

  finalise(
    scope: LibraryScope,
    input: LibraryEntry,
    dependencies: readonly ArtifactRef[] = [],
  ): void {
    const tenant = tenantOf(scope);
    const {
      id = input.investigationId,
      version = 1,
      kind = 'investigation',
    } = input;
    const record = { ...input, id, version, kind };
    let body = JSON.stringify(record);
    if (Buffer.byteLength(body) > 16384 && input.constraints?.length) {
      // The original task remains authoritative. Preserve revision conflicts
      // even when the summary cannot carry a copy of all instructions.
      record.constraints = [
        'See original task for constraints. SHA-256 ' +
          hash(JSON.stringify(input.constraints)),
      ];
      body = JSON.stringify(record);
    }
    if (
      !id ||
      !input.objectiveId ||
      !input.investigationId ||
      typeof input.synthetic !== 'boolean' ||
      (input.validUntilMs !== undefined &&
        !Number.isSafeInteger(input.validUntilMs)) ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      Buffer.byteLength(body) > 16384
    )
      throw new Error('Invalid library entry');
    const supports = [
      ...(input.sources ?? []),
      ...(input.details ?? []),
      ...dependencies,
    ];
    this.atomic(() => {
      const previous = this.db
        .prepare(
          'SELECT body,entry FROM research_library_v1 WHERE tenant=? AND id=? AND latest=1',
        )
        .get(tenant, id);
      if (previous) {
        const prior = JSON.parse(String(previous.body)) as LibraryEntry;
        if (isDeepStrictEqual(prior, JSON.parse(body))) {
          const pinned = this.db
            .prepare(
              'SELECT source,version,sha256 FROM library_dependencies_v1 WHERE tenant=? AND entry=?',
            )
            .all(tenant, Number(previous.entry));
          const current = new Set(
            pinned.map((r) => JSON.stringify([r.source, r.version, r.sha256])),
          );
          if (
            isDeepStrictEqual(
              current,
              new Set(supports.map((r) => JSON.stringify(identity(r)))),
            )
          )
            return;
        }
        if (
          version <= prior.version! ||
          prior.objectiveId !== input.objectiveId ||
          prior.investigationId !== input.investigationId ||
          prior.synthetic !== input.synthetic ||
          prior.kind !== kind
        )
          throw new Error('Conflicting library revision');
        this.db
          .prepare(
            'UPDATE research_library_v1 SET latest=0 WHERE tenant=? AND id=?',
          )
          .run(tenant, id);
      }
      // A null model is the durable indexing job. No embedding occurs here.
      const entry = this.db
        .prepare(
          'INSERT INTO research_library_v1(tenant,id,version,objective,investigation,body,stale) VALUES(?,?,?,?,?,?,?)',
        )
        .run(
          tenant,
          id,
          version,
          input.objectiveId,
          input.investigationId,
          body,
          input.staleReason ?? null,
        ).lastInsertRowid;
      this.db
        .prepare(
          'INSERT INTO library_text_v1(rowid,tenant,content) VALUES(?,?,?)',
        )
        .run(entry, hash(tenant), searchable(input));
      for (const ref of supports) {
        const key = identity(ref);
        this.db
          .prepare(
            'INSERT OR IGNORE INTO library_dependencies_v1 VALUES(?,?,?,?,?)',
          )
          .run(tenant, ...key, entry);
        const stale = this.db
          .prepare(
            'SELECT reason FROM library_invalidations_v1 WHERE tenant=? AND source=? AND version=? AND sha256=?',
          )
          .get(tenant, ...key);
        if (stale)
          this.db
            .prepare(
              'UPDATE research_library_v1 SET stale=? WHERE tenant=? AND entry=?',
            )
            .run(String(stale.reason), tenant, entry);
      }
    });
  }

  detail(
    scope: LibraryScope,
    id: string,
    version?: number,
  ): LibraryEntry | undefined {
    const row = this.db
      .prepare(
        `SELECT body FROM research_library_v1 WHERE tenant=? AND id=? AND ${version === undefined ? 'latest=1' : 'version=?'}`,
      )
      .get(tenantOf(scope), id, ...(version === undefined ? [] : [version]));
    return row ? (JSON.parse(String(row.body)) as LibraryEntry) : undefined;
  }
  isCurrent(scope: LibraryScope, investigationId: string) {
    const result = this.db
      .prepare(
        `SELECT min(stale IS NULL AND coalesce(json_extract(body,'$.validUntilMs')>?,1)) AS valid
          FROM research_library_v1 WHERE tenant=? AND investigation=? AND latest=1`,
      )
      .get(this.clock(), tenantOf(scope), investigationId);
    return result?.valid === 1;
  }

  /** Retrieval is a lead only. The owner reopens originals and evaluates current grants and review records. */
  reuse(
    scope: LibraryScope,
    id: string,
    context: ReuseContext,
    check: (item: LibraryEntry) => Checks,
  ) {
    const item = this.detail(scope, id);
    if (
      !item?.sources?.length ||
      item.kind !== 'action' ||
      item.verification?.some(
        (state) => state === 'conditional' || state === 'exploratory',
      ) ||
      item.synthetic !== context.synthetic ||
      !context.geography ||
      !context.endpoint ||
      !context.population ||
      item.geography !== context.geography ||
      item.population !== context.population ||
      item.endpoint !== context.endpoint ||
      !this.isCurrent(scope, item.investigationId)
    )
      return;
    const checks = check(item);
    if (
      !checks.permitted ||
      !checks.fresh ||
      checks.onHold !== false ||
      !checks.methodCurrent ||
      !checks.reviewed
    )
      return;
    if (
      !item.sources.every((ref) =>
        checks.originals.some((other) => isDeepStrictEqual(ref, other)),
      )
    )
      return;
    return item;
  }

  withdraw(scope: LibraryScope, investigationId: string, reason: string) {
    this.db
      .prepare(
        'UPDATE research_library_v1 SET stale=? WHERE tenant=? AND investigation=? AND latest=1 AND stale IS NULL',
      )
      .run(reason, tenantOf(scope), investigationId);
  }

  // Follow material support, never sideways to unrelated inputs of a claim.
  private impacted(scope: LibraryScope, source: ArtifactRef) {
    const refs = [source];
    if (!this.world) return refs;
    let limit = 256;
    let result = this.world.recordsForArtifacts(scope, refs, limit);
    while (result.truncated) {
      limit *= 2;
      result = this.world.recordsForArtifacts(scope, refs, limit);
    }
    for (const { kind, payload } of result.records) {
      if (
        kind !== 'artifact_reference' ||
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload)
      )
        continue;
      const ref = payload.artifact;
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) continue;
      const { id, version, sha256 } = ref;
      if (
        typeof id === 'string' &&
        typeof version === 'number' &&
        typeof sha256 === 'string' &&
        (id !== source.id ||
          version !== source.version ||
          sha256 !== source.sha256)
      )
        refs.push({ id, version, sha256 });
    }
    return refs;
  }

  /** Call inside the transaction queuing the returned follow-ups. */
  sourceChanged(
    scope: LibraryScope,
    previous: ArtifactRef,
    replacement: ArtifactRef | null,
  ): FollowUp[] {
    const tenant = tenantOf(scope);
    const key = identity(previous);
    if (replacement) {
      identity(replacement);
      if (previous.sha256 === replacement.sha256) return [];
    }
    return this.atomic(() => {
      const reason = `${previous.id} v${previous.version} ${replacement ? 'revised' : 'withdrawn'}`;
      const invalidate = this.db.prepare(
        'INSERT OR IGNORE INTO library_invalidations_v1 VALUES(?,?,?,?,?)',
      );
      const stale = this.db.prepare(
        `UPDATE research_library_v1 SET stale=?
       WHERE tenant=? AND latest=1 AND stale IS NULL AND entry IN
       (SELECT entry FROM library_dependencies_v1 WHERE tenant=? AND source=? AND version=? AND sha256=?)
       RETURNING objective,investigation,body`,
      );
      const affected = this.impacted(scope, previous).flatMap((ref) => {
        const support = identity(ref);
        invalidate.run(tenant, ...support, reason);
        return stale.all(reason, tenant, tenant, ...support);
      });
      const triggers: FollowUp[] = [];
      for (const row of affected) {
        const objectiveId = String(row.objective);
        const investigationId = String(row.investigation);
        const revision =
          (JSON.parse(String(row.body)) as LibraryEntry).objectiveRevision ?? 1;
        const fingerprint = hash(
          JSON.stringify([
            tenant,
            objectiveId,
            revision,
            key,
            replacement && identity(replacement),
          ]),
        );
        if (
          this.db
            .prepare(
              'INSERT OR IGNORE INTO library_followups_v1 VALUES(?,?,?,?)',
            )
            .run(tenant, fingerprint, investigationId, objectiveId).changes
        )
          triggers.push({ objectiveId, investigationId, fingerprint });
      }
      return triggers;
    });
  }

  /** Index in short, interruptible batches. Model changes automatically invalidate old postings. */
  async rebuild(
    scope: LibraryScope,
    options: { limit?: number; force?: boolean } = {},
  ): Promise<number> {
    const tenant = tenantOf(scope);
    const limit = bounded(
      options.limit ?? Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    );
    let count = 0;
    let after = 0;
    while (count < limit) {
      await setImmediate();
      if (this.db.isTransaction)
        throw new Error('Rebuild outside a transaction');
      const rows = this.db
        .prepare(
          `SELECT entry,body FROM research_library_v1
     WHERE tenant=? AND latest=1 AND entry>? AND (? OR model IS NOT ?)
     ORDER BY entry LIMIT ?`,
        )
        .all(
          tenant,
          after,
          Number(!!options.force),
          model,
          Math.min(64, limit - count),
        ) as Stored[];
      if (!rows.length) break;
      const batch = rows.map((row) => {
        const content = searchable(JSON.parse(row.body) as LibraryEntry);
        return { entry: row.entry, content, vector: embed(content) };
      });
      this.atomic(() => {
        const remove = this.db.prepare(
          'DELETE FROM library_vectors_v1 WHERE tenant=? AND entry=?',
        );
        const add = this.db.prepare(
          'INSERT INTO library_vectors_v1 VALUES(?,?,?,?)',
        );
        const mark = this.db.prepare(
          'UPDATE research_library_v1 SET model=? WHERE tenant=? AND entry=?',
        );
        for (const { entry, vector, content } of batch) {
          remove.run(tenant, entry);
          for (const { dimension, weight } of vector)
            add.run(tenant, dimension, entry, weight);
          if (options.force)
            this.db
              .prepare(
                'INSERT OR REPLACE INTO library_text_v1(rowid,tenant,content) VALUES(?,?,?)',
              )
              .run(entry, hash(tenant), content);
          mark.run(model, tenant, entry);
          after = entry;
          count++;
        }
      });
    }
    return count;
  }

  /** Prepare only the query vector. Current evidence and scope filters are read at admission. */
  prepareQuery(scope: LibraryScope, query: string): PreparedLibraryQuery {
    if (this.db.isTransaction)
      throw new Error('Prepare library query outside a transaction');
    return Object.freeze({
      tenant: tenantOf(scope),
      query,
      model,
      [encoded]: JSON.stringify(embed(queryText(query))),
    });
  }

  search(scope: LibraryScope, query: string, options: Options = {}) {
    const tenant = tenantOf(scope);
    const limit = bounded(options.limit ?? 30, 30);
    const offset = bounded(options.offset ?? 0, Number.MAX_SAFE_INTEGER, 0);
    const budget = bounded(options.byteBudget ?? 32768, 65536, 128);
    const input = queryText(query);
    const match = `tenant:"${hash(tenant)}" AND content:(${lexicalTerms(input)})`;
    const prepared = options.prepared;
    const vector =
      prepared?.tenant === tenant &&
      prepared.query === query &&
      prepared.model === model
        ? prepared[encoded]
        : this.db.isTransaction
          ? undefined
          : JSON.stringify(embed(input));
    const degraded =
      vector === undefined ||
      !!this.db
        .prepare(
          'SELECT 1 FROM research_library_v1 WHERE tenant=? AND latest=1 AND model IS NOT ? LIMIT 1',
        )
        .get(tenant, model);

    // Rank only compatible objectives before taking the small admission page.
    // Match ordered pin tuples, independent of JSON object key order. The
    // caller still reopens and checks the original evidence before reuse.
    const admission = options.admission;
    const owners = admission
      ? `JOIN research_objectives o ON o.scope=l.tenant AND o.id=l.objective
          AND o.id<>$self AND json_extract(o.body,'$.category')=$category
          AND json_extract(o.body,'$.grants')=$grants
          AND (SELECT json_group_array(json_array(
            json_extract(p.value,'$.id'),json_extract(p.value,'$.version'),json_extract(p.value,'$.sha256')
          ) ORDER BY p.key) FROM json_each(o.body,'$.inputs') p)=$inputs`
      : '';
    // Sparse dot product gives cosine similarity. Rank both channels and
    // combine with reciprocal rank fusion, keeping exact identifiers first.
    const rows = this.db
      .prepare(
        `
    WITH lexical AS MATERIALIZED (
      SELECT rowid AS entry, rank AS distance FROM library_text_v1 WHERE library_text_v1 MATCH $match
    ), semantic AS (
      SELECT v.entry,sum(v.weight*json_extract(q.value,'$.weight')) AS similarity
      FROM json_each($vector) q CROSS JOIN library_vectors_v1 v
      WHERE v.tenant=$tenant AND v.dimension=json_extract(q.value,'$.dimension')
      GROUP BY v.entry
    ), candidates AS (
      SELECT entry FROM lexical UNION SELECT entry FROM semantic
      UNION SELECT entry FROM research_library_v1 WHERE tenant=$tenant AND id=$input
      UNION SELECT entry FROM research_library_v1 WHERE tenant=$tenant AND investigation=$input
      UNION SELECT entry FROM research_library_v1 WHERE tenant=$tenant AND objective=$input
      UNION SELECT entry FROM research_library_v1 WHERE tenant=$tenant AND $input=''
      UNION SELECT entry FROM library_dependencies_v1 WHERE tenant=$tenant AND source=$input
    ), eligible AS (
      SELECT l.entry,l.investigation,coalesce(l.stale, CASE WHEN json_extract(l.body,'$.validUntilMs')<=$now THEN 'Scientific review expired' END) AS stale,t.distance,
        CASE WHEN l.model=$model THEN s.similarity END AS similarity,
        (${admission ? "json_extract(o.body,'$.question')=$question OR" : ''}
        l.id=$input OR l.investigation=$input OR l.objective=$input OR
        l.entry IN (SELECT entry FROM library_dependencies_v1 WHERE tenant=$tenant AND source=$input)) AS direct
      FROM candidates c JOIN research_library_v1 l ON l.entry=c.entry
      ${owners}
      LEFT JOIN lexical t ON l.entry=t.entry LEFT JOIN semantic s ON l.entry=s.entry
      WHERE l.tenant=$tenant AND l.latest=1 AND ($stale OR (l.stale IS NULL AND coalesce(json_extract(l.body,'$.validUntilMs')>$now,1)))
        AND ($synthetic IS NULL OR json_extract(l.body,'$.synthetic')=$synthetic)
        AND ($geography IS NULL OR json_extract(l.body,'$.geography')=$geography)
        AND ($population IS NULL OR json_extract(l.body,'$.population')=$population)
        AND ($endpoint IS NULL OR json_extract(l.body,'$.endpoint')=$endpoint)
        AND ($kind IS NULL OR json_extract(l.body,'$.kind')=$kind)
        AND ($input='' OR direct OR t.entry IS NOT NULL OR (l.model=$model AND s.entry IS NOT NULL))
    ), scored AS (
     SELECT *, direct + CASE WHEN distance IS NULL THEN 0 ELSE 1.0/(60+rank() OVER (ORDER BY distance NULLS LAST)) END
        + CASE WHEN similarity IS NULL THEN 0 ELSE 1.0/(60+rank() OVER (ORDER BY similarity DESC)) END AS score
      FROM eligible
    ), chosen AS (
     SELECT *,row_number() OVER (PARTITION BY CASE WHEN $kind IS NULL THEN investigation ELSE entry END ORDER BY score DESC, entry DESC) AS position FROM scored
    )
    SELECT l.body,c.stale,c.distance,c.similarity,c.direct FROM chosen c JOIN research_library_v1 l ON l.entry=c.entry
    WHERE l.tenant=$tenant AND c.position=1 ORDER BY c.score DESC,c.entry DESC LIMIT $count OFFSET $offset
   `,
      )
      .all({
        ...(admission
          ? {
              $self: admission.id,
              $question: query,
              $category: admission.category,
              $grants: JSON.stringify(admission.grants),
              $inputs: JSON.stringify(admission.inputs.map(identity)),
            }
          : {}),
        $tenant: tenant,
        $match: match,
        $now: this.clock(),
        $vector: vector ?? '[]',
        $input: input,
        $model: model,
        $stale: Number(!!options.includeStale),
        $synthetic:
          options.synthetic === undefined ? null : Number(options.synthetic),
        $geography: options.geography ?? null,
        $population: options.population ?? null,
        $endpoint: options.endpoint ?? null,
        $kind: options.kind ?? null,
        $offset: offset,
        $count: limit + 1,
      });
    const items: LibraryHit[] = [];
    let bytes = 80;
    for (const row of rows.slice(0, limit)) {
      const summary = JSON.parse(String(row.body)) as LibraryEntry;
      delete summary.details;
      const reasons: string[] = [];
      if (row.direct) reasons.push('exact');
      if (row.distance !== null) reasons.push('text');
      if (row.similarity !== null) reasons.push('embedding');
      if (!input) reasons.push('recent');
      const hit = {
        ...summary,
        reasons,
        staleReason: row.stale as string | null,
      };
      bytes += Buffer.byteLength(JSON.stringify(hit)) + 1;
      if (bytes > budget) {
        if (!items.length)
          throw new Error('Library byte budget too small for summary');
        break;
      }
      items.push(hit);
    }
    return {
      items,
      nextOffset: rows.length > items.length ? offset + items.length : null,
      degraded,
    };
  }
}
