import { recomputeScanStatus } from '../services/decisionEngine';
import {
  fetchCurrentJiraUser,
  fetchJiraIssue,
  postJiraAuditComment,
} from '../services/jiraService';
import {
  appendAuditEvent,
  createException,
  findActiveExceptionForIssueDecision,
  getDecision,
  getScanResult,
  isValidEntityId,
  isValidIssueKey,
  listExceptionsForIssue,
  sanitizeBoundedText,
  saveScanResult,
} from '../storage/decisionStore';
import type {
  ForgeActionContext,
  RequestDecisionExceptionActionInput,
  RequestDecisionExceptionActionOutput,
} from '../types';

export async function handler(
  payload: RequestDecisionExceptionActionInput,
  context?: ForgeActionContext
): Promise<RequestDecisionExceptionActionOutput> {
  try {
    const issueKey = payload.issueKey?.trim().toUpperCase();
    const decisionId = payload.decisionId?.trim();
    const justification = sanitizeBoundedText(payload.justification, 2000);

    if (!isValidIssueKey(issueKey)) {
      return {
        success: false,
        message: 'Provide a valid Jira issueKey (e.g. PROJ-101).',
      };
    }

    if (!isValidEntityId(decisionId)) {
      return {
        success: false,
        message:
          'Provide a valid decisionId (e.g. dec-...). Run check-decision-conflicts or list-active-decisions first to retrieve the exact ID.',
      };
    }

    if (justification.length < 10) {
      return {
        success: false,
        message:
          'Justification must be at least 10 characters and explain compensating controls or risk sign-off.',
      };
    }

    const [decision, issue, existingExc, user] = await Promise.all([
      getDecision(decisionId),
      fetchJiraIssue(issueKey, 'user'),
      findActiveExceptionForIssueDecision(issueKey, decisionId),
      fetchCurrentJiraUser(),
    ]);

    if (!decision) {
      return {
        success: false,
        message: `Decision "${decisionId}" was not found in DecisionTrace storage.`,
      };
    }

    if (decision.status !== 'ACTIVE') {
      return {
        success: false,
        message: `Decision "${decision.title}" is ${decision.status} and no longer requires an exception.`,
      };
    }

    if (!issue) {
      return {
        success: false,
        message: `Jira issue "${issueKey}" could not be found or you do not have access to it.`,
      };
    }

    if (existingExc) {
      return {
        success: true,
        exception: existingExc,
        message: `An active (${existingExc.status}) exception (${existingExc.id}) already exists on ${issueKey} for "${decision.title}".`,
      };
    }

    const actorAccountId =
      user?.accountId ?? context?.principal?.accountId ?? context?.accountId ?? 'rovo-user';
    const actorDisplayName = user?.displayName ?? 'Atlassian User';

    const exception = await createException({
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      requestedByAccountId: actorAccountId,
      requestedByDisplayName: actorDisplayName,
      justification,
    });

    await appendAuditEvent({
      eventType: 'EXCEPTION_REQUESTED',
      issueKey,
      decisionId: decision.id,
      decisionTitle: decision.title,
      actorAccountId,
      actorDisplayName,
      justification,
      metadata: {
        exceptionId: exception.id,
      },
    });

    const existingScan = await getScanResult(issueKey);
    if (existingScan) {
      const issueExceptions = await listExceptionsForIssue(issueKey);
      const recomputed = recomputeScanStatus(existingScan.matchedDecisions, issueExceptions);
      await saveScanResult({
        ...existingScan,
        status: recomputed.status,
        exceptionState: recomputed.exceptionState,
        exceptions: issueExceptions,
        activeExceptionIds: recomputed.activeExceptionIds,
      });
    }

    const commentPosted = await postJiraAuditComment(
      issueKey,
      `Exception Requested for "${decision.title}" (${decision.id})`,
      `Requested by ${actorDisplayName} (${actorAccountId}). Justification: ${justification}`
    );

    return {
      success: true,
      exception,
      commentPosted,
      message: `Logged formal exception request (${exception.id}) on ${issueKey} for decision "${decision.title}".${
        commentPosted ? '' : ' Note: Jira comment could not be posted due to permissions.'
      }`,
    };
  } catch (error) {
    console.error('[action:requestDecisionException] Error:', error);
    return {
      success: false,
      message: 'Failed to log exception request due to an internal error. Please retry.',
    };
  }
}
