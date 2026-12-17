import { useEffect, useState } from 'react';

export type Action = 'start' | 'stop' | 'pause' | 'resume';
export const activities = {
  news: 'News',
  literature: 'Scientific literature',
  discovery: 'Intervention discovery',
  reassessment: 'Plan reassessment',
};
export const resources = {
  model_calls: 'Model calls',
  tool_calls: 'Tool calls',
  searches: 'Searches',
};
export const outcomes = {
  mortality: 'Mortality',
  public_health: 'Public health',
  financial_losses: 'Financial losses',
  social_welfare: 'Social welfare',
  productivity: 'Productivity',
};
export type Resource = keyof typeof resources;
export interface Settings {
  categories: { id: keyof typeof outcomes; enabled: boolean; weight: number }[];
  cadence: Record<
    keyof typeof activities,
    { min: number; normal: number; max: number }
  >;
  adaptive: boolean;
  concurrency: number;
  iterations: number;
  target: number;
  tolerance: number;
  cases: number;
  auto_reassess: boolean;
  investigate_uncertainty: boolean;
  retain_leaders: boolean;
  daily: Record<Resource, number | null>;
}
export interface Status {
  state: 'stopped' | 'running' | 'paused';
  mode: string;
  revision: number;
  settings_revision: number;
  settings: Settings;
  defaults: Settings;
  last_activity: string | null;
  next_due: string | null;
  reason: string;
  backlog: number;
  active: number;
  remote_pending: string[];
  budget: Record<
    Resource,
    { limit: number; reserved: number; charged: number; available: number }
  > & {
    reset_at: string;
    minimum: { max_model_calls: number; max_tool_calls: number };
  };
  categories: Record<string, number>;
}
export interface Objective {
  id: string;
  question: string;
  category: keyof typeof outcomes;
  origin: 'user' | 'autonomous';
  ongoing: boolean;
  revision: number;
  status: string;
  task_id: string | null;
  investigation_id: string | null;
  next_due: string | null;
  reason: string;
  updated_at: string;
}
export interface Investigation {
  id: string;
  objective_id: string;
  objective_revision: number;
  task_id: string;
  run_id: string;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  summary: string;
  gaps: string[];
  current: boolean;
  predecessor: string | null;
  settings_revision: number;
}
export interface Candidate {
  id: string;
  name: string;
  action: string;
  owner: string;
  trigger: string;
  uptake: string | null;
  costMYR: string;
  approvals: string[];
  adverseEffects: string[];
  constraints: string[];
  dependencies: string[];
  sourceIds: string[];
  remaining: string | null;
  avoided: string | null;
  netBenefitMYR?: string | null;
  breakEvenUptake?: string | null;
  independentlyChecked: boolean;
  claim: string;
  assumptions: string[];
  centralPercent: number | null;
  worstPercent: number | null;
  passes: number;
  unresolved: number;
  robust: boolean;
  gaps: string[];
  version: number;
  cases: { id: string; remaining: string | null; met: boolean | null }[];
}
export interface Assessment {
  synthetic: boolean;
  status: 'gap' | 'held' | 'provisional' | 'shortfall';
  gaps: string[];
  baseline: string | null;
  unit: string;
  highestPotential: string[];
  mostRobust: string[];
  candidates: Candidate[];
  account?: {
    geography: string;
    period: string;
    population: string;
    pollutant: string;
    computed: string | null;
    published: string | null;
    difference: string | null;
    method: string;
  } | null;
  evidence?: {
    exposure: {
      workers: string;
      observed: string | null;
      reference: string;
      units: string;
    };
    method: {
      formula: string;
      rate: string;
      reconciliation: string;
      exclusions: string;
      validRange: string;
    };
    publication: { method: string; uncertainty: string };
    wage: { perDay: string; basis: string };
  } | null;
  manifest?: { method: string; assumption: string } | null;
  objections?: {
    candidate: string;
    version: number;
    reviewer: string;
    reason: string;
    state: string;
  }[];
  sources: { id: string; locator: string; sha256: string; version?: number }[];
  reviews: {
    candidate: string;
    version: number;
    claim: string;
    reviewer: string;
    verdict: 'pass' | 'hold';
    reason: string;
  }[];
  history: { action: string; result: string; rationale: string }[];
  sha256: string;
  caseCount: number;
  targetPercent: number;
  tolerancePercent: number;
}
export interface InvestigationDetail extends Investigation {
  assessment: Assessment | null;
  activities: { role: string; status: string }[];
  sources: { id: string; version: number; sha256: string }[];
}
export type Page<T> = { items: T[]; total: number };
export interface Match {
  id?: string;
  staleReason?: string | null;
  synthetic?: boolean;
  kind?: string;
  investigation_id: string;
  summary: string;
  reasons: string[];
}

export function when(value: string | null) {
  return value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '—';
}
export function keys<T extends object>(value: T) {
  return Object.keys(value) as (keyof T)[];
}
export function problem(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'Research is unavailable. Try again.';
}
const configuredBase: unknown = import.meta.env.VITE_API_BASE_URL;
const base =
  (typeof configuredBase === 'string'
    ? configuredBase.replace(/\/+$/, '')
    : '') + '/api/research/';
async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(base + path, {
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    ...init,
    signal: init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  if (!response.headers.get('Content-Type')?.includes('application/json'))
    throw new Error('The local research service is unavailable.');
  const data: unknown = await response.json();
  if (!response.ok) {
    const error =
      data && typeof data === 'object' && 'error' in data ? data.error : null;
    const message =
      error && typeof error === 'object' && 'message' in error
        ? error.message
        : null;
    throw new Error(
      typeof message === 'string'
        ? message
        : `Research request failed (${response.status}).`,
    );
  }
  return data as T;
}

type Operation = { expected_revision: number } & (
  { settings: Settings } | { action: Action } | { objectiveId: string }
);
/** Only an unchanged retry may reuse a receipt. */
export class ResearchIntent {
  private previous?: { body: string; path: string; key: string };
  async send(operation: 'settings' | 'control' | 'promote', input: Operation) {
    const { expected_revision } = input;
    const path =
      'objectiveId' in input
        ? `objectives/${encodeURIComponent(input.objectiveId)}/promote`
        : operation;
    const body = JSON.stringify({
      schema_version: `haze.research.${operation}.v1`,
      expected_revision,
      ...('objectiveId' in input ? {} : input),
    });
    if (this.previous?.body !== body || this.previous.path !== path)
      this.previous = { body, path, key: crypto.randomUUID() };
    await request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': this.previous.key,
      },
      body,
    });
    this.previous = undefined;
  }
}

/** Drop results from superseded queries. Poll after completion so reads never pile up. */
export function useResearch<T>(
  path: string | null,
  refresh = 0,
  poll = false,
): { data?: T; error?: string } {
  const [result, set] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function load(uri: string) {
      try {
        const data = await request<T>(uri, { signal });
        if (!signal.aborted) set({ path: uri, data });
      } catch (error) {
        if (!signal.aborted)
          set((prev) => ({
            path: uri,
            data: prev?.path === uri ? prev.data : undefined,
            error: problem(error),
          }));
      }
      if (poll && !signal.aborted)
        timer = window.setTimeout(() => void load(uri), 10000);
    }
    void load(path);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [path, refresh, poll]);
  return result?.path === path ? result : {};
}
