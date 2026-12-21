import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Link } from 'react-router';
import type { ManagerChatQuestion } from '../../../../app/contracts/manager-chat.ts';
import type { Artifact } from '../../../../app/contracts/artifacts.ts';
import { articleReviewSchema } from '../../../../app/contracts/research-article-review.ts';
import type { AgentRun } from '../dashboard/useAgentRun.ts';
import { Button } from '../../shared/ui/Button.tsx';
import { ChatActivity, TaskActivity } from './ChatActivity.tsx';
import { TaskResult } from './TaskResult.tsx';
import {
  SourceImport,
  sourceReferences,
  taskEvidence,
} from './SourceImport.tsx';
import {
  reconcileTaskMessages,
  type ChatMessage,
} from './conversationState.ts';
import { useManagerConversation } from './useManagerConversation.ts';
import {
  isReviewRequest,
  reviewIssue,
  type ReviewEdition,
} from './peatland-review.ts';
import styles from './ChatPanel.module.css';

const EXAMPLE_PROMPTS = [
  '@task How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?',
  'Explain the difference between modeled PM2.5 estimates and sensor observations.',
  'Latest haze information for Singapore',
  '@task Investigate the PM2.5 evidence for Kuala Lumpur during 2026-10-23 to 2026-10-24 and write a report.',
];

const SOURCE_LABEL = {
  mock_template: 'Demo answer (template)',
  template: 'Template answer from real records (no AI model connected)',
  model: 'Archived crew demo',
  template_fallback: 'Archived template answer',
  computed_demo: 'Archived crew demo',
  input_required: 'Archived input request',
  evidence_model: 'Live evidence · model synthesis',
  evidence_fixture: 'Fixture evidence · model orchestration',
} as const;

export interface ChatPrefill {
  question: string;
  focusItemId: string | null;
  reviewEdition?: ReviewEdition;
  articleReviewId?: string;
}

export function articleResponseIssue(
  investigationId: string,
  content: unknown,
) {
  const response = articleReviewSchema.safeParse(content);
  if (!response.success)
    return 'Choose a completed article response JSON. Check the reviewer fields, verdict, limitations and dates.';
  if (response.data.subject.investigationId !== investigationId)
    return 'This response belongs to a different investigation. Open its original preview to submit it.';
}

export function ChatPanel({
  run,
  prefill,
}: {
  run: AgentRun;
  prefill: ChatPrefill | null;
}) {
  const conversation = useManagerConversation(run.task, run.observeTask);
  const [draft, setDraft] = useState(prefill?.question ?? '');
  const [reviewEdition, setReviewEdition] = useState(prefill?.reviewEdition);
  const [articleReviewId, setArticleReviewId] = useState(
    prefill?.articleReviewId,
  );
  const review = reviewEdition ?? articleReviewId;
  const [focusItemId, setFocusItemId] = useState<string | null>(null);
  const [answerTo, setAnswerTo] = useState<ManagerChatQuestion>();
  const [sources, setSources] = useState<Artifact[]>([]);
  const [savedRefs, setSavedRefs] = useState('');
  const [importing, setImporting] = useState(false);
  const evidence = taskEvidence(draft, !!answerTo, sources, savedRefs);
  const error =
    evidence.error ??
    (articleReviewId && sources.length
      ? articleResponseIssue(articleReviewId, sources[0].content)
      : reviewIssue(
          reviewEdition,
          evidence.refs?.length ?? 0,
          sources[0]?.content,
        ));
  const blocked =
    !draft.trim() ||
    conversation.sending ||
    importing ||
    !!error ||
    (!!review && evidence.refs?.length !== 1);
  const tracked = !answerTo && /^@task\s+\S/.test(draft.trim());
  const clearSources = () => {
    setReviewEdition(undefined);
    setArticleReviewId(undefined);
    setSources([]);
    setSavedRefs('');
  };
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messages =
    conversation.allowDetachedRestore &&
    run.task?.record &&
    !conversation.messages.some(
      (message) => message.taskCard?.task_id === run.task?.id,
    )
      ? reconcileTaskMessages(
          conversation.messages,
          run.task.record,
          conversation.seenEvents,
        )
      : conversation.messages;

  useEffect(() => {
    if (!prefill) return;
    clearSources();
    setReviewEdition(prefill.reviewEdition);
    setArticleReviewId(prefill.articleReviewId);
    setDraft(prefill.question);
    setFocusItemId(prefill.focusItemId);
    setAnswerTo(undefined);
    inputRef.current?.focus();
  }, [prefill]);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [conversation.messages]);

  const send = () => {
    if (blocked) return;
    const text = draft;
    clearSources();
    setDraft('');
    setFocusItemId(null);
    setAnswerTo(undefined);
    void conversation.send(text, focusItemId, answerTo, evidence.refs);
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      send();
    }
  };
  const clear = () => {
    clearSources();
    conversation.clear();
    run.reset();
    setDraft('');
    setFocusItemId(null);
    setAnswerTo(undefined);
    inputRef.current?.focus();
  };

  return (
    <section className={styles.chat} aria-labelledby="chat-title">
      <div className={styles.header}>
        <h2 id="chat-title">Chat with the Manager</h2>
        {messages.length > 0 && (
          <Button
            size="small"
            variant="ghost"
            onClick={clear}
            disabled={importing}
          >
            Clear chat
          </Button>
        )}
      </div>
      {messages.length === 0 ? (
        <div className={styles.empty}>
          <p>
            Ask a question, or type <code>@task</code> followed by your
            objective to start a tracked task.
          </p>
          <ul className={styles.prompts}>
            {EXAMPLE_PROMPTS.map((prompt) => (
              <li key={prompt}>
                <button
                  type="button"
                  className={styles.prompt}
                  disabled={importing}
                  onClick={() => {
                    clearSources();
                    setDraft(prompt);
                    setFocusItemId(null);
                    setAnswerTo(undefined);
                    inputRef.current?.focus();
                  }}
                >
                  {prompt}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ol
          ref={listRef}
          className={styles.messages}
          role="log"
          aria-label="Conversation"
          aria-live="polite"
        >
          {messages.map((message) => (
            <li
              key={message.id}
              className={message.role === 'user' ? styles.user : styles.agents}
            >
              <span className={styles.who}>
                {message.role === 'user' ? 'You' : 'Manager'}
              </span>
              {message.role === 'agents' && <ChatActivity message={message} />}
              <MessageBody
                message={message}
                onRetry={() => void conversation.retry(message)}
                retryDisabled={conversation.sending}
                onAnswer={(question) => {
                  clearSources();
                  setAnswerTo(question);
                  inputRef.current?.focus();
                }}
                observationError={
                  message.taskCard
                    ? conversation.observationErrors[message.taskCard.task_id]
                    : undefined
                }
              />
              {run.task?.record &&
                message.taskCard?.task_id === run.task.id && (
                  <TaskActivity record={run.task.record} events={run.events} />
                )}
            </li>
          ))}
        </ol>
      )}
      {answerTo && (
        <p className={styles.focusNote}>
          Replying to a task question.{' '}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => setAnswerTo(undefined)}
          >
            Ask something else
          </button>
        </p>
      )}
      {!answerTo && (
        <details
          className={styles.scopeInput}
          key={review ?? (tracked ? 'tracked' : 'message')}
          open={review ? true : undefined}
        >
          <summary>
            {articleReviewId
              ? 'Attach the completed article response'
              : reviewEdition
                ? 'Attach the completed decision · Health Facts ' +
                  reviewEdition
                : 'Attach public evidence to @task'}
            {evidence.refs && ' (' + evidence.refs.length + ')'}
          </summary>
          {!tracked ? (
            <p>
              Start a message with @task and an objective to attach evidence.
            </p>
          ) : (
            <>
              {review ? (
                <p>
                  Choose one completed{' '}
                  {articleReviewId ? 'article response' : 'decision'} JSON with
                  the reviewer’s consent. The service saves the file when you
                  select it. Live tasks may use model providers. Send starts a
                  new comparison and checks the originals separately.
                </p>
              ) : (
                <p>
                  Optional. Use public originals and review records only.
                  Imports are saved to the task service. Live tasks may use
                  model providers. Keep private details out of the files and
                  question.
                </p>
              )}
              <SourceImport
                idPrefix="manager-task"
                sources={sources}
                onChange={setSources}
                importSource={run.importSource}
                onPending={setImporting}
                maxSources={review ? 1 : 32}
                required={!!review && !savedRefs.trim()}
                formats={review ? ['json'] : undefined}
                defaultFilename={
                  articleReviewId
                    ? 'article-response.json'
                    : reviewEdition
                      ? 'malaysia-2015-review-decision.json'
                      : undefined
                }
                disabled={conversation.sending}
                attachmentPurpose="The next tracked task will use these exact versions."
              />
              {!articleReviewId && (
                <>
                  {sources.length > 0 && (
                    <details>
                      <summary>
                        Copy imported references for review records
                      </summary>
                      <textarea
                        readOnly
                        aria-label="Imported references"
                        rows={3}
                        value={JSON.stringify(sourceReferences(sources))}
                      />
                    </details>
                  )}
                  <label htmlFor="manager-evidence-refs">
                    Use existing references
                  </label>
                  <p>
                    {reviewEdition
                      ? 'Alternatively, paste the saved decision reference with id, version and sha256. Leave out the packet and original sources.'
                      : isReviewRequest(draft)
                        ? 'For a review, attach only the completed decision JSON or paste its saved reference with id, version and sha256. For a paired loss comparison, attach one national results JSON. Each baseline and remaining loss must come from the same model draw.'
                        : 'Paste a JSON object or list with id, version and sha256. Include each original, output and review. Up to 32 sources in total.'}
                  </p>
                  <textarea
                    id="manager-evidence-refs"
                    value={savedRefs}
                    rows={2}
                    disabled={conversation.sending || importing}
                    maxLength={16000}
                    onChange={(event) => setSavedRefs(event.target.value)}
                  />
                </>
              )}
            </>
          )}
        </details>
      )}
      {review && (
        <button
          type="button"
          className={styles.linkButton}
          disabled={importing}
          onClick={() => {
            clearSources();
            setDraft('');
            inputRef.current?.focus();
          }}
        >
          Cancel review draft
        </button>
      )}
      {error && (
        <p role="alert" className={styles.cancellationError}>
          {error}
        </p>
      )}
      <form className={styles.form} onSubmit={onSubmit}>
        <label htmlFor="chat-input" className="visually-hidden">
          Your message to the Manager
        </label>
        <textarea
          id="chat-input"
          ref={inputRef}
          rows={2}
          value={draft}
          readOnly={importing || !!review}
          placeholder="Ask the Manager or use @task with an objective (Shift+Enter for a new line)"
          onChange={(event) => {
            const next = event.target.value;
            if (tracked && !/^@task\s+\S/.test(next.trim())) clearSources();
            setDraft(next);
          }}
          onKeyDown={onKeyDown}
          maxLength={16000}
        />
        <Button type="submit" variant="primary" disabled={blocked}>
          Send
        </Button>
      </form>
      {focusItemId && (
        <p className={styles.focusNote}>
          Asking about the selected item.{' '}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => setFocusItemId(null)}
          >
            Ask generally instead
          </button>
        </p>
      )}
    </section>
  );
}

function MessageBody({
  message,
  onRetry,
  retryDisabled,
  onAnswer,
  observationError,
}: {
  message: ChatMessage;
  onRetry: () => void;
  retryDisabled: boolean;
  onAnswer: (question: ManagerChatQuestion) => void;
  observationError?: string;
}) {
  if (message.role === 'user')
    return <p className={styles.bubble}>{message.text}</p>;
  if (message.state === 'pending') return null;
  if (message.state === 'error' || message.state === 'cancelled')
    return (
      <div className={`${styles.bubble} ${styles.error}`} role="alert">
        <p>
          {message.error ??
            'Delivery was interrupted. Any admitted task remains saved.'}
        </p>
        {message.retryable && message.request && (
          <Button size="small" onClick={onRetry} disabled={retryDisabled}>
            Retry
          </Button>
        )}
      </div>
    );
  if (message.state === 'task_cancelled')
    return (
      <p className={`${styles.bubble} ${styles.muted}`}>
        The server cancelled this task. Saved artifacts remain available.
      </p>
    );
  return (
    <div className={styles.bubble}>
      {(message.scheduling !== undefined ||
        message.agentExecution !== undefined) && (
        <p className={styles.source}>
          Archived crew demo. Saved text is retained; structured scheduling
          details are no longer available.
        </p>
      )}
      {message.text && <p>{message.text}</p>}
      {message.stale && !message.evidence && (
        <p className={styles.muted}>
          Historical message from an earlier task revision.
        </p>
      )}
      {message.paragraphs?.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      {message.evidence?.result?.schema_version === 'haze.task.result.v3' && (
        <TaskResult
          evidence={message.evidence}
          stale={Boolean(message.stale)}
        />
      )}
      {message.taskCard && (
        <div className={styles.taskCard}>
          <strong>{message.taskCard.title}</strong>
          <p>{message.taskCard.summary}</p>
          {observationError && (
            <p className={styles.muted}>
              Progress is temporarily unavailable. The last confirmed task state
              is shown.
            </p>
          )}
          <Link to={`/manager/${encodeURIComponent(message.taskCard.task_id)}`}>
            Open Manager workspace
          </Link>
        </div>
      )}
      {message.workspaceTaskId && (
        <Link to={`/manager/${encodeURIComponent(message.workspaceTaskId)}`}>
          Open Manager workspace
        </Link>
      )}
      {message.task && (
        <Link to={`/report/${encodeURIComponent(message.task.taskId)}`}>
          Open the report: {message.task.title}
        </Link>
      )}
      {message.taskQuestion && !message.questionAnswered && (
        <Button
          size="small"
          variant="ghost"
          onClick={() => onAnswer(message.taskQuestion!)}
        >
          Answer this question
        </Button>
      )}
      {message.taskQuestion && message.questionAnswered && (
        <span className={styles.muted}>
          This question is no longer waiting for an answer.
        </span>
      )}
      {message.citations && message.citations.length > 0 && (
        <div className={styles.citations}>
          <span>Sources:</span>
          {message.citations.map((citation, index) => (
            <span key={citation.id ?? index} className={styles.citation}>
              {citation.href ? (
                <a href={citation.href} target="_blank" rel="noreferrer">
                  [{citation.id ?? index + 1}] {citation.label}
                </a>
              ) : 'itemId' in citation && citation.itemId ? (
                <Link to={`/item/${encodeURIComponent(citation.itemId)}`}>
                  {citation.label}
                </Link>
              ) : (
                <span>{citation.label}</span>
              )}
              {'observed_at' in citation && citation.observed_at && (
                <>
                  {' '}
                  · {citation.kind === 'modeled'
                    ? 'Modeled for'
                    : 'Observed'}{' '}
                  <time dateTime={citation.observed_at}>
                    {citation.observed_at}
                  </time>
                </>
              )}
              {'retrieved_at' in citation && citation.retrieved_at && (
                <>
                  {' '}
                  · Retrieved{' '}
                  <time dateTime={citation.retrieved_at}>
                    {citation.retrieved_at}
                  </time>
                </>
              )}
              {'kind' in citation && citation.kind && (
                <> · {citation.kind.replaceAll('_', ' ')}</>
              )}
            </span>
          ))}
        </div>
      )}
      {message.errorCategory && message.retryable && message.request && (
        <Button size="small" onClick={onRetry} disabled={retryDisabled}>
          Retry
        </Button>
      )}
      {message.source && (
        <p className={styles.source}>{SOURCE_LABEL[message.source]}</p>
      )}
    </div>
  );
}
