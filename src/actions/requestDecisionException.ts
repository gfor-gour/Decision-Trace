import { requestExceptionForIssue } from '../services/exceptionWorkflow';
import { governanceErrorMessage } from '../services/governanceAuthorization';
import { isValidEntityId, isValidIssueKey, sanitizeBoundedText } from '../storage/decisionStore';
import type { RequestDecisionExceptionActionInput, RequestDecisionExceptionActionOutput } from '../types';

export async function handler(payload: RequestDecisionExceptionActionInput): Promise<RequestDecisionExceptionActionOutput> {
  const issueKey = sanitizeBoundedText(payload?.issueKey, 80).toUpperCase();
  const decisionId = sanitizeBoundedText(payload?.decisionId, 80);
  const justification = sanitizeBoundedText(payload?.justification, 2000);
  if (!isValidIssueKey(issueKey) || !isValidEntityId(decisionId) || justification.length < 10) {
    return { success: false, message: 'Provide an issue key, policy decision ID, and a justification of at least 10 characters.' };
  }

  try {
    const result = await requestExceptionForIssue({ issueKey, decisionId, justification });
    return {
      success: true,
      exception: result.exception,
      commentPosted: result.commentPosted,
      message: result.created ? 'Recorded the exception request for review.' : 'A review already exists for this policy and issue revision.',
    };
  } catch (error) {
    console.error('[action:requestDecisionException] Request failed', error);
    return {
      success: false,
      message: governanceErrorMessage(error, 'DecisionTrace could not record the exception request.'),
    };
  }
}
