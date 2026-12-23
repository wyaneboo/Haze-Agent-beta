export type ResearchFailure = { code: string; message: string };

export const incompleteAssessment =
  'The exact assessment and independent review were not both completed.';
const validationMessage = 'A tool request failed input validation.';

// Older runs stored a Zod issue array as the error message. Library leads
// keep only the first 240 characters, so the last issue can be incomplete.
function validationIssues(text: string) {
  if (
    !/^\s*\[\s*\{/.test(text) ||
    !/"code"\s*:\s*"(?:unrecognized_keys|invalid_[a-z_]+|too_small|too_big|custom)"/.test(
      text,
    )
  )
    return false;
  try {
    const issues: unknown = JSON.parse(text);
    return (
      Array.isArray(issues) &&
      issues.every(
        (issue: unknown) =>
          !!issue &&
          typeof issue === 'object' &&
          'message' in issue &&
          typeof issue.message === 'string' &&
          'path' in issue &&
          Array.isArray(issue.path),
      )
    );
  } catch {
    // A library lead and a runtime failure are clipped at these lengths.
    return text.length === 240 || text.length === 4000;
  }
}

export function taskMessage(text: string) {
  return validationIssues(text) ? validationMessage : text;
}

/** Keep the original diagnostic on the task. Research views show a safe explanation. */
export function researchFailure(status: string, error?: ResearchFailure) {
  if (status !== 'failed' && status !== 'timed_out') return;
  const code = error?.code ?? status;
  let message = 'The task failed before the investigation could finish.';
  if (status === 'timed_out') message = 'The investigation ran out of time.';
  else if (code === 'unattended_question')
    message =
      'The Manager asked for clarification, but scheduled research cannot wait for a reply.';
  else if (code === 'invalid_lookup_input')
    message =
      'The Manager supplied invalid lookup inputs. The lookup could not run.';
  else if (error && validationIssues(error.message))
    message = validationMessage;
  else if (code === 'provider_error' || code === 'model_route_unavailable')
    message = 'The model provider could not complete the request.';
  return { code, message };
}

/** Adapt old read projections only. Never rewrite the underlying investigation. */
export function projectFailure<
  T extends {
    status: string;
    summary: string;
    gaps: string[];
    failure?: ResearchFailure | undefined;
  },
>(item: T, error?: ResearchFailure): T {
  if (item.failure || (item.status !== 'failed' && item.status !== 'timed_out'))
    return item;
  const separator = ' — ';
  const index = item.summary.lastIndexOf(separator);
  const start = index < 0 ? 0 : index + separator.length;
  const explanation = item.summary.slice(start);
  const diagnostic =
    error?.message ??
    item.gaps.find(validationIssues) ??
    (validationIssues(explanation) ? explanation : undefined);
  const failure = researchFailure(
    item.status,
    error ??
      (diagnostic
        ? { code: 'execution_failed', message: diagnostic }
        : undefined),
  )!;
  if (
    diagnostic &&
    (diagnostic.startsWith(explanation) || explanation.startsWith(diagnostic))
  )
    item.summary = item.summary.slice(0, start) + failure.message;
  item.gaps = item.gaps.filter(
    (gap) =>
      gap !== diagnostic &&
      gap !== incompleteAssessment &&
      !validationIssues(gap),
  );
  item.failure = failure;
  return item;
}
