import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ArtifactRef } from '../../../../app/contracts/artifacts.ts';
import {
  researchAdvanceSchema,
  researchControlSchema,
  researchPairedUpdateSchema,
  researchSettingsRequestSchema,
  researchPromoteSchema,
  researchReplaceSchema,
  researchRunNextSchema,
  type ResearchAdvance,
  type ResearchReplacement,
  type ResearchRunNext,
  type Settings,
} from '../../../../app/contracts/research.ts';
import type {
  InvestigationDetail,
  Status,
} from '../../../../app/contracts/research-preview.ts';
export type { Settings, Status };
export type {
  Assessment,
  Candidate,
  InvestigationDetail,
  Match,
  Objective,
} from '../../../../app/contracts/research-preview.ts';
export {
  researchHistorySchema,
  researchInvestigationSchema,
  researchLibrarySchema,
  researchObjectivesSchema,
  researchStatusSchema,
} from '../../../../app/contracts/research-preview.ts';

export type Action = z.infer<typeof researchControlSchema>['action'];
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
export function researchRecordUrl(id: string) {
  return base + 'investigations/' + encodeURIComponent(id);
}
async function request(path: string, init: RequestInit): Promise<unknown> {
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
  return data;
}

const reassessmentReceipt = z.object({
  task_id: z.uuid(),
  status_url: z.string(),
  events_url: z.string(),
});

export async function startPairedUpdate(
  detail: InvestigationDetail,
  source: ArtifactRef,
  key: string,
) {
  const body = researchPairedUpdateSchema.parse({
    schema_version: 'haze.research.paired-update.v1',
    expected_revision: detail.objective_revision,
    investigation_id: detail.id,
    source,
  });
  const receipt = reassessmentReceipt.safeParse(
    await request(
      `objectives/${encodeURIComponent(detail.objective_id)}/paired`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body),
      },
    ),
  );
  if (!receipt.success)
    throw new Error(
      'Could not confirm the new task. Retry with the same file.',
    );
  return receipt.data.task_id;
}

export type Replacement = Omit<ResearchReplacement, 'schema_version'>;
export type Advance = Omit<ResearchAdvance, 'schema_version'>;
export type RunNext = Omit<ResearchRunNext, 'schema_version'>;

/** The scheduler determines whether a future check can run early. */
export function runNextFor(status: Status) {
  if (
    !status.run_next ||
    status.state !== 'running' ||
    status.active ||
    status.backlog ||
    status.owned_work?.length
  )
    return;
  const { category, ...target } = status.run_next;
  const payload: RunNext = { expected_revision: status.revision, ...target };
  return { category, payload };
}

/** A waiting label alone can also mean an open question or a pending call. */
export function advanceFor(
  status: Status,
  taskId: string,
  investigationId?: string | null,
) {
  const work = status.owned_work?.find((row) => row.task_id === taskId);
  if (
    !work?.advance ||
    status.state !== 'running' ||
    work.status !== 'waiting' ||
    work.parked ||
    status.remote_pending.includes(taskId) ||
    (investigationId !== undefined &&
      investigationId !== work.advance.investigation_id)
  )
    return;
  const { reason, ...target } = work.advance;
  const payload: Advance = {
    expected_revision: status.revision,
    task_id: taskId,
    ...target,
  };
  return { id: 'research-wait-' + target.investigation_id, reason, payload };
}

/** A changed call, question or scheduler state must close the previous review. */
export function replacementFor(status: Status, task_id: string) {
  const attempt = status.remote_attempts?.find(
    (row) => row.task_id === task_id,
  );
  if (
    !attempt?.replacement ||
    attempt.state !== 'unknown' ||
    attempt.paused ||
    attempt.replacement_authorised
  )
    return;
  const { question, ...target } = attempt.replacement;
  const payload: Replacement = {
    expected_revision: status.revision,
    task_id,
    ...target,
    confirm: true,
  };
  return {
    key: JSON.stringify([payload, question, status.state]),
    question,
    payload,
  };
}

type Operation = { expected_revision: number } & (
  | { settings: Settings }
  | { action: Action }
  | { objectiveId: string }
  | Advance
  | RunNext
  | Replacement
);
/** Only an unchanged retry may reuse a receipt. */
export class ResearchIntent {
  private previous?: { body: string; path: string; key: string };
  async send(
    operation:
      'settings' | 'control' | 'promote' | 'replace' | 'advance' | 'run-next',
    input: Operation,
  ) {
    const { expected_revision } = input;
    const path =
      'objectiveId' in input
        ? `objectives/${encodeURIComponent(input.objectiveId)}/promote`
        : operation;
    const schema = {
      control: researchControlSchema,
      settings: researchSettingsRequestSchema,
      promote: researchPromoteSchema,
      replace: researchReplaceSchema,
      advance: researchAdvanceSchema,
      'run-next': researchRunNextSchema,
    }[operation];
    const parsed = schema.safeParse({
      schema_version: `haze.research.${operation}.v1`,
      expected_revision,
      ...('objectiveId' in input ? {} : input),
    });
    if (!parsed.success)
      throw new Error(
        'Check the research settings for ' +
          (parsed.error.issues[0]?.path.join('.') || operation) +
          '.',
      );
    const body = JSON.stringify(parsed.data);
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
  schema: z.ZodType<T>,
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
        const parsed = schema.safeParse(await request(uri, { signal }));
        if (!parsed.success)
          throw new Error(
            'The research service returned an invalid response. Refresh to try again.',
          );
        if (!signal.aborted) set({ path: uri, data: parsed.data });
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
  }, [path, refresh, poll, schema]);
  return result?.path === path ? result : {};
}
