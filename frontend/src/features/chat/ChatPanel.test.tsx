import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRun } from '../dashboard/useAgentRun.ts';
import {
  at,
  artifactRef,
  fixtureAssignment,
  fixtureManager,
  fixtureTask,
  receipt,
  runId,
  taskId,
} from '../../services/agents/testFixtures.ts';
import { ChatPanel, type ChatPrefill } from './ChatPanel.tsx';
import { reviewDraft, reviewIssue } from './peatland-review.ts';
import { taskEvidence } from './SourceImport.tsx';

function renderChat(run = idleRun(), prefill: ChatPrefill | null = null) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(ChatPanel, { run, prefill }),
    ),
  );
}

function idleRun(): AgentRun {
  return {
    events: [],
    status: 'idle',
    statusText: 'Agents are idle. Ask a question to start.',
    startedAt: null,
    serviceLabel: 'Evidence task API',
    ask: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
    task: null,
    operationPending: false,
    operationError: null,
    receipt: null,
    control: vi.fn(),
    update: vi.fn(),
    importSource: vi.fn(),
    capabilities: [],
    capabilitiesError: null,
    latestAnswer: null,
  };
}

describe('chat after crew demo retirement', () => {
  let saved: unknown[];
  let storageKey: string;
  beforeEach(() => {
    saved = [];
    storageKey = 'haze.chat.v1';
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === storageKey ? JSON.stringify(saved) : null,
      setItem: vi.fn(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('offers the current evidence example without a crew-demo launch action', () => {
    const markup = renderChat();
    expect(markup).toContain(
      'Explain the difference between modeled PM2.5 estimates and sensor observations.',
    );
    expect(markup).not.toContain(
      'Explain the main conclusions from the available evidence',
    );
    expect(markup).not.toContain('Klang crew sample');
    expect(markup).not.toContain('Legacy scheduling demo');
  });
  it('shows the @task command and supplies it in the investigation example', () => {
    const markup = renderChat();
    expect(markup).toContain('@task');
    expect(markup).toContain('@task Investigate the PM2.5 evidence');
    expect(markup).toContain('Attach public evidence');
    expect(markup).toContain(
      '@task How could Klang have reduced the workdays lost',
    );
  });
  it('opens a tracked Malaysia review draft without attaching, sending or changing the reduction target', () => {
    const run = idleRun();
    const draft = reviewDraft(2017, 24.7);
    expect(draft).toEqual({
      question:
        '@task How could Malaysia have reduced health losses from haze in 2015 by at least 24.7%?',
      focusItemId: null,
      reviewEdition: 2017,
    });
    const html = renderChat(run, draft);
    expect(html).toContain(draft.question);
    expect(html).toContain('Health Facts 2017');
    expect(html).toMatch(/<details[^>]*open=""[^>]*>.*completed decision/i);
    expect(html).toMatch(/type="file"[^>]*accept="\.json"/);
    expect(html).toContain('reviewer');
    expect(html).not.toContain('Include each original');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
    expect(html).toContain('Cancel review draft');
    expect(run.importSource).not.toHaveBeenCalled();
    expect(run.ask).not.toHaveBeenCalled();
  });
  it('rejects a packet or mixed references in a review draft and keeps ordinary requests available', () => {
    expect(
      reviewIssue(2017, 1, { case: 'MY-2015-haze-peat-restoration' }),
    ).toMatch(/completed decision/i);
    expect(reviewIssue(2017, 2)).toMatch(/one decision/i);
    expect(reviewIssue(2017, 1)).toBeUndefined();
    expect(reviewIssue(undefined, 2)).toBeUndefined();
    const html = renderChat(idleRun(), {
      question: '@task Research haze mortality in Malaysia',
      focusItemId: null,
    });
    expect(html).not.toContain('Cancel review draft');
    expect(html).toContain('Include each original');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
  });
  it('guides a manually typed Malaysia request without requiring a decision for a first preview', () => {
    const html = renderChat(idleRun(), {
      question:
        '@task How could Malaysia have reduced health losses from haze in 2015?',
      focusItemId: null,
    });
    expect(html).toMatch(/only the completed decision JSON/i);
    expect(html).toMatch(/paired.*same model draw/i);
    expect(html).not.toContain('Include each original');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
  });
  it('checks the form structure and edition without treating a negative decision as an invalid upload', () => {
    const finding = {
      verdict: 'rejected',
      basis: 'Test only',
      unresolved_questions: [],
    };
    const decision = {
      schema_version: 'haze.research.peatland-review.v1',
      case: 'MY-2015-haze-peat-restoration',
      method: 'my-2015.v1',
      intended_use:
        'malaysia-national-and-per-resident-2015-usd-historical-only',
      edition: 2017,
      sha256: Object.fromEntries(
        [
          'manifest',
          'study',
          'supplement',
          'review',
          'thesis',
          'population',
          'population_record',
        ].map((k) => [k, '0'.repeat(64)]),
      ),
      expert: {
        name: 'Test only',
        qualification: 'Test only',
        independent: true,
        disclosure: 'Test only',
      },
      national: finding,
      per_resident: finding,
      limitations: ['Synthetic test data'],
      decided_at: '2026-10-01T00:00:00Z',
      expires_at: '2027-10-01T00:00:00Z',
    };
    expect(reviewIssue(2017, 1, decision)).toBeUndefined();
    expect(reviewIssue(2016, 1, decision)).toContain('Health Facts 2016');
    expect(reviewIssue(2017, 1, { ...decision, expert: {} })).toMatch(
      /completed decision JSON/,
    );
  });
  it('includes only exact imported and saved references for a fresh tracked command', () => {
    const imported = {
      ...artifactRef,
      filename: 'private.csv',
      content: 'secret',
    };
    const saved = { ...artifactRef, id: taskId };
    const result = taskEvidence(
      ' @task Research haze mortality',
      false,
      [imported],
      JSON.stringify([saved]),
    );
    expect(result).toEqual({ refs: [artifactRef, saved] });
    expect(JSON.stringify(result)).not.toContain('private.csv');
    expect(JSON.stringify(result)).not.toContain('secret');
    for (const text of [
      'Explain @task',
      'How much damage?',
      '@task',
      '@tasks accidental',
    ]) {
      expect(taskEvidence(text, false, [imported], 'malformed')).toEqual({});
    }
    expect(
      taskEvidence('@task answer to existing question', true, [imported], ''),
    ).toEqual({});
    expect(
      taskEvidence('@task Research haze mortality', false, [], ''),
    ).toEqual({});
  });
  it('blocks malformed or conflicting references, and rejects more than 32 task sources', () => {
    for (const invalid of [
      'bad',
      JSON.stringify({ ...artifactRef, content: 'private' }),
      JSON.stringify([{ ...artifactRef, sha256: 'bad' }]),
      JSON.stringify([{ ...artifactRef, version: 2 }]),
      JSON.stringify(
        Array.from({ length: 32 }, () => ({
          ...artifactRef,
          id: crypto.randomUUID(),
        })),
      ),
    ]) {
      const result = taskEvidence(
        '@task Investigate haze mortality',
        false,
        [artifactRef],
        invalid,
      );
      expect(result.error).toBeTruthy();
      expect(result.refs).toBeUndefined();
    }
  });
  it('shows the running step before delivery and keeps the elapsed work above the final answer', () => {
    const pending = {
      id: 'turn',
      role: 'agents',
      at: new Date().toISOString(),
      state: 'pending',
      steps: [
        { id: 1, operation: 'message', status: 'completed' },
        {
          id: 2,
          operation: 'haze_latest',
          status: 'running',
          location: 'Singapore',
          provider: 'open-meteo',
        },
      ],
    };
    saved = [pending];
    const working = renderChat();
    expect(working).toContain('Working for');
    expect(working).toContain('Checking haze in Singapore');
    expect(working).toContain('Open-Meteo');
    expect(working).not.toContain('Thinking…');
    saved = [
      {
        ...pending,
        state: 'done',
        elapsedMs: 51000,
        paragraphs: ['Here is your answer.'],
        steps: [
          pending.steps[0],
          { ...pending.steps[1], status: 'completed', count: 3 },
        ],
      },
    ];
    const done = renderChat();
    expect(done).toContain('Worked for 51s');
    expect(done).toContain('Checked haze in Singapore');
    expect(done).toContain('3 records');
    expect(done).toContain('Here is your answer.');
    expect(done.indexOf('Worked for')).toBeLessThan(
      done.indexOf('Here is your answer.'),
    );
    expect(done).toContain('<summary');
  });
  it('counts returned FIRMS summaries separately from the number of hotspots inside them', () => {
    saved = [
      {
        id: 'turn',
        role: 'agents',
        at,
        state: 'done',
        elapsedMs: 1200,
        steps: [
          {
            id: 1,
            operation: 'haze_latest',
            status: 'completed',
            provider: 'firms',
            location: 'Singapore',
            count: 1,
          },
          {
            id: 2,
            operation: 'haze_latest',
            status: 'completed',
            provider: 'openaq',
            location: 'Singapore',
            count: 2,
          },
        ],
      },
    ];
    const markup = renderChat();
    expect(markup).toContain('NASA FIRMS');
    expect(markup).toContain('1 record');
    expect(markup).not.toContain('1 hotspot');
    expect(markup).toContain('2 readings');
  });
  it('leaves no running indicator on interrupted work and labels unavailable sources', () => {
    saved = [
      {
        id: 'turn',
        role: 'agents',
        at,
        state: 'error',
        elapsedMs: 1600,
        error: 'Interrupted.',
        steps: [
          {
            id: 1,
            operation: 'haze_latest',
            status: 'unavailable',
            location: 'Singapore',
            provider: 'openaq',
          },
          { id: 2, operation: 'results', status: 'running' },
        ],
      },
    ];
    const markup = renderChat();
    expect(markup).toContain('Unavailable');
    expect(markup).toContain('Interrupted');
    expect(markup).not.toContain('Working for');
  });
  it('shows actual tool receipts once under the active task without exposing raw inputs or other tasks', () => {
    const run = idleRun();
    const record = fixtureTask();
    record.status = 'running';
    record.assignments = [fixtureAssignment()];
    run.task = {
      id: taskId,
      schemaVersion: 'haze.task.v3',
      record,
      taskUrl: '/api/tasks/' + taskId,
      status: 'running',
    };
    run.events = [
      'attempt_charged',
      'attempt_completed',
      'attempt_completed',
    ].map((type, index) => ({
      type: 'task_event' as const,
      at,
      message: 'Receipt',
      runId,
      receipt: {
        ...receipt(index + 1, type, 'HazeOps'),
        task_id: index === 2 ? runId : taskId,
        data: {
          kind: 'tool',
          attempt_id: 'a',
          tool: index === 2 ? 'other.tool' : 'pm25.retrieve',
          input: 'private input',
          status: index ? 'completed' : 'started',
        },
      },
    }));
    const markup = renderChat(run);
    expect(markup.match(/pm25\.retrieve/g)).toHaveLength(1);
    expect(markup).not.toMatch(/other\.tool|private input/);
    record.generation++;
    expect(renderChat(run)).not.toContain('pm25.retrieve');
  });
  it('keeps next-task permissions and lifecycle controls out of chat', () => {
    const markup = renderChat();
    expect(markup).not.toContain('Nightshift');
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).not.toContain('Cancel task');
    expect(markup).not.toContain('Pause task');
  });

  it('retains saved legacy text and safely ignores retired structured payloads', () => {
    storageKey = 'hazewatch.chat.v1';
    saved = [
      {
        id: 'old',
        role: 'agents',
        at: '2026-10-24T00:00:00Z',
        state: 'done',
        paragraphs: ['Historical fictional comparison.'],
        source: 'model',
        scheduling: { invalid: 'old contract' },
        agentExecution: 'old receipt shape',
      },
    ];
    const markup = renderChat();
    expect(markup).toContain('Historical fictional comparison.');
    expect(markup).toContain(
      'Archived crew demo. Saved text is retained; structured scheduling',
    );
    expect(markup).not.toContain('AI model answer');
    expect(markup).not.toContain('Loading schedule');
  });

  it('retains a known stale label in browser history after another task is selected', () => {
    saved = [
      {
        id: 'historical',
        role: 'agents',
        at: '2026-10-25T00:00:00Z',
        state: 'done',
        stale: true,
        paragraphs: ['Earlier answer.'],
        evidence: {
          taskUrl: '/api/tasks/earlier',
          result: fixtureTask().result,
        },
      },
    ];
    const markup = renderChat();
    expect(markup).toContain('Stale result');
    expect(markup).toContain('Currency: stale');
  });

  it('keeps a saved dashboard report link and labels its template source', () => {
    saved = [
      {
        id: 'report-answer',
        role: 'agents',
        at: '2026-10-25T00:00:00Z',
        state: 'done',
        source: 'template',
        paragraphs: ['Report opened.'],
        task: {
          taskId: 'report-1',
          title: 'Outdoor work plan',
          kind: 'scheduling',
        },
      },
    ];
    const markup = renderChat();
    expect(markup).toContain('href="/report/report-1"');
    expect(markup).toContain('Template answer from real records');
  });

  it('shows a compact workspace card while a task runs', () => {
    const run = idleRun();
    run.status = 'cancelled';
    run.statusText =
      'Stopped waiting. Check the saved task for its server status.';
    run.task = {
      id: taskId,
      schemaVersion: 'haze.task.v3',
      record: {
        ...fixtureTask(),
        status: 'running',
        manager: fixtureManager(),
      },
      taskUrl: '/api/tasks/current',
      status: 'running',
    };
    const markup = renderChat(run);
    expect(markup).toContain('Open Manager workspace');
    expect(markup).toContain(`href="/manager/${taskId}"`);
    expect(markup).not.toContain('Cancel task');
    expect(markup).not.toContain('Pause task');
    expect(markup).not.toContain('Stop waiting');
    expect(markup).not.toContain('Open task report');
    expect(markup).not.toContain('Correct or clarify this task');
    expect(markup).not.toContain('Attach source material');
    expect(markup).not.toContain('Paste a source instead');
    expect(markup).not.toContain('Optional task scope');
    expect(markup).not.toContain('id="manager-workspace-title"');
    expect(markup).not.toContain('Interpreted objective');
    expect(markup).not.toContain(
      'Describe what you need to understand or investigate.',
    );
    expect(markup).not.toContain(
      'Explain the difference between modeled PM2.5 estimates',
    );
  });

  it('shows a restored completed task without welcome prompts and lets it be cleared', () => {
    const run = idleRun();
    run.status = 'completed';
    run.statusText = 'Answer ready.';
    run.task = {
      id: 'current',
      schemaVersion: 'haze.task.v3',
      record: fixtureTask(),
      taskUrl: '/api/tasks/current',
      status: 'completed',
    };
    const markup = renderChat(run);
    expect(markup).toContain(
      'Completed. The result is available in the Manager workspace.',
    );
    expect(markup).not.toContain(run.task.record!.result!.answer);
    expect(markup).toContain('Clear chat');
    expect(markup).not.toContain(
      'Describe what you need to understand or investigate.',
    );
    expect(markup).not.toContain(
      'Explain the difference between modeled PM2.5 estimates',
    );
  });
  it('shows the fresh conversation after Clear even if the dashboard retains a restored task', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'haze.chat.detached-task-restore.v1'
          ? 'false'
          : key === 'haze.chat.v1'
            ? '[]'
            : null,
      setItem: vi.fn(),
    });
    const run = idleRun();
    run.status = 'completed';
    run.task = {
      id: taskId,
      schemaVersion: 'haze.task.v3',
      taskUrl: `/api/tasks/${taskId}`,
      status: 'completed',
      record: fixtureTask(),
    };
    const markup = renderChat(run);
    expect(markup).toContain('Latest haze information for Singapore');
    expect(markup).not.toContain('Open Manager workspace');
    expect(markup).not.toContain('The task is complete');
    expect(markup).not.toContain('Clear chat');
  });

  it('shows task questions as Manager messages answerable in chat', () => {
    const run = idleRun();
    const record = fixtureTask();
    record.status = 'waiting';
    delete record.result;
    record.questions = [
      {
        id: taskId,
        task_id: taskId,
        run_id: runId,
        objective_revision: 1,
        question: 'Which evidence or source should I analyze?',
        kind: 'human',
        status: 'open',
        created_at: at,
      },
    ];
    run.status = 'waiting';
    run.task = {
      id: taskId,
      schemaVersion: 'haze.task.v3',
      record,
      taskUrl: `/api/tasks/${taskId}`,
      status: 'waiting',
    };
    const markup = renderChat(run);
    expect(markup).toContain('Which evidence or source should I analyze?');
    expect(markup).toContain('Answer this question');
    expect(markup).toContain(`href="/manager/${taskId}"`);
    expect(markup).not.toContain('Clarification needed');
    expect(markup).not.toContain('Answer in task report');
    expect(markup).not.toContain('Result: full');
    expect(markup).not.toContain('Correct or clarify this task');
  });
});
