import type { AgentModel } from '../adapters/agent-model.js';
import type {
  ManagerChatCitation,
  ManagerChatError,
  ManagerChatQuestion,
  ManagerChatRequest,
  ManagerChatStep,
} from '../contracts/manager-chat.js';
import type { TaskIdentity, TaskRequest } from '../contracts/tasks.js';
import type { TaskStore } from '../tasks/store.js';
import type { ModelRouteService } from './model-service.js';
import type { ExecutionMode } from './ports.js';

export type ManagerConversationResolution =
  | {
      kind: 'reply' | 'clarification';
      paragraphs: string[];
      citations: ManagerChatCitation[];
      error?: ManagerChatError;
    }
  | {
      kind: 'start_task';
      request: TaskRequest;
      title: string;
      paragraphs: string[];
      citations: ManagerChatCitation[];
    }
  | {
      kind: 'answer_task';
      answer_to: ManagerChatQuestion;
      passage: string;
      paragraphs: string[];
      citations: ManagerChatCitation[];
    };

/** Each conversational turn performs its operations in sequence. */
export class ManagerChatProgress {
  private sequence = 0;
  private active: ManagerChatStep | undefined;

  constructor(private readonly report?: (step: ManagerChatStep) => void) {}

  private notify(step: ManagerChatStep) {
    try {
      this.report?.(step);
    } catch {
      // Observing a turn must never change its outcome or interrupt a commit.
    }
  }

  start(
    operation: ManagerChatStep['operation'],
    details: Pick<ManagerChatStep, 'location' | 'provider'> = {},
  ) {
    this.active = {
      id: ++this.sequence,
      operation,
      status: 'running',
      ...details,
    };
    this.notify(this.active);
  }

  finish(
    status: Exclude<ManagerChatStep['status'], 'running'> = 'completed',
    count?: number,
  ) {
    if (!this.active) return;
    this.notify({
      ...this.active,
      status,
      ...(count === undefined ? {} : { count }),
    });
    this.active = undefined;
  }
}

export interface ManagerConversationService {
  resolve(
    request: ManagerChatRequest,
    identity: TaskIdentity,
    signal: AbortSignal,
    progress?: ManagerChatProgress,
  ): Promise<ManagerConversationResolution>;
}
export interface ManagerConversationFactoryOptions {
  store: TaskStore;
  mode: ExecutionMode;
  env: NodeJS.ProcessEnv;
  model?: AgentModel;
  modelRoutes: ModelRouteService;
  diagnostic: (category: ManagerChatError['category'], error: unknown) => void;
}
export type ManagerConversationFactory = (
  options: ManagerConversationFactoryOptions,
) => ManagerConversationService;
