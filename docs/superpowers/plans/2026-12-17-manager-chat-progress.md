# Manager chat progress implementation plan

**Goal** Show each real step while the user waits, with a collapsible elapsed-time summary above the reply.

**Design** Follow the supplied chat screenshot. The active row shows the operation in progress. Each lookup keeps its own row, including repeated calls. The user can expand a row for the source and outcome. After delivery the timer stops and the reply and citations stay visible. A task card can continue to receive specialist activity.

**Architecture** Stream typed activity and a final reply on the existing POST when the browser requests NDJSON. A timer alone cannot identify tool calls. Polling would require a separate store for short-lived chat activity. Use existing task receipts for tracked work. Keep the original JSON protocol for other callers.

**Tech stack** TypeScript, Node HTTP, Zod, React, CSS modules and Vitest.

## Global constraints

Keep the existing turn ID, retry, task admission and permission rules. Only send bounded step metadata. Never send prompts, raw source data, credentials or private model output as activity.

## Review focus

- A delayed model must allow an earlier progress row to render.
- A source that fails or has no coverage must show that outcome.
- Missing or invalid final frames must allow a safe retry.
- Clearing the chat must discard late updates.
- Repeated tool calls need separate rows, scoped to the right turn or run.

## Server

- [x] Add deferred response and retrieval tests to `tests/unit/manager-chat-http.test.ts` alongside the existing conversation tests. Run `npm test -- manager-chat-http manager-conversation` and confirm progress is missing.
- [x] Add `ManagerChatStep` in `app/contracts/manager-chat.ts` and a per-turn reporter in `app/orchestration/conversation.ts`. Instrument `app/agents/manager/conversation.ts` and `app/tasks/runtime.ts` at the actual operations.
- [x] In `app/tasks/http.ts`, opt in with `Accept: application/x-ndjson`. Check that a progress line arrives before the deferred final response and the original JSON replay matches.

## Browser

- [x] Test split frames, interrupted transfers and JSON fallback in `frontend/src/services/agents/ManagerChatService.test.ts`. Run `npm --prefix frontend test -- ManagerChatService` to reproduce the missing transport.
- [x] Add an optional step observer in `AgentService.ts` and `HttpAgentService.ts`. Bound and validate the stream before notifying chat.
- [x] Test pending, completed and interrupted displays in `frontend/src/features/chat/ChatPanel.test.tsx` and deduplication in `conversationState.test.ts`.
- [x] Update `conversationState.ts` and `useManagerConversation.ts` to associate rows with the current turn. Render accessible disclosures in `ChatPanel.tsx` using the existing theme and task events.
- [x] Run the focused tests, both full test suites, type checks and frontend build. Exercise the live timeline, clearing and completed folds in a browser with isolated fixture data.
