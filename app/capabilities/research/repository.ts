import type { DatabaseSync } from 'node:sqlite';
import type { TaskIdentity } from '../../contracts/tasks.js';
import type { ResearchFailure } from '../../contracts/research-failure.js';
import type { ArtifactRef } from '../../contracts/artifacts.js';
import { contractHash } from '../../contracts/json.js';
import type { ExecutionMode } from '../../orchestration/ports.js';
import {
  allocation,
  conflict,
  defaults,
  missing,
  type Category,
  type Settings,
  type Spend,
  type Activity,
} from './policy.js';
import type { ResearchAssessment } from './assessment.js';
import type { Resolution } from './resolution.js';

export type Scope = TaskIdentity & { mode: ExecutionMode };
export type Trigger =
  | Activity
  | 'explicit'
  | 'evidence'
  | 'settings'
  | 'promotion'
  | 'scope'
  | 'resolution';
export interface Researcher {
  provider_wait?: {
    route: string;
    failures: number;
    until: number;
  };
  revision: number;
  generation: number;
  settings_revision: number;
  settings: Settings;
  state: 'running' | 'paused' | 'stopped';
  last_activity: string | null;
  reason: string;
}
export interface Objective {
  id: string;
  question: string;
  category: Category;
  origin: 'user' | 'autonomous';
  ongoing: boolean;
  revision: number;
  status: string;
  task_id: string | null;
  investigation_id: string | null;
  next_due: string | null;
  trigger_code?: Trigger;
  interrupted?: boolean;
  resolution?: Resolution;
  reason: string;
  updated_at: string;
  grants: string[];
  schedule: Partial<Record<Activity, string>>;
  unchanged: number;
  /** Most recent public topic digests first. Scheduling only, never evidence. */
  recentTopics?: string[];
  /** Digests of papers included in a completed episode review. Scheduling only. */
  episodeDigests?: string[];
  /** At most one original is awaiting the episode's literature check. */
  pendingEpisode?: string;
  /** Bounded search progress, not reusable scientific evidence. */
  cataloguePages?: {
    key: string;
    investigationId: string;
    source: ArtifactRef;
    depth: number;
    total: number;
    refresh: boolean;
  }[];
  /** Digest of a sanctioned follow-up after a verified empty catalogue response. */
  regionalRetry?: string;
  /** Only the approved intervention selector survives a deferred search. */
  deferredTopic?: string;
  /** Separate literature review so a search never displaces a local comparison. */
  literatureFor?: string;
  fingerprint: string | null;
  inputs: ArtifactRef[];
  discovery?: {
    objective_id: string;
    investigation_id: string;
    source: ArtifactRef;
    result_index?: number;
  };
}
export interface Investigation {
  id: string;
  objective_id: string;
  objective_revision: number;
  task_id: string;
  run_id: string;
  task_revision: number;
  generation: number;
  owned: boolean;
  category: Category;
  trigger: string;
  trigger_code?: Trigger;
  resolution?: Resolution;
  status: string;
  started_at: string;
  finished_at: string | null;
  summary: string;
  failure?: ResearchFailure;
  skipped_by_operator?: true;
  gaps: string[];
  predecessor: string | null;
  settings_revision: number;
  reserved: Spend;
  valid_until?: string;
  charged: Spend;
  current: boolean;
  parked: boolean;
  remote_pending: boolean;
  /** Explicit task Resume can authorize replacement without confirming a remote cancellation. */
  remote_recovery?: {
    generation: number;
    blocked: boolean;
    replacement?: {
      attempt_ids: string[];
      approved_at: string;
      objective_revision: number;
    };
  };
  sources: ArtifactRef[];
  activities: { role: string; status: string; id: string; revision: number }[];
  assessment: ResearchAssessment | null;
}
export type Page = { limit: number; offset: number };
type Body = { body: string };
function decode<T>(value: unknown): T {
  return JSON.parse((value as Body).body) as T;
}
const initial = (): Researcher => ({
  revision: 1,
  generation: 1,
  settings_revision: 1,
  settings: structuredClone(defaults),
  state: 'stopped',
  last_activity: null,
  reason: 'Start Research to enable unattended work.',
});
export function migrate(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS research_migrations(version INTEGER PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS research_state(scope TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS research_settings(scope TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,revision));
 CREATE TABLE IF NOT EXISTS research_objectives(scope TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,id));
 CREATE INDEX IF NOT EXISTS research_due ON research_objectives(scope,json_extract(body,'$.next_due'));
 CREATE INDEX IF NOT EXISTS research_recent ON research_objectives(scope,json_extract(body,'$.updated_at') DESC);
 CREATE TABLE IF NOT EXISTS research_revisions(scope TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,id,revision));
 CREATE TABLE IF NOT EXISTS research_investigations(scope TEXT NOT NULL,id TEXT NOT NULL,objective TEXT NOT NULL,task TEXT NOT NULL,work_key TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,id),UNIQUE(scope,task),UNIQUE(scope,work_key));
 CREATE INDEX IF NOT EXISTS research_history ON research_investigations(scope,objective);
 CREATE INDEX IF NOT EXISTS research_settlement ON research_investigations(scope,json_extract(body,'$.finished_at'));
 CREATE INDEX IF NOT EXISTS research_pending_remote ON research_investigations(scope,objective) WHERE json_extract(body,'$.remote_pending')=1;
 CREATE TABLE IF NOT EXISTS research_capture_support(
   scope TEXT NOT NULL,capture TEXT NOT NULL,investigation TEXT NOT NULL,
   id TEXT NOT NULL,version INTEGER NOT NULL,sha256 TEXT NOT NULL,
   PRIMARY KEY(scope,capture,investigation,id,version));
 CREATE TABLE IF NOT EXISTS research_receipts(scope TEXT NOT NULL,key TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,key));
 INSERT OR IGNORE INTO research_migrations VALUES(1);
 `);
  if (db.prepare('SELECT 1 FROM research_migrations WHERE version<>1').get())
    conflict('Unsupported research database version.');
}

/** A scope is the canonical tuple, never an interpolated name or a client-supplied ID. */
export class ResearchRepository {
  private readonly key: string;
  constructor(
    private readonly db: DatabaseSync,
    readonly scope: Scope,
  ) {
    this.key = JSON.stringify([scope.principal, scope.workspace, scope.mode]);
  }
  state(): Researcher {
    const row = this.db
      .prepare('SELECT body FROM research_state WHERE scope=?')
      .get(this.key);
    if (!row) return initial();
    const state = decode<Researcher>(row);
    state.settings = { ...defaults, ...state.settings };
    return state;
  }
  saveState(state: Researcher) {
    this.db
      .prepare('INSERT OR REPLACE INTO research_state VALUES(?,?)')
      .run(this.key, JSON.stringify(state));
    this.db
      .prepare('INSERT OR IGNORE INTO research_settings VALUES(?,?,?)')
      .run(this.key, state.settings_revision, JSON.stringify(state.settings));
  }
  settings(revision: number): Settings {
    if (revision === 1) return defaults;
    return {
      ...defaults,
      ...decode<Settings>(
        this.db
          .prepare(
            'SELECT body FROM research_settings WHERE scope=? AND revision=?',
          )
          .get(this.key, revision) ?? missing(),
      ),
    };
  }
  receipt<T>(key: string, request: unknown, mutate: () => T): T {
    const digest = contractHash(request);
    const row = this.db
      .prepare(
        'SELECT digest,body FROM research_receipts WHERE scope=? AND key=?',
      )
      .get(this.key, key);
    if (row) {
      if (row.digest !== digest)
        conflict(
          'This idempotency key already identifies a different request.',
        );
      return decode(row);
    }
    const result = mutate();
    this.db
      .prepare('INSERT INTO research_receipts VALUES(?,?,?,?)')
      .run(this.key, key, digest, JSON.stringify(result));
    return result;
  }
  saveObjective(value: Objective) {
    const body = JSON.stringify(value);
    this.db
      .prepare('INSERT OR REPLACE INTO research_objectives VALUES(?,?,?)')
      .run(this.key, value.id, body);
    this.db
      .prepare('INSERT OR IGNORE INTO research_revisions VALUES(?,?,?,?)')
      .run(this.key, value.id, value.revision, body);
  }
  objective(id: string): Objective {
    return decode(
      this.db
        .prepare('SELECT body FROM research_objectives WHERE scope=? AND id=?')
        .get(this.key, id) ?? missing(),
    );
  }
  list(page: Page, taskId?: string) {
    const where = taskId
      ? 'scope=? AND id IN (SELECT objective FROM research_investigations WHERE scope=? AND task=?)'
      : 'scope=?';
    const args = taskId ? [this.key, this.key, taskId] : [this.key];
    const rows = this.db
      .prepare(
        `SELECT body FROM research_objectives WHERE ${where} ORDER BY json_extract(body,'$.updated_at') DESC,rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, page.limit, page.offset);
    const total = Number(
      this.db
        .prepare(`SELECT count(*) AS n FROM research_objectives WHERE ${where}`)
        .get(...args)?.n,
    );
    return { items: rows.map(decode<Objective>), total };
  }
  ongoing() {
    return this.db
      .prepare(
        "SELECT body FROM research_objectives WHERE scope=? AND json_extract(body,'$.ongoing')=1 ORDER BY rowid",
      )
      .all(this.key)
      .map(decode<Objective>);
  }
  bind(value: Investigation, workKey: string) {
    this.db
      .prepare('INSERT INTO research_investigations VALUES(?,?,?,?,?,?)')
      .run(
        this.key,
        value.id,
        value.objective_id,
        value.task_id,
        workKey,
        JSON.stringify(value),
      );
  }
  saveAttempt(value: Investigation) {
    this.db
      .prepare(
        'UPDATE research_investigations SET body=? WHERE scope=? AND id=?',
      )
      .run(JSON.stringify(value), this.key, value.id);
  }
  attempt(id: string): Investigation {
    return decode(
      this.db
        .prepare(
          'SELECT body FROM research_investigations WHERE scope=? AND id=?',
        )
        .get(this.key, id) ?? missing(),
    );
  }
  byTask(id: string) {
    const row = this.db
      .prepare(
        'SELECT body FROM research_investigations WHERE scope=? AND task=?',
      )
      .get(this.key, id);
    return row ? decode<Investigation>(row) : undefined;
  }
  currentForObjective(id: string) {
    return this.db
      .prepare(
        "SELECT body FROM research_investigations WHERE scope=? AND objective=? AND json_extract(body,'$.current')=1",
      )
      .all(this.key, id)
      .map(decode<Investigation>);
  }
  recordSupport(investigation: string, capture: string, ref: ArtifactRef) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO research_capture_support VALUES(?,?,?,?,?,?)',
      )
      .run(this.key, capture, investigation, ref.id, ref.version, ref.sha256);
  }
  // Different acquisition attempts can hold the same immutable release.
  currentSupport(capture: string): ArtifactRef[] {
    return this.db
      .prepare(
        `SELECT DISTINCT c.id,c.version,c.sha256
      FROM research_capture_support c JOIN research_investigations i
        ON c.scope=i.scope AND c.investigation=i.id
      WHERE c.scope=? AND c.capture=? AND json_extract(i.body,'$.current')=1`,
      )
      .all(this.key, capture) as ArtifactRef[];
  }
  history(id: string, page: Page) {
    this.objective(id);
    const rows = this.db
      .prepare(
        "SELECT json_remove(body,'$.assessment') AS body FROM research_investigations WHERE scope=? AND objective=? ORDER BY rowid DESC LIMIT ? OFFSET ?",
      )
      .all(this.key, id, page.limit, page.offset);
    const total = Number(
      this.db
        .prepare(
          'SELECT count(*) AS n FROM research_investigations WHERE scope=? AND objective=?',
        )
        .get(this.key, id)?.n,
    );
    return {
      items: rows.map(decode<Omit<Investigation, 'assessment'>>),
      total,
    };
  }
  open() {
    return this.db
      .prepare(
        "SELECT body FROM research_investigations WHERE scope=? AND json_extract(body,'$.finished_at') IS NULL",
      )
      .all(this.key)
      .map(decode<Investigation>);
  }
  pendingRemote() {
    return this.db
      .prepare(
        "SELECT task FROM research_investigations WHERE scope=? AND json_extract(body,'$.remote_pending')=1",
      )
      .all(this.key)
      .map((row) => String(row.task));
  }
  pendingObjectives() {
    return new Set(
      this.db
        .prepare(
          `SELECT DISTINCT objective FROM research_investigations
           WHERE scope=? AND json_extract(body,'$.owned')=1
             AND json_extract(body,'$.remote_pending')=1
             AND json_extract(body,'$.remote_recovery.blocked') IS NOT 0`,
        )
        .all(this.key)
        .map((row) => String(row.objective)),
    );
  }
  spend(since: string) {
    const rows = this.db
      .prepare(
        `SELECT json_extract(body,'$.category') AS category,
 json_extract(body,'$.finished_at') AS settled, json_extract(body,'$.charged') AS charged,
 json_extract(body,'$.reserved') AS reserved FROM research_investigations
 WHERE scope=? AND json_extract(body,'$.owned')=1 AND (json_extract(body,'$.finished_at') IS NULL OR json_extract(body,'$.finished_at')>=?)`,
      )
      .all(this.key, since);
    const charged: Spend = { model_calls: 0, tool_calls: 0, searches: 0 };
    const reserved = { ...charged };
    for (const row of rows) {
      const target = row.settled ? charged : reserved;
      const units = JSON.parse(
        String(row.settled ? row.charged : row.reserved),
      ) as Spend;
      for (const key of ['model_calls', 'tool_calls', 'searches'] as const)
        target[key] += units[key];
    }
    return { charged, reserved };
  }
  fairness() {
    // A change of shares starts a new scheduling period. Count a job under
    // the settings it was admitted with, even if it settled after an edit.
    const state = this.state();
    const shares = allocation(state.settings);
    const previous = this.db
      .prepare(
        'SELECT revision,body FROM research_settings WHERE scope=? AND revision<? ORDER BY revision DESC',
      )
      .iterate(this.key, state.settings_revision);
    let since = 1;
    for (const row of previous) {
      const prior = allocation(decode<Settings>(row));
      // Normalizing proportional decimal weights can differ by a few ulps.
      const changed = state.settings.categories.some(
        ({ id }) =>
          Math.abs(prior[id] - shares[id]) >
          8 * Number.EPSILON * Math.max(prior[id], shares[id]),
      );
      if (changed) {
        since = Number(row.revision) + 1;
        break;
      }
    }
    const rows = this.db
      .prepare(
        `SELECT json_extract(body,'$.category') AS category,
 sum(max(1,json_extract(body,'$.charged.model_calls'))) AS spent
 FROM research_investigations WHERE scope=? AND json_extract(body,'$.owned')=1
 AND json_extract(body,'$.settings_revision')>=?
 GROUP BY category`,
      )
      .all(this.key, since);
    return Object.fromEntries(
      rows.map((r) => [String(r.category), Number(r.spent)]),
    ) as Partial<Record<Category, number>>;
  }
}
