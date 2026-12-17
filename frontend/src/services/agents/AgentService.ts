import type {
  AgentAnswer,
  AgentEvent,
  AskRequest,
  AgentTaskHandle,
} from '../../shared/types/agents.ts';
import type { TaskRecord } from '../../../../app/contracts/tasks.ts';
import type { TracePage } from '../../../../app/contracts/trace-export.ts';
import type {
  Artifact,
  ArtifactImport,
} from '../../../../app/contracts/artifacts.ts';
import type { CapabilityCard } from '../../../../app/contracts/capabilities.ts';
import type { ReductionPreviewView } from '../../../../app/contracts/damage-reduction-view.ts';
import type {
  ControlReceipt,
  TaskControl,
  TaskUpdate,
} from '../../../../app/contracts/controls.ts';
import type {
  WorldRecordReadResponse,
  WorldTaskResponse,
} from '../../../../app/contracts/world-api.ts';
import type {
  ManagerChatRequest,
  ManagerChatResponse,
  ManagerChatStep,
} from '../../../../app/contracts/manager-chat.ts';

export type TaskSummary = Pick<
  TaskRecord,
  'id' | 'status' | 'current_run_id' | 'updated_at' | 'usage'
> & { objective: string };
export interface TaskListPage {
  tasks: TaskSummary[];
  has_more: boolean;
  next_cursor?: string;
}
export interface TaskListOptions {
  limit?: number;
  cursor?: string;
  status?: 'all' | 'active' | 'failed';
}

export interface AgentService {
  readonly label: string;
  managerChat?(
    request: ManagerChatRequest,
    signal?: AbortSignal,
    onStep?: (step: ManagerChatStep) => void,
  ): Promise<ManagerChatResponse>;
  ask(
    request: AskRequest,
    onEvent: (event: AgentEvent) => void,
    signal: AbortSignal,
    onTask?: (task: AgentTaskHandle) => void,
  ): Promise<AgentAnswer>;
  watchTask?(
    taskId: string,
    onEvent: (event: AgentEvent) => void,
    signal: AbortSignal,
    onTask?: (task: AgentTaskHandle) => void,
  ): Promise<AgentAnswer>;
  readTask?(taskId: string, signal?: AbortSignal): Promise<TaskRecord>;
  readTrace?(
    taskId: string,
    runId: string,
    after?: number,
    signal?: AbortSignal,
  ): Promise<TracePage>;
  traceDownloadUrl?(
    taskId: string,
    runId: string,
    format: 'jsonl' | 'bundle',
  ): string;
  listTasks?(
    options?: TaskListOptions,
    signal?: AbortSignal,
  ): Promise<TaskListPage>;
  readReductionPreview?(
    taskId: string,
    signal?: AbortSignal,
  ): Promise<ReductionPreviewView>;
  updateTask?(
    taskId: string,
    update: TaskUpdate,
    operationKey: string,
    signal?: AbortSignal,
  ): Promise<ControlReceipt>;
  controlTask?(
    taskId: string,
    control: TaskControl,
    operationKey: string,
    signal?: AbortSignal,
  ): Promise<ControlReceipt>;
  importSource?(
    source: ArtifactImport,
    operationKey: string,
    signal?: AbortSignal,
  ): Promise<Artifact>;
  readArtifact?(artifactId: string, signal?: AbortSignal): Promise<Artifact>;
  readWorldTask?(
    taskId: string,
    signal?: AbortSignal,
  ): Promise<WorldTaskResponse>;
  readWorldRecord?(
    recordId: string,
    view: 'detail' | 'history' | 'lineage',
    options?: { limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<WorldRecordReadResponse>;
  capabilities?(signal?: AbortSignal): Promise<CapabilityCard[]>;
}
export class AgentTaskCancelledError extends Error {
  constructor() {
    super('The server cancelled this task. Saved artifacts remain available.');
    this.name = 'AgentTaskCancelledError';
  }
}
export class AgentRunError extends Error {
  readonly retryable: boolean;
  readonly category:
    | 'transport'
    | 'server'
    | 'response_validation'
    | 'task_response_validation'
    | 'unexpected';
  constructor(
    message: string,
    retryable: boolean,
    options: { category?: AgentRunError['category']; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'AgentRunError';
    this.retryable = retryable;
    this.category = options.category ?? 'server';
  }
}
